use crate::models::{now_millis, PtyOutputEvent, SessionInfo, SessionStatus};
use dashmap::DashMap;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use regex::Regex;
use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

const DEFAULT_COLS: u16 = 120;
const DEFAULT_ROWS: u16 = 32;
const IDLE_QUIET_MS: u64 = 1500;
const IDLE_POLL_MS: u64 = 100;
const IDLE_MAX_WAIT_MS: u64 = 20_000;
const ENTER_DELAY_MS: u64 = 100;

/// 全局 PTY 输出事件名（payload 中携带 session_id，避免按会话动态注册监听造成
/// 首帧输出丢失与后台会话漏消息）。
pub const PTY_OUTPUT_EVENT: &str = "pty:output";

#[derive(Debug)]
pub enum TargetLookupError {
    NotFound(String),
    Ambiguous { name: String, count: usize },
}

struct LineWatcherState {
    buffer: String,
    /// 0 = 普通状态；1 = 刚收到 ESC；2 = 处于 CSI/SS3 序列中（ESC [ ... / ESC O ...）
    escape_state: u8,
}

impl LineWatcherState {
    fn new() -> Self {
        Self {
            buffer: String::new(),
            escape_state: 0,
        }
    }
}

struct SessionEntry {
    id: String,
    name: RwLock<String>,
    cwd: String,
    status: RwLock<SessionStatus>,
    created_at: u64,
    last_output_at: AtomicU64,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    child: Mutex<Box<dyn Child + Send + Sync>>,
    line_watcher: Mutex<LineWatcherState>,
}

impl SessionEntry {
    fn to_info(&self) -> SessionInfo {
        SessionInfo {
            id: self.id.clone(),
            name: self
                .name
                .read()
                .map(|g| g.clone())
                .unwrap_or_else(|_| self.id.clone()),
            cwd: self.cwd.clone(),
            status: self
                .status
                .read()
                .map(|g| *g)
                .unwrap_or(SessionStatus::Active),
            created_at: self.created_at,
            last_output_at: self.last_output_at.load(Ordering::Relaxed),
        }
    }
}

pub struct PtyManager {
    app_handle: AppHandle,
    sessions: DashMap<String, Arc<SessionEntry>>,
    hub_port: u16,
    hub_token: String,
    cli_bin_dir: Option<PathBuf>,
    default_name_seq: AtomicU64,
}

fn rename_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^/rename\s+(.+)$").expect("valid /rename regex"))
}

/// 跨平台默认 Shell 探测（禁止硬编码单一平台路径）：
/// - Windows：优先探测 PATH 中的 `pwsh.exe`，不存在则回退 `powershell.exe`
/// - macOS / Linux：优先读取 `$SHELL`，其次 `/bin/zsh`，再回退 `/bin/bash` 与 `/bin/sh`
fn resolve_default_shell() -> String {
    #[cfg(target_os = "windows")]
    {
        if let Some(path_var) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path_var) {
                let candidate = dir.join("pwsh.exe");
                if candidate.is_file() {
                    return candidate.to_string_lossy().into_owned();
                }
            }
        }
        "powershell.exe".to_string()
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(shell) = std::env::var("SHELL") {
            let trimmed = shell.trim();
            if !trimmed.is_empty() && Path::new(trimmed).exists() {
                return trimmed.to_string();
            }
        }
        if Path::new("/bin/zsh").exists() {
            return "/bin/zsh".to_string();
        }
        if Path::new("/bin/bash").exists() {
            return "/bin/bash".to_string();
        }
        "/bin/sh".to_string()
    }
}

/// 使用标准库 `std::env::split_paths` 与 `std::env::join_paths` 将内置 CLI 目录前置到 PATH
fn build_prepended_path(cli_dir: &Path) -> Option<OsString> {
    let mut paths = Vec::new();
    paths.push(cli_dir.to_path_buf());

    if let Some(existing) = std::env::var_os("PATH") {
        for p in std::env::split_paths(&existing) {
            if p != cli_dir {
                paths.push(p);
            }
        }
    }

    std::env::join_paths(paths).ok()
}

/// 将新读到的字节追加到 `pending` 并解码出本次可安全发送的 UTF-8 文本。
///
/// - 末尾不完整的多字节序列（如中文/emoji 被 4096 字节块截断）保留在 `pending` 中等待下一块；
/// - 非法字节用 `U+FFFD` 替换并用循环继续推进，避免同一块内后续合法文本被卡住。
fn decode_utf8_chunk(pending: &mut Vec<u8>) -> String {
    let mut out = String::new();
    loop {
        match std::str::from_utf8(pending) {
            Ok(s) => {
                out.push_str(s);
                pending.clear();
                break;
            }
            Err(e) => {
                let valid = e.valid_up_to();
                if valid > 0 {
                    if let Ok(s) = std::str::from_utf8(&pending[..valid]) {
                        out.push_str(s);
                    }
                }
                match e.error_len() {
                    Some(len) => {
                        out.push('\u{FFFD}');
                        pending.drain(..valid + len);
                    }
                    None => {
                        pending.drain(..valid);
                        break;
                    }
                }
            }
        }
    }
    out
}

/// 旁路解析终端按键输入，仅在检测到 `^/rename\s+(.+)$` 回车时返回新会话名。
/// 不会修改或拦截发送给底层 PTY 的原始字节流。
fn observe_input_for_rename(state: &mut LineWatcherState, data: &str) -> Option<String> {
    let mut detected_name: Option<String> = None;

    for ch in data.chars() {
        // 跳过 ANSI/CSI 控制序列（如方向键 ESC [ A、ESC O A 等），避免污染行缓冲
        if state.escape_state == 2 {
            // CSI/SS3 以 0x40..=0x7E 的终止字节结束
            if ('@'..='~').contains(&ch) {
                state.escape_state = 0;
            }
            continue;
        }
        if state.escape_state == 1 {
            // ESC 后紧跟 '[' 或 'O' 进入 CSI/SS3，否则视为两字符转义序列
            state.escape_state = if ch == '[' || ch == 'O' { 2 } else { 0 };
            continue;
        }

        match ch {
            '\u{1b}' => {
                state.escape_state = 1;
            }
            '\u{08}' | '\u{7f}' => {
                // Backspace / DEL
                state.buffer.pop();
            }
            '\u{03}' | '\u{15}' => {
                // Ctrl+C / Ctrl+U 清空当前行
                state.buffer.clear();
            }
            '\r' | '\n' => {
                let line = state.buffer.trim();
                if let Some(caps) = rename_regex().captures(line) {
                    if let Some(m) = caps.get(1) {
                        let clean = m.as_str().trim();
                        if !clean.is_empty() {
                            detected_name = Some(clean.to_string());
                        }
                    }
                }
                state.buffer.clear();
            }
            c if !c.is_control() => {
                state.buffer.push(c);
            }
            _ => {}
        }
    }

    detected_name
}

impl PtyManager {
    pub fn new(
        app_handle: AppHandle,
        hub_port: u16,
        hub_token: String,
        cli_bin_dir: Option<PathBuf>,
    ) -> Self {
        Self {
            app_handle,
            sessions: DashMap::new(),
            hub_port,
            hub_token,
            cli_bin_dir,
            default_name_seq: AtomicU64::new(0),
        }
    }

    fn next_default_name(&self) -> String {
        loop {
            let n = self.default_name_seq.fetch_add(1, Ordering::Relaxed) + 1;
            let candidate = format!("Session-{}", n);
            let exists = self.sessions.iter().any(|entry| {
                entry
                    .value()
                    .name
                    .read()
                    .map(|g| *g == candidate)
                    .unwrap_or(false)
            });
            if !exists {
                return candidate;
            }
        }
    }

    pub fn emit_sessions_updated(&self) {
        let snapshot = self.list_sessions();
        let _ = self.app_handle.emit("session:updated", &snapshot);
    }

    pub fn list_sessions(&self) -> Vec<SessionInfo> {
        let mut items: Vec<SessionInfo> = self
            .sessions
            .iter()
            .map(|entry| entry.value().to_info())
            .collect();
        items.sort_by_key(|s| s.created_at);
        items
    }

    pub fn get_session_info(&self, session_id: &str) -> Option<SessionInfo> {
        self.sessions.get(session_id).map(|e| e.value().to_info())
    }

    pub fn find_target_by_name(&self, to_name: &str) -> Result<SessionInfo, TargetLookupError> {
        let query = to_name.trim();
        let active: Vec<SessionInfo> = self
            .list_sessions()
            .into_iter()
            .filter(|s| s.status == SessionStatus::Active)
            .collect();

        // 1. 优先精确匹配，若存在重名返回明确错误
        let exact: Vec<SessionInfo> = active.iter().filter(|s| s.name == query).cloned().collect();
        if exact.len() == 1 {
            return Ok(exact.into_iter().next().unwrap());
        }
        if exact.len() > 1 {
            return Err(TargetLookupError::Ambiguous {
                name: query.to_string(),
                count: exact.len(),
            });
        }

        // 2. 大小写不敏感回退匹配，同样拒绝重名歧义
        let lower = query.to_lowercase();
        let insensitive: Vec<SessionInfo> = active
            .into_iter()
            .filter(|s| s.name.to_lowercase() == lower)
            .collect();
        if insensitive.len() == 1 {
            return Ok(insensitive.into_iter().next().unwrap());
        }
        if insensitive.len() > 1 {
            return Err(TargetLookupError::Ambiguous {
                name: query.to_string(),
                count: insensitive.len(),
            });
        }

        Err(TargetLookupError::NotFound(query.to_string()))
    }

    pub fn create_session(
        &self,
        requested_name: Option<String>,
        requested_cwd: Option<String>,
    ) -> Result<SessionInfo, String> {
        let cwd_path = match requested_cwd {
            Some(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Err("工作目录不能为空".to_string());
                }
                let path = PathBuf::from(trimmed);
                if !path.is_dir() {
                    return Err(format!("工作目录不存在或不是文件夹: {}", trimmed));
                }
                path
            }
            None => std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
        };

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: DEFAULT_ROWS,
                cols: DEFAULT_COLS,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Failed to open PTY: {}", e))?;

        let session_id = Uuid::new_v4().to_string();
        let session_name = requested_name
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| self.next_default_name());

        let cwd_str = cwd_path.to_string_lossy().into_owned();

        let shell = resolve_default_shell();
        let mut cmd = CommandBuilder::new(shell);
        cmd.cwd(&cwd_path);

        // 注入 Nudge 内部通信环境变量
        cmd.env("NUDGE_PORT", self.hub_port.to_string());
        cmd.env("NUDGE_TOKEN", &self.hub_token);
        cmd.env("NUDGE_SESSION_ID", &session_id);
        // 尽量避免 Python 系 CLI / 脚本默认用本地编码输出破坏 UTF-8 流
        cmd.env("PYTHONIOENCODING", "utf-8");

        // 将内置 CLI 目录前置到 PATH（使用 std::env::join_paths，跨平台安全）
        if let Some(ref cli_dir) = self.cli_bin_dir {
            if let Some(joined) = build_prepended_path(cli_dir) {
                cmd.env("PATH", joined);
            }
        }

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("Failed to spawn shell in PTY: {}", e))?;
        drop(pair.slave);

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("Failed to clone PTY reader: {}", e))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("Failed to acquire PTY writer: {}", e))?;

        let now = now_millis();
        let entry = Arc::new(SessionEntry {
            id: session_id.clone(),
            name: RwLock::new(session_name),
            cwd: cwd_str,
            status: RwLock::new(SessionStatus::Active),
            created_at: now,
            last_output_at: AtomicU64::new(now),
            master: Mutex::new(pair.master),
            writer: Mutex::new(writer),
            child: Mutex::new(child),
            line_watcher: Mutex::new(LineWatcherState::new()),
        });

        self.sessions.insert(session_id.clone(), Arc::clone(&entry));

        // 启动独立阻塞读取线程，将终端字节流实时通过全局事件 `pty:output` 推送给前端
        let app_handle = self.app_handle.clone();
        let entry_ref = Arc::clone(&entry);
        let sid_for_thread = session_id.clone();

        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            let mut pending: Vec<u8> = Vec::new();
            let emit_chunk = |data: String, ts: u64| {
                if data.is_empty() {
                    return;
                }
                let payload = PtyOutputEvent {
                    session_id: sid_for_thread.clone(),
                    data,
                    timestamp: ts,
                };
                let _ = app_handle.emit(PTY_OUTPUT_EVENT, &payload);
            };
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let ts = now_millis();
                        entry_ref.last_output_at.store(ts, Ordering::Relaxed);
                        pending.extend_from_slice(&buf[..n]);
                        let chunk = decode_utf8_chunk(&mut pending);
                        emit_chunk(chunk, ts);
                    }
                    Err(_) => break,
                }
            }
            // 进程结束时冲掉最后残留的不完整字节
            if !pending.is_empty() {
                let tail = String::from_utf8_lossy(&pending).into_owned();
                emit_chunk(tail, now_millis());
            }

            if let Ok(mut status) = entry_ref.status.write() {
                *status = SessionStatus::Closed;
            }
        });

        let info = entry.to_info();
        self.emit_sessions_updated();
        Ok(info)
    }

    pub fn close_session(&self, session_id: &str) -> Result<(), String> {
        if let Some((_, entry)) = self.sessions.remove(session_id) {
            if let Ok(mut child) = entry.child.lock() {
                let _ = child.kill();
            }
            if let Ok(mut status) = entry.status.write() {
                *status = SessionStatus::Closed;
            }
            self.emit_sessions_updated();
        }
        Ok(())
    }

    /// 应用退出时调用：终止并释放全部 PTY 子进程，避免 Windows 下残留
    /// `powershell.exe` / `conhost.exe` 孤儿进程。
    pub fn close_all_sessions(&self) {
        let entries: Vec<Arc<SessionEntry>> = self
            .sessions
            .iter()
            .map(|entry| Arc::clone(entry.value()))
            .collect();
        if entries.is_empty() {
            return;
        }
        self.sessions.clear();
        for entry in entries {
            if let Ok(mut child) = entry.child.lock() {
                let _ = child.kill();
            }
            if let Ok(mut status) = entry.status.write() {
                *status = SessionStatus::Closed;
            }
        }
        self.emit_sessions_updated();
    }

    pub fn rename_session(&self, session_id: &str, new_name: String) -> Result<SessionInfo, String> {
        let clean = new_name.trim().to_string();
        if clean.is_empty() {
            return Err("Session name cannot be empty".to_string());
        }

        let entry = self
            .sessions
            .get(session_id)
            .ok_or_else(|| format!("Session not found: {}", session_id))?;

        {
            let mut name_guard = entry
                .name
                .write()
                .map_err(|_| "Session name lock poisoned".to_string())?;
            *name_guard = clean;
        }

        let info = entry.to_info();
        drop(entry);
        self.emit_sessions_updated();
        Ok(info)
    }

    /// 写入原始用户输入，同时旁路监听 `/rename <新名称>` 回车同步更新会话名。
    /// 原始输入永远原封不动放行给底层 PTY，绝不吞掉命令。
    pub fn write_input(&self, session_id: &str, data: &str) -> Result<(), String> {
        let entry = self
            .sessions
            .get(session_id)
            .map(|e| Arc::clone(e.value()))
            .ok_or_else(|| format!("Session not found: {}", session_id))?;

        // 1. 旁路观察行缓冲（处理退格与回车）
        let detected_rename = {
            let mut watcher = entry
                .line_watcher
                .lock()
                .map_err(|_| "Line watcher lock poisoned".to_string())?;
            observe_input_for_rename(&mut watcher, data)
        };

        // 2. 原始字节流原封不动写入底层 PTY
        {
            let mut writer = entry
                .writer
                .lock()
                .map_err(|_| "PTY writer lock poisoned".to_string())?;
            writer
                .write_all(data.as_bytes())
                .and_then(|_| writer.flush())
                .map_err(|e| format!("Failed to write to PTY: {}", e))?;
        }

        // 3. 若旁路识别到 `/rename <新名称>` 回车，同步更新内存名并广播 `session:updated`
        if let Some(new_name) = detected_rename {
            if let Ok(mut name_guard) = entry.name.write() {
                *name_guard = new_name;
            }
            self.emit_sessions_updated();
        }

        Ok(())
    }

    pub fn resize(&self, session_id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let entry = self
            .sessions
            .get(session_id)
            .ok_or_else(|| format!("Session not found: {}", session_id))?;

        let master = entry
            .master
            .lock()
            .map_err(|_| "PTY master lock poisoned".to_string())?;
        master
            .resize(PtySize {
                rows: rows.max(2),
                cols: cols.max(10),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("Failed to resize PTY: {}", e))
    }

    /// 由 Hub Server 调用：向目标终端注入跨会话消息。
    /// 写入前轮询等待目标终端 `last_output_at` 静止约 1.5 秒；
    /// 写入正文后延迟 100ms 再发送 `\r` 回车触发唤醒。
    pub async fn write_injected_message(
        &self,
        target_session_id: &str,
        formatted_message: &str,
    ) -> Result<(), String> {
        let entry = self
            .sessions
            .get(target_session_id)
            .map(|e| Arc::clone(e.value()))
            .ok_or_else(|| format!("Target session not found: {}", target_session_id))?;

        // 等待目标终端输出静止 >= 1.5 秒（最多等待 20 秒避免极端刷屏阻塞）
        let wait_start = now_millis();
        loop {
            let now = now_millis();
            let last_out = entry.last_output_at.load(Ordering::Relaxed);
            if now.saturating_sub(last_out) >= IDLE_QUIET_MS {
                break;
            }
            if now.saturating_sub(wait_start) >= IDLE_MAX_WAIT_MS {
                break;
            }
            tokio::time::sleep(Duration::from_millis(IDLE_POLL_MS)).await;
        }

        // 先写入完整消息文本
        {
            let mut writer = entry
                .writer
                .lock()
                .map_err(|_| "PTY writer lock poisoned".to_string())?;
            writer
                .write_all(formatted_message.as_bytes())
                .and_then(|_| writer.flush())
                .map_err(|e| format!("Failed to inject message text: {}", e))?;
        }

        // 延迟 100ms 后发送 \r 回车触发交互式 CLI 唤醒
        tokio::time::sleep(Duration::from_millis(ENTER_DELAY_MS)).await;

        {
            let mut writer = entry
                .writer
                .lock()
                .map_err(|_| "PTY writer lock poisoned".to_string())?;
            writer
                .write_all(b"\r")
                .and_then(|_| writer.flush())
                .map_err(|e| format!("Failed to send Enter trigger: {}", e))?;
        }

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decode_utf8_carries_incomplete_multibyte_sequence() {
        let mut pending: Vec<u8> = Vec::new();
        let bytes = "中".as_bytes();
        pending.extend_from_slice(&bytes[..2]);
        assert_eq!(decode_utf8_chunk(&mut pending), "");
        assert_eq!(pending.len(), 2);

        pending.extend_from_slice(&bytes[2..]);
        assert_eq!(decode_utf8_chunk(&mut pending), "中");
        assert!(pending.is_empty());
    }

    #[test]
    fn decode_utf8_replaces_invalid_bytes_and_keeps_scanning() {
        let mut pending: Vec<u8> = vec![b'a', 0xFF, b'b', 0xE4, 0xB8];
        let out = decode_utf8_chunk(&mut pending);
        assert_eq!(out, "a\u{FFFD}b");
        // 剩余不完整的 UTF-8 序列留在 pending 中
        assert_eq!(pending, vec![0xE4, 0xB8]);
    }

    #[test]
    fn decode_utf8_mixed_chunk_with_complete_chinese() {
        let mut pending: Vec<u8> = Vec::new();
        pending.extend_from_slice(b"ok ");
        pending.extend_from_slice("终端".as_bytes());
        assert_eq!(decode_utf8_chunk(&mut pending), "ok 终端");
        assert!(pending.is_empty());
    }

    #[test]
    fn rename_detected_with_enter_and_carriage_return() {
        let mut st = LineWatcherState::new();
        assert_eq!(observe_input_for_rename(&mut st, "/rename 前端\r"), Some("前端".to_string()));
        assert_eq!(observe_input_for_rename(&mut st, "/rename 后端\n"), Some("后端".to_string()));
    }

    #[test]
    fn rename_handles_backspace_and_chinese_chars() {
        let mut st = LineWatcherState::new();
        assert_eq!(
            observe_input_for_rename(&mut st, "/rename 前x\u{7f}端\u{08}端\r"),
            Some("前端".to_string())
        );
    }

    #[test]
    fn rename_ignores_ansi_arrow_keys() {
        let mut st = LineWatcherState::new();
        // ESC [ D（方向键左）与 ESC O A（应用模式方向键上）不应污染行缓冲
        assert_eq!(
            observe_input_for_rename(&mut st, "/rename a\u{1b}[D\u{1b}OA端\r"),
            Some("a端".to_string())
        );
    }

    #[test]
    fn rename_cleared_by_ctrl_c_and_other_commands_ignored() {
        let mut st = LineWatcherState::new();
        assert_eq!(observe_input_for_rename(&mut st, "/rename 临时\u{03}"), None);
        assert_eq!(observe_input_for_rename(&mut st, "/rename \r"), None);
        assert_eq!(observe_input_for_rename(&mut st, "echo hi\r"), None);
    }

    #[test]
    fn rename_split_across_multiple_writes() {
        let mut st = LineWatcherState::new();
        assert_eq!(observe_input_for_rename(&mut st, "/ren"), None);
        assert_eq!(observe_input_for_rename(&mut st, "ame 测试\r"), Some("测试".to_string()));
    }
}
