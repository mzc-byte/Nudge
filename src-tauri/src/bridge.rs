//! 原生内嵌的 Nudge 桥接能力（替代 Node.js 版 MCP Server / `nudge` CLI）。
//!
//! 同一个 `nudge.exe` 通过参数进入两种轻量模式，不启动 Tauri/WebView：
//! - `--nudge-mcp`：stdio JSON-RPC MCP Server（供 Claude Code / pi / agy / Codex 等调用）
//! - `--nudge-cli <args...>`：终端内使用的 `nudge` 命令（`nudge.cmd` 包装器会调用它）
//!
//! 两种模式都只读取 Nudge 注入的环境变量：NUDGE_PORT、NUDGE_TOKEN、NUDGE_SESSION_ID，
//! 通过本机 127.0.0.1 HTTP 与 Nudge Hub 通信，无第三方依赖。

use serde_json::{json, Value};
use std::io::{self, BufRead, Read, Write};
use std::net::TcpStream;
use std::time::Duration;

const SERVER_INFO_NAME: &str = "nudge-mcp-server";
const SERVER_INFO_VERSION: &str = "0.1.0";
const PROTOCOL_VERSION: &str = "2024-11-05";

const LIST_SESSIONS_DESC: &str =
    "列出当前 Nudge 工作台中所有在线终端会话（包含会话名称、ID 与状态）。Nudge 会话包含所有类型的 CLI Agent（Claude Code / pi / Codex / Antigravity 等）；需要与其他 Agent 会话通信时，请优先用本工具查看会话列表，而不是只识别 Claude 会话的内置工具。";
const SEND_MESSAGE_DESC: &str =
    "向指定名称的 Nudge 在线终端会话发送消息（支持 Claude Code / pi / Codex / Antigravity 等任意 Agent 会话），消息将透明注入目标终端流并触发唤醒。";

#[derive(Clone, Debug)]
struct HubConfig {
    port: u16,
    token: String,
    session_id: String,
}

/// 供 `main()` 在初始化 Tauri 前调用；命中内嵌模式时返回 `true`。
pub fn try_run_from_args() -> bool {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(cmd) = args.first().map(|s| s.as_str()) else {
        return false;
    };
    match cmd {
        "--nudge-mcp" => {
            run_mcp_server();
            true
        }
        "--nudge-cli" => {
            let code = run_cli(&args[1..]);
            std::process::exit(code);
        }
        _ => false,
    }
}

/// 生成 `nudge` / `nudge.cmd` 包装器目录，指向当前运行的 Nudge 可执行文件。
/// 返回目录路径（用于前置到 PTY 的 PATH）。
pub fn prepare_cli_bin_dir() -> Option<std::path::PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let base = dirs::data_local_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("Nudge")
        .join("bin");
    prepare_cli_bin_dir_for(&base, &exe)
}

fn prepare_cli_bin_dir_for(base: &std::path::Path, exe: &std::path::Path) -> Option<std::path::PathBuf> {
    std::fs::create_dir_all(base).ok()?;
    let exe_text = exe.to_string_lossy().into_owned();

    #[cfg(windows)]
    {
        let cmd_path = base.join("nudge.cmd");
        let cmd_content = format!("@echo off\r\n\"{}\" --nudge-cli %*\r\n", exe_text);
        write_if_changed(&cmd_path, &cmd_content).ok()?;

        // Git Bash / MSYS 等 sh 环境
        let sh_path = base.join("nudge");
        let exe_unix = exe_text.replace('\\', "/");
        let sh_content = format!("#!/bin/sh\nexec \"{}\" --nudge-cli \"$@\"\n", exe_unix);
        write_if_changed(&sh_path, &sh_content).ok()?;
    }

    #[cfg(not(windows))]
    {
        use std::os::unix::fs::PermissionsExt;
        let sh_path = base.join("nudge");
        let sh_content = format!("#!/bin/sh\nexec \"{}\" --nudge-cli \"$@\"\n", exe_text);
        write_if_changed(&sh_path, &sh_content).ok()?;
        if let Ok(meta) = std::fs::metadata(&sh_path) {
            let mut perms = meta.permissions();
            perms.set_mode(0o755);
            let _ = std::fs::set_permissions(&sh_path, perms);
        }
    }

    Some(base.to_path_buf())
}

fn write_if_changed(path: &std::path::Path, content: &str) -> io::Result<()> {
    if let Ok(existing) = std::fs::read_to_string(path) {
        if existing == content {
            return Ok(());
        }
    }
    std::fs::write(path, content)
}

fn hub_config_from_env() -> Result<HubConfig, String> {
    let raw_port = std::env::var("NUDGE_PORT").unwrap_or_default();
    let token = std::env::var("NUDGE_TOKEN").unwrap_or_default();
    let session_id = std::env::var("NUDGE_SESSION_ID").unwrap_or_default();
    let port: u16 = raw_port
        .trim()
        .parse()
        .map_err(|_| "未检测到有效的 NUDGE_PORT 环境变量，请在 Nudge 终端窗口中运行本命令。".to_string())?;
    if port == 0 {
        return Err("未检测到有效的 NUDGE_PORT 环境变量，请在 Nudge 终端窗口中运行本命令。".to_string());
    }
    if token.trim().is_empty() {
        return Err("未检测到 NUDGE_TOKEN 环境变量，请在 Nudge 终端窗口中运行本命令。".to_string());
    }
    Ok(HubConfig {
        port,
        token,
        session_id,
    })
}

fn hub_request(
    cfg: &HubConfig,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> Result<String, String> {
    let address = format!("127.0.0.1:{}", cfg.port);
    let mut stream = TcpStream::connect(&address)
        .map_err(|e| format!("无法连接 Nudge Hub ({}): {e}", address))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

    let mut request = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Nudge-Token: {}\r\nConnection: close\r\n",
        cfg.port, cfg.token
    );
    if let Some(body) = body {
        request.push_str("Content-Type: application/json\r\n");
        request.push_str(&format!("Content-Length: {}\r\n\r\n", body.as_bytes().len()));
        request.push_str(body);
    } else {
        request.push_str("\r\n");
    }
    stream
        .write_all(request.as_bytes())
        .map_err(|e| format!("Hub 请求发送失败: {e}"))?;
    let _ = stream.flush();

    let mut raw = Vec::new();
    stream
        .read_to_end(&mut raw)
        .map_err(|e| format!("Hub 响应读取失败: {e}"))?;

    let header_end = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| "Hub 返回格式异常（缺少响应头）".to_string())?;
    let head = String::from_utf8_lossy(&raw[..header_end]);
    let status: u16 = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse().ok())
        .unwrap_or(0);
    let is_chunked = head
        .to_ascii_lowercase()
        .lines()
        .any(|line| line.starts_with("transfer-encoding:") && line.contains("chunked"));
    let body_bytes = &raw[header_end + 4..];
    let decoded = if is_chunked {
        decode_chunked(body_bytes)?
    } else {
        body_bytes.to_vec()
    };
    let text = String::from_utf8_lossy(&decoded).into_owned();

    if !(200..300).contains(&status) {
        let parsed: Option<Value> = serde_json::from_str(&text).ok();
        let msg = parsed
            .as_ref()
            .and_then(|v| v.get("error"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("Hub 请求失败 (HTTP {status})"));
        return Err(msg);
    }
    Ok(text)
}

fn decode_chunked(mut data: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    loop {
        let Some(line_end) = data.windows(2).position(|w| w == b"\r\n") else {
            return Err("Hub 返回格式异常（chunked 响应不完整）".to_string());
        };
        let size_line = String::from_utf8_lossy(&data[..line_end]);
        let size_text = size_line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_text, 16)
            .map_err(|_| "Hub 返回格式异常（chunk 长度无效）".to_string())?;
        data = &data[line_end + 2..];
        if size == 0 {
            break;
        }
        if data.len() < size {
            return Err("Hub 返回格式异常（chunk 数据不完整）".to_string());
        }
        out.extend_from_slice(&data[..size]);
        data = &data[size..];
        if data.starts_with(b"\r\n") {
            data = &data[2..];
        }
    }
    Ok(out)
}

fn tools_definition() -> Value {
    json!([
        {
            "name": "list_sessions",
            "description": LIST_SESSIONS_DESC,
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "send_message",
            "description": SEND_MESSAGE_DESC,
            "inputSchema": {
                "type": "object",
                "properties": {
                    "to": {
                        "type": "string",
                        "description": "目标在线会话名称（可通过 list_sessions 获取）。"
                    },
                    "content": {
                        "type": "string",
                        "description": "要发送给目标会话的消息正文。"
                    }
                },
                "required": ["to", "content"],
                "additionalProperties": false
            }
        }
    ])
}

fn format_sessions(body: &str, current_id: &str) -> Result<String, String> {
    let parsed: Value = serde_json::from_str(body).map_err(|e| format!("解析会话列表失败: {e}"))?;
    let sessions = parsed
        .as_array()
        .ok_or_else(|| "会话列表格式异常".to_string())?;
    if sessions.is_empty() {
        return Ok("当前没有在线会话。".to_string());
    }
    let lines = sessions
        .iter()
        .map(|s| {
            let id = s.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let name = s.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let status = s.get("status").and_then(|v| v.as_str()).unwrap_or("");
            let marker = if id == current_id { "*" } else { " " };
            format!("{marker} {name} ({id}) [{status}]")
        })
        .collect::<Vec<_>>();
    Ok(lines.join("\n"))
}

fn execute_tool(
    cfg: &HubConfig,
    name: &str,
    args: &Value,
) -> Result<Value, String> {
    match name {
        "list_sessions" => {
            let body = hub_request(cfg, "GET", "/sessions", None)?;
            let text = format_sessions(&body, &cfg.session_id)?;
            Ok(json!({
                "content": [{ "type": "text", "text": text }]
            }))
        }
        "send_message" => {
            let to = args
                .get("to")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .unwrap_or("");
            let content = args
                .get("content")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .unwrap_or("");
            if to.is_empty() || content.is_empty() {
                return Ok(json!({
                    "isError": true,
                    "content": [{ "type": "text", "text": "参数错误：to 和 content 均不能为空。" }]
                }));
            }
            let payload = json!({
                "from_id": cfg.session_id,
                "to_name": to,
                "content": content
            });
            let body = hub_request(cfg, "POST", "/send", Some(&payload.to_string()))?;
            let parsed: Value =
                serde_json::from_str(&body).map_err(|e| format!("解析发送结果失败: {e}"))?;
            let to_name = parsed
                .get("to_name")
                .and_then(|v| v.as_str())
                .unwrap_or(to);
            let delivered = parsed
                .get("delivered_text")
                .and_then(|v| v.as_str())
                .unwrap_or(content);
            Ok(json!({
                "content": [{ "type": "text", "text": format!("已投递至 {to_name}: {delivered}") }]
            }))
        }
        other => Err(format!("Unknown tool: {other}")),
    }
}

/// 处理一条 MCP JSON-RPC 消息，返回需要写回 stdout 的响应（通知返回 None）。
fn handle_mcp_message(
    msg: &Value,
    cfg_provider: &mut dyn FnMut() -> Result<HubConfig, String>,
) -> Option<Value> {
    if msg.get("jsonrpc").and_then(|v| v.as_str()) != Some("2.0") {
        return None;
    }
    let method = msg.get("method").and_then(|v| v.as_str())?;
    let id_value = msg.get("id").cloned();
    let is_notification = match &id_value {
        None => true,
        Some(Value::Null) => true,
        Some(_) => false,
    };
    let response_id = || id_value.clone().unwrap_or(Value::Null);

    match method {
        "initialize" => {
            if is_notification {
                return None;
            }
            Some(json!({
                "jsonrpc": "2.0",
                "id": response_id(),
                "result": {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": SERVER_INFO_NAME, "version": SERVER_INFO_VERSION }
                }
            }))
        }
        "notifications/initialized" => None,
        "ping" => {
            if is_notification {
                None
            } else {
                Some(json!({ "jsonrpc": "2.0", "id": response_id(), "result": {} }))
            }
        }
        "tools/list" => {
            if is_notification {
                None
            } else {
                Some(json!({
                    "jsonrpc": "2.0",
                    "id": response_id(),
                    "result": { "tools": tools_definition() }
                }))
            }
        }
        "tools/call" => {
            if is_notification {
                return None;
            }
            let params = msg.get("params").cloned().unwrap_or(Value::Null);
            let tool_name = params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let tool_args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let result = match cfg_provider().and_then(|cfg| execute_tool(&cfg, tool_name, &tool_args)) {
                Ok(value) => value,
                Err(err) => json!({
                    "isError": true,
                    "content": [{ "type": "text", "text": err }]
                }),
            };
            Some(json!({
                "jsonrpc": "2.0",
                "id": response_id(),
                "result": result
            }))
        }
        other => {
            if is_notification {
                None
            } else {
                Some(json!({
                    "jsonrpc": "2.0",
                    "id": response_id(),
                    "error": {
                        "code": -32601,
                        "message": format!("Method not found: {other}")
                    }
                }))
            }
        }
    }
}

fn run_mcp_server() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = stdout.lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parsed: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(err) => {
                let _ = writeln!(
                    io::stderr(),
                    "[nudge-mcp-server] Invalid JSON-RPC line: {err}"
                );
                continue;
            }
        };
        let response = handle_mcp_message(&parsed, &mut hub_config_from_env);
        if let Some(resp) = response {
            if writeln!(out, "{resp}").is_err() {
                break;
            }
            let _ = out.flush();
        }
    }
}

fn cli_usage() -> &'static str {
    "用法:\n  nudge --list                      列出所有在线会话\n  nudge --to \"<目标名>\" \"<内容>\"    向目标会话终端流注入消息"
}

fn run_cli(args: &[String]) -> i32 {
    #[cfg(windows)]
    attach_parent_console();

    let Some(first) = args.first().map(|s| s.as_str()) else {
        println!("{}", cli_usage());
        return 0;
    };
    if first == "--help" || first == "-h" {
        println!("{}", cli_usage());
        return 0;
    }
    let cfg = match hub_config_from_env() {
        Ok(cfg) => cfg,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };

    if first == "--list" || first == "-l" {
        let body = match hub_request(&cfg, "GET", "/sessions", None) {
            Ok(body) => body,
            Err(err) => {
                eprintln!("{err}");
                return 1;
            }
        };
        let parsed: Value = match serde_json::from_str(&body) {
            Ok(v) => v,
            Err(err) => {
                eprintln!("获取会话列表失败: {err}");
                return 1;
            }
        };
        let Some(sessions) = parsed.as_array() else {
            eprintln!("获取会话列表失败: 响应格式异常");
            return 1;
        };
        if sessions.is_empty() {
            println!("在线会话 (0)");
            return 0;
        }
        println!("在线会话 ({}):", sessions.len());
        for s in sessions {
            let id = s.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let name = s.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let status = s.get("status").and_then(|v| v.as_str()).unwrap_or("");
            let marker = if id == cfg.session_id { "*" } else { " " };
            // 与 JS 版 padEnd(18) 对齐：按码点补空格
            let name_w = name.chars().count();
            let padded = if name_w < 18 {
                format!("{name}{}", " ".repeat(18 - name_w))
            } else {
                name.to_string()
            };
            println!("  {marker} {padded}  {id}  {status}");
        }
        return 0;
    }

    if first == "--to" {
        let target = args.get(1).map(|s| s.trim()).unwrap_or("");
        let content = args
            .get(2..)
            .map(|rest| rest.join(" "))
            .unwrap_or_default();
        let content = content.trim();
        if target.is_empty() || content.is_empty() {
            eprintln!("参数不足。用法: nudge --to \"<目标名>\" \"<内容>\"");
            return 1;
        }
        let payload = json!({
            "from_id": cfg.session_id,
            "to_name": target,
            "content": content
        });
        let body = match hub_request(&cfg, "POST", "/send", Some(&payload.to_string())) {
            Ok(body) => body,
            Err(err) => {
                eprintln!("{err}");
                return 1;
            }
        };
        let parsed: Value = match serde_json::from_str(&body) {
            Ok(v) => v,
            Err(err) => {
                eprintln!("发送消息失败: {err}");
                return 1;
            }
        };
        let to_name = parsed.get("to_name").and_then(|v| v.as_str()).unwrap_or(target);
        println!("已发送至 {to_name}: {content}");
        return 0;
    }

    eprintln!("未知参数: {first}");
    eprintln!("{}", cli_usage());
    1
}

#[cfg(windows)]
fn attach_parent_console() {
    use std::ffi::c_void;
    type Handle = *mut c_void;
    const ATTACH_PARENT_PROCESS: u32 = 0xFFFF_FFFF;
    const GENERIC_READ: u32 = 0x8000_0000;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const FILE_SHARE_READ: u32 = 0x1;
    const FILE_SHARE_WRITE: u32 = 0x2;
    const OPEN_EXISTING: u32 = 3;
    const INVALID_HANDLE_VALUE: Handle = -1isize as Handle;
    const STD_INPUT_HANDLE: u32 = (-10i32) as u32;
    const STD_OUTPUT_HANDLE: u32 = (-11i32) as u32;
    const STD_ERROR_HANDLE: u32 = (-12i32) as u32;
    const FILE_TYPE_UNKNOWN: u32 = 0;

    #[link(name = "kernel32")]
    extern "system" {
        fn AttachConsole(dwProcessId: u32) -> i32;
        fn CreateFileW(
            lpFileName: *const u16,
            dwDesiredAccess: u32,
            dwShareMode: u32,
            lpSecurityAttributes: Handle,
            dwCreationDisposition: u32,
            dwFlagsAndAttributes: u32,
            hTemplateFile: Handle,
        ) -> Handle;
        fn GetStdHandle(nStdHandle: u32) -> Handle;
        fn GetFileType(hFile: Handle) -> u32;
        fn SetStdHandle(nStdHandle: u32, hHandle: Handle) -> i32;
        fn SetConsoleOutputCP(wCodePageID: u32) -> i32;
        fn SetConsoleCP(wCodePageID: u32) -> i32;
    }

    unsafe {
        // 调试版本就是控制台子系统，可直接使用继承的 stdio；发布版是 GUI 子系统。
        if cfg!(debug_assertions) {
            return;
        }
        let valid = |h: Handle| -> bool {
            !h.is_null() && h != INVALID_HANDLE_VALUE && GetFileType(h) != FILE_TYPE_UNKNOWN
        };
        let out_existing = GetStdHandle(STD_OUTPUT_HANDLE);
        let err_existing = GetStdHandle(STD_ERROR_HANDLE);
        let in_existing = GetStdHandle(STD_INPUT_HANDLE);
        let need_out = !valid(out_existing);
        let need_err = !valid(err_existing);
        let need_in = !valid(in_existing);
        if need_out || need_err || need_in {
            if AttachConsole(ATTACH_PARENT_PROCESS) != 0 {
                let conout: Vec<u16> = "CONOUT$\0".encode_utf16().collect();
                if need_out || need_err {
                    let h = CreateFileW(
                        conout.as_ptr(),
                        GENERIC_READ | GENERIC_WRITE,
                        FILE_SHARE_READ | FILE_SHARE_WRITE,
                        std::ptr::null_mut(),
                        OPEN_EXISTING,
                        0,
                        std::ptr::null_mut(),
                    );
                    if h != INVALID_HANDLE_VALUE {
                        // 只填充原本无效的句柄，保留 PowerShell/Agent 重定向的管道与文件句柄
                        if need_out {
                            SetStdHandle(STD_OUTPUT_HANDLE, h);
                        }
                        if need_err {
                            SetStdHandle(STD_ERROR_HANDLE, h);
                        }
                    }
                }
                if need_in {
                    let conin: Vec<u16> = "CONIN$\0".encode_utf16().collect();
                    let inp = CreateFileW(
                        conin.as_ptr(),
                        GENERIC_READ | GENERIC_WRITE,
                        FILE_SHARE_READ | FILE_SHARE_WRITE,
                        std::ptr::null_mut(),
                        OPEN_EXISTING,
                        0,
                        std::ptr::null_mut(),
                    );
                    if inp != INVALID_HANDLE_VALUE {
                        SetStdHandle(STD_INPUT_HANDLE, inp);
                    }
                }
            }
        }
        // 输出 UTF-8 中文（管道/文件不受影响）
        SetConsoleOutputCP(65001);
        SetConsoleCP(65001);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::thread;

    fn spawn_fake_hub(response_body: &'static str, expected_path: &'static str) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                assert!(req.starts_with(&format!("GET {expected_path} ")) || req.contains(expected_path));
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    response_body.len(),
                    response_body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });
        port
    }

    #[test]
    fn mcp_initialize_and_tools_list_match_contract() {
        let mut no_cfg = || -> Result<HubConfig, String> {
            Err("should not be called".to_string())
        };
        let init = handle_mcp_message(
            &json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}),
            &mut no_cfg,
        )
        .unwrap();
        assert_eq!(init["result"]["serverInfo"]["name"], "nudge-mcp-server");
        assert_eq!(init["result"]["protocolVersion"], "2024-11-05");

        let tools = handle_mcp_message(
            &json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
            &mut no_cfg,
        )
        .unwrap();
        let names: Vec<&str> = tools["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, vec!["list_sessions", "send_message"]);

        // 通知不应产生响应
        assert!(handle_mcp_message(
            &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            &mut no_cfg
        )
        .is_none());
    }

    #[test]
    fn mcp_list_sessions_calls_hub_and_formats_output() {
        let body = r#"[{"id":"s1","name":"前端","status":"active"},{"id":"s2","name":"后端","status":"active"}]"#;
        let port = spawn_fake_hub(body, "/sessions");
        let cfg = HubConfig {
            port,
            token: "tok".to_string(),
            session_id: "s1".to_string(),
        };
        let mut provider = move || Ok(cfg.clone());
        let resp = handle_mcp_message(
            &json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_sessions","arguments":{}}}),
            &mut provider,
        )
        .unwrap();
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("* 前端 (s1) [active]"));
        assert!(text.contains("  后端 (s2) [active]"));
    }

    #[test]
    fn chunked_response_is_decoded() {
        let raw = b"6\r\n{\"a\":1\r\n1\r\n}\r\n0\r\n\r\n";
        assert_eq!(decode_chunked(raw).unwrap(), b"{\"a\":1}");
    }

    #[test]
    fn cli_wrappers_point_to_bridge_exe() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "nudge-bin-wrapper-{}-{stamp}",
            std::process::id()
        ));
        let exe = std::path::Path::new(r"D:\Apps\Nudge\nudge.exe");
        prepare_cli_bin_dir_for(&dir, exe).unwrap();
        #[cfg(windows)]
        {
            let cmd = std::fs::read_to_string(dir.join("nudge.cmd")).unwrap();
            assert!(cmd.contains(r"D:\Apps\Nudge\nudge.exe"));
            assert!(cmd.contains("--nudge-cli"));
            let sh = std::fs::read_to_string(dir.join("nudge")).unwrap();
            assert!(sh.contains("D:/Apps/Nudge/nudge.exe"));
            assert!(sh.contains("--nudge-cli"));
        }
        #[cfg(not(windows))]
        {
            let sh = std::fs::read_to_string(dir.join("nudge")).unwrap();
            assert!(sh.contains("--nudge-cli"));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
