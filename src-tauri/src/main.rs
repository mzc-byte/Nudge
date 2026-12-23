#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent_setup;
mod bridge;
mod hub_server;
mod models;
mod pty_manager;

use models::SessionInfo;
use pty_manager::PtyManager;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{Manager, State};
use uuid::Uuid;

#[tauri::command]
fn pty_create_session(
    state: State<'_, Arc<PtyManager>>,
    name: Option<String>,
    cwd: Option<String>,
) -> Result<SessionInfo, String> {
    state.create_session(name, cwd)
}

#[tauri::command]
fn pty_close_session(
    state: State<'_, Arc<PtyManager>>,
    session_id: String,
) -> Result<(), String> {
    state.close_session(&session_id)
}

#[tauri::command]
fn pty_rename_session(
    state: State<'_, Arc<PtyManager>>,
    session_id: String,
    new_name: String,
) -> Result<SessionInfo, String> {
    state.rename_session(&session_id, new_name)
}

#[tauri::command]
fn pty_write(
    state: State<'_, Arc<PtyManager>>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    state.write_input(&session_id, &data)
}

#[tauri::command]
fn pty_resize(
    state: State<'_, Arc<PtyManager>>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state.resize(&session_id, cols, rows)
}

#[tauri::command]
fn pty_list_sessions(state: State<'_, Arc<PtyManager>>) -> Vec<SessionInfo> {
    state.list_sessions()
}

/// 定位内置 `bridges/cli-send` 目录，优先匹配开发工作区路径，打包后回退至 Tauri 资源目录
fn resolve_cli_bin_dir(app: &tauri::App) -> Option<PathBuf> {
    // 1. 开发模式：优先检查 `<project_root>/bridges/cli-send`
    if let Ok(cwd) = std::env::current_dir() {
        let direct = cwd.join("bridges").join("cli-send");
        if direct.is_dir() {
            return Some(direct);
        }
        if let Some(parent) = cwd.parent() {
            let from_src_tauri = parent.join("bridges").join("cli-send");
            if from_src_tauri.is_dir() {
                return Some(from_src_tauri);
            }
        }
    }

    // 2. 打包发布模式：检查 Tauri bundle 资源目录
    if let Ok(resource_dir) = app.path().resource_dir() {
        let bundled = resource_dir.join("bridges").join("cli-send");
        if bundled.is_dir() {
            return Some(bundled);
        }
        let flattened = resource_dir.join("cli-send");
        if flattened.is_dir() {
            return Some(flattened);
        }
    }

    None
}

fn generate_random_token() -> String {
    // 组合两个随机 UUID v4 生成 256-bit 高熵内存鉴权 Token
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

fn main() {
    // 原生内嵌模式：`--nudge-mcp`（MCP Server）与 `--nudge-cli`（nudge CLI），
    // 不初始化 Tauri/WebView，避免额外的内存与启动开销。
    if bridge::try_run_from_args() {
        return;
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let token = generate_random_token();
            // 优先使用指向当前 Nudge 可执行文件的 `nudge` / `nudge.cmd` 包装器（原生 CLI，
            // 不再依赖 Node.js）；创建失败时才回退到随包附带的 JS 版 CLI。
            let cli_dir = bridge::prepare_cli_bin_dir().or_else(|| resolve_cli_bin_dir(app));

            // 自动为本机已安装的 Agent 注册原生 Nudge MCP Server，用户无需手动配置
            if let Ok(bridge_exe) = std::env::current_exe() {
                for result in agent_setup::ensure_agent_mcp_configs(&bridge_exe) {
                    if result.changed {
                        eprintln!(
                            "[nudge] 已自动为 {} 配置 Nudge MCP Server（{}）",
                            result.agent,
                            result.path.display()
                        );
                    }
                    if let Some(err) = result.error {
                        eprintln!(
                            "[nudge] 自动配置 {} MCP 失败 ({}): {}",
                            result.agent,
                            result.path.display(),
                            err
                        );
                    }
                }
            }

            // 先绑定 127.0.0.1 随机空闲端口，确保所有新建 PTY 都能注入准确的 NUDGE_PORT
            let (listener, port) = tauri::async_runtime::block_on(hub_server::bind_hub_listener())
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

            let manager = Arc::new(PtyManager::new(
                app.handle().clone(),
                port,
                token.clone(),
                cli_dir,
            ));

            hub_server::spawn_hub_server(listener, Arc::clone(&manager), token);
            app.manage(manager);

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pty_create_session,
            pty_close_session,
            pty_rename_session,
            pty_write,
            pty_resize,
            pty_list_sessions,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Nudge Tauri application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(manager) = app_handle.try_state::<Arc<PtyManager>>() {
                manager.close_all_sessions();
            }
        }
    });
}
