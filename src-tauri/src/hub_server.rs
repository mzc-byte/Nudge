use crate::models::{HubErrorResponse, SendMessageRequest, SendMessageResponse, SessionInfo};
use crate::pty_manager::{PtyManager, TargetLookupError};
use axum::{
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::net::TcpListener;

const TOKEN_HEADER: &str = "x-nudge-token";
const MAX_BODY_BYTES: usize = 1024 * 1024; // 1 MiB

#[derive(Clone)]
struct HubState {
    pty_manager: Arc<PtyManager>,
    auth_token: Arc<String>,
}

/// 常量时间字节比对，避免通过响应时间差泄露本地鉴权 Token
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn verify_token(
    headers: &HeaderMap,
    expected: &str,
) -> Result<(), (StatusCode, Json<HubErrorResponse>)> {
    let provided = headers
        .get(TOKEN_HEADER)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    if !constant_time_eq(provided.as_bytes(), expected.as_bytes()) {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(HubErrorResponse {
                error: "Unauthorized: invalid or missing X-Nudge-Token header".to_string(),
            }),
        ));
    }
    Ok(())
}

async fn handle_list_sessions(
    State(state): State<HubState>,
    headers: HeaderMap,
) -> Result<Json<Vec<SessionInfo>>, (StatusCode, Json<HubErrorResponse>)> {
    verify_token(&headers, &state.auth_token)?;
    Ok(Json(state.pty_manager.list_sessions()))
}

async fn handle_send_message(
    State(state): State<HubState>,
    headers: HeaderMap,
    Json(payload): Json<SendMessageRequest>,
) -> Result<Json<SendMessageResponse>, (StatusCode, Json<HubErrorResponse>)> {
    verify_token(&headers, &state.auth_token)?;

    let to_name = payload.to_name.trim();
    let content = payload.content.trim();

    if to_name.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(HubErrorResponse {
                error: "to_name must not be empty".to_string(),
            }),
        ));
    }

    if content.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(HubErrorResponse {
                error: "content must not be empty".to_string(),
            }),
        ));
    }

    // 定位目标会话（重名返回明确 409 错误，不做模糊猜测）
    let target = match state.pty_manager.find_target_by_name(to_name) {
        Ok(session) => session,
        Err(TargetLookupError::NotFound(name)) => {
            return Err((
                StatusCode::NOT_FOUND,
                Json(HubErrorResponse {
                    error: format!(
                        "找不到目标会话 \"{}\"。请先调用 list_sessions / nudge --list 查看在线会话。",
                        name
                    ),
                }),
            ));
        }
        Err(TargetLookupError::Ambiguous { name, count }) => {
            return Err((
                StatusCode::CONFLICT,
                Json(HubErrorResponse {
                    error: format!(
                        "存在 {} 个名为 \"{}\" 的重名在线会话，请先使用 /rename 区分后再发送。",
                        count, name
                    ),
                }),
            ));
        }
    };

    // 解析发送方名称
    let from_name = state
        .pty_manager
        .get_session_info(&payload.from_id)
        .map(|s| s.name)
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| {
            if payload.from_id.trim().is_empty() {
                "外部调用".to_string()
            } else {
                payload.from_id.clone()
            }
        });

    // 多行消息在多行 TUI 输入框中会被中间的换行提前提交，这里统一压成单行空格
    let single_line_content = normalize_single_line(content);

    // 纯透明直通封装，不做任何轮数限制、客套检测或熔断
    let formatted = format!("[来自 {} 的消息]: {}", from_name, single_line_content);

    state
        .pty_manager
        .write_injected_message(&target.id, &formatted)
        .await
        .map_err(|err| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(HubErrorResponse { error: err }),
            )
        })?;

    Ok(Json(SendMessageResponse {
        ok: true,
        from_name,
        to_id: target.id,
        to_name: target.name,
        delivered_text: formatted,
    }))
}

/// 绑定 `127.0.0.1` 的随机空闲端口并返回 `(TcpListener, port)`。
/// 先绑定拿到真实端口后再初始化 `PtyManager`，保证所有新会话都能拿到正确的 `NUDGE_PORT`。
pub async fn bind_hub_listener() -> Result<(TcpListener, u16), String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], 0));
    let listener = TcpListener::bind(addr)
        .await
        .map_err(|e| format!("Failed to bind local Nudge Hub on 127.0.0.1:0: {}", e))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to inspect Hub local address: {}", e))?
        .port();
    Ok((listener, port))
}

/// 在后台异步启动 Axum Hub 服务（无 CORS，仅限本机回环 + X-Nudge-Token 鉴权）
pub fn spawn_hub_server(
    listener: TcpListener,
    pty_manager: Arc<PtyManager>,
    auth_token: String,
) {
    let state = HubState {
        pty_manager,
        auth_token: Arc::new(auth_token),
    };

    let router = Router::new()
        .route("/sessions", get(handle_list_sessions))
        .route("/send", post(handle_send_message))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .with_state(state);

    tauri::async_runtime::spawn(async move {
        if let Err(err) = axum::serve(listener, router).await {
            eprintln!("[nudge-hub] server exited with error: {}", err);
        }
    });
}

/// 将消息正文中的换行符统一替换为单个空格，避免在交互式 TUI 输入框中
/// 被中间的 `\n` 提前提交导致消息截断。
fn normalize_single_line(content: &str) -> String {
    content
        .replace("\r\n", " ")
        .replace(['\n', '\r'], " ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constant_time_eq_works() {
        assert!(constant_time_eq(b"secret", b"secret"));
        assert!(!constant_time_eq(b"secret", b"secrex"));
        assert!(!constant_time_eq(b"secret", b"short"));
    }

    #[test]
    fn normalize_single_line_flattens_newlines() {
        assert_eq!(normalize_single_line("a\nb"), "a b");
        assert_eq!(normalize_single_line("a\r\nb"), "a b");
        assert_eq!(normalize_single_line("a\rb"), "a b");
        assert_eq!(normalize_single_line("line1\r\nline2\nline3"), "line1 line2 line3");
        assert_eq!(normalize_single_line("no newline"), "no newline");
    }
}
