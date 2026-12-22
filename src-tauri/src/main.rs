#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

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
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let token = generate_random_token();
            let cli_dir = resolve_cli_bin_dir(app);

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
