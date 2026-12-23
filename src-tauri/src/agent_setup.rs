//! 自动为已安装的 CLI Agent 注册 Nudge MCP Server。
//!
//! 目标：用户安装 Nudge 后，直接在 Nudge 终端中启动 Claude Code / pi / agy / Codex
//! 即可跨会话通信，无需手动查找并配置 MCP。配置只写入各 Agent 自身的用户级配置，
//! 并保留其它已有设置；未检测到安装的 Agent 不会被创建配置文件。

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use toml_edit::{value, Array, DocumentMut, Item, Table};

const PI_DESC: &str = "Nudge 本地多会话通信：list_sessions 列出 Nudge 终端在线会话（Claude Code / pi / Codex / Antigravity 等），send_message 给指定会话名发送消息";

#[derive(Debug)]
pub struct SetupResult {
    pub agent: &'static str,
    pub path: PathBuf,
    pub changed: bool,
    pub error: Option<String>,
}

/// 启动时调用：检测本机已安装的 Agent 并确保其配置包含 nudge MCP Server。
/// `bridge_exe` 为当前 Nudge 可执行文件路径（通过 `--nudge-mcp` 内置模式运行原生 MCP Server）。
pub fn ensure_agent_mcp_configs(bridge_exe: &Path) -> Vec<SetupResult> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    let mut results = Vec::new();

    // Claude Code：已有 ~/.claude.json 或 ~/.claude 目录则视为已安装
    let claude_json = home.join(".claude.json");
    if claude_json.exists() || home.join(".claude").is_dir() {
        let res = ensure_claude_config(&claude_json, bridge_exe);
        results.push(SetupResult {
            agent: "claude",
            path: claude_json,
            changed: res.as_ref().copied().unwrap_or(false),
            error: res.err(),
        });
    }

    // pi：~/.pi/agent 存在则视为已安装
    let pi_dir = home.join(".pi").join("agent");
    if pi_dir.is_dir() {
        let pi_json = pi_dir.join("mcp.json");
        let res = ensure_pi_config(&pi_json, bridge_exe);
        results.push(SetupResult {
            agent: "pi",
            path: pi_json,
            changed: res.as_ref().copied().unwrap_or(false),
            error: res.err(),
        });
    }

    // Antigravity CLI：~/.gemini 存在则视为已安装
    let gemini_dir = home.join(".gemini");
    if gemini_dir.is_dir() {
        let agy_json = gemini_dir.join("config").join("mcp_config.json");
        let res = ensure_agy_config(&agy_json, bridge_exe);
        results.push(SetupResult {
            agent: "agy",
            path: agy_json,
            changed: res.as_ref().copied().unwrap_or(false),
            error: res.err(),
        });
    }

    // Codex：~/.codex 存在则视为已安装
    let codex_dir = home.join(".codex");
    if codex_dir.is_dir() {
        let codex_toml = codex_dir.join("config.toml");
        let res = ensure_codex_config(&codex_toml, bridge_exe);
        results.push(SetupResult {
            agent: "codex",
            path: codex_toml,
            changed: res.as_ref().copied().unwrap_or(false),
            error: res.err(),
        });
    }

    results
}

fn bridge_command(bridge_exe: &Path) -> Result<String, String> {
    let text = bridge_exe.to_string_lossy().into_owned();
    if text.trim().is_empty() {
        return Err("Nudge 可执行文件路径为空".to_string());
    }
    Ok(text)
}

fn read_json_object(path: &Path) -> Result<(Value, Option<String>), String> {
    if !path.exists() {
        return Ok((json!({}), None));
    }
    let raw = fs::read_to_string(path)
        .map_err(|e| format!("读取配置失败 ({}): {e}", path.display()))?;
    if raw.trim().is_empty() {
        return Ok((json!({}), Some(raw)));
    }
    let value: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("配置不是合法 JSON ({}): {e}", path.display()))?;
    if !value.is_object() {
        return Err(format!("配置根节点不是对象 ({})", path.display()));
    }
    Ok((value, Some(raw)))
}

fn write_json_if_changed(
    path: &Path,
    old_raw: Option<&str>,
    new_value: &Value,
) -> Result<bool, String> {
    let new_raw = serde_json::to_string_pretty(new_value)
        .map_err(|e| format!("序列化 JSON 失败: {e}"))?;
    let new_raw = format!("{new_raw}\n");
    if let Some(old) = old_raw {
        // 旧文件若本来就是等价格式，避免无意义重写
        if let Ok(old_value) = serde_json::from_str::<Value>(old) {
            if old_value == *new_value {
                return Ok(false);
            }
        }
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("创建配置目录失败 ({}): {e}", parent.display()))?;
    }
    fs::write(path, new_raw)
        .map_err(|e| format!("写入配置失败 ({}): {e}", path.display()))?;
    Ok(true)
}

fn set_nudge_server(
    path: &Path,
    bridge_exe: &Path,
    build_entry: impl FnOnce(&str) -> Value,
) -> Result<bool, String> {
    let command = bridge_command(bridge_exe)?;
    let (mut root, old_raw) = read_json_object(path)?;
    let obj = root
        .as_object_mut()
        .ok_or_else(|| format!("配置根节点不是对象 ({})", path.display()))?;
    let servers = obj
        .entry("mcpServers")
        .or_insert_with(|| json!({}));
    let servers_obj = servers
        .as_object_mut()
        .ok_or_else(|| format!("mcpServers 不是对象 ({})", path.display()))?;
    let entry = build_entry(&command);
    if servers_obj.get("nudge") == Some(&entry) {
        return Ok(false);
    }
    servers_obj.insert("nudge".to_string(), entry);
    write_json_if_changed(path, old_raw.as_deref(), &root)
}

pub fn ensure_claude_config(path: &Path, bridge_exe: &Path) -> Result<bool, String> {
    set_nudge_server(path, bridge_exe, |command| {
        json!({
            "type": "stdio",
            "command": command,
            "args": ["--nudge-mcp"],
            "env": {}
        })
    })
}

pub fn ensure_pi_config(path: &Path, bridge_exe: &Path) -> Result<bool, String> {
    set_nudge_server(path, bridge_exe, |command| {
        json!({
            "command": command,
            "args": ["--nudge-mcp"],
            "description": PI_DESC
        })
    })
}

pub fn ensure_agy_config(path: &Path, bridge_exe: &Path) -> Result<bool, String> {
    set_nudge_server(path, bridge_exe, |command| {
        json!({
            "command": command,
            "args": ["--nudge-mcp"],
            "disabled": false
        })
    })
}

pub fn ensure_codex_config(path: &Path, bridge_exe: &Path) -> Result<bool, String> {
    let command = bridge_command(bridge_exe)?;
    let old = if path.exists() {
        fs::read_to_string(path)
            .map_err(|e| format!("读取配置失败 ({}): {e}", path.display()))?
    } else {
        String::new()
    };
    let mut doc: DocumentMut = if old.trim().is_empty() {
        DocumentMut::new()
    } else {
        old.parse::<DocumentMut>()
            .map_err(|e| format!("配置不是合法 TOML ({}): {e}", path.display()))?
    };

    let servers_item = doc
        .entry("mcp_servers")
        .or_insert_with(|| Item::Table(Table::new()));
    let servers = servers_item
        .as_table_mut()
        .ok_or_else(|| format!("mcp_servers 不是表 ({})", path.display()))?;

    let mut entry = Table::new();
    entry["command"] = value(command);
    let mut args = Array::new();
    args.push("--nudge-mcp");
    entry["args"] = value(args);

    servers.insert("nudge", Item::Table(entry));
    let new = doc.to_string();
    if new == old {
        return Ok(false);
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("创建配置目录失败 ({}): {e}", parent.display()))?;
    }
    fs::write(path, new)
        .map_err(|e| format!("写入配置失败 ({}): {e}", path.display()))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nudge-agent-setup-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn claude_config_preserves_existing_keys_and_is_idempotent() {
        let dir = temp_dir();
        let path = dir.join(".claude.json");
        fs::write(
            &path,
            r#"{"theme":"dark","mcpServers":{"other":{"command":"x"}}}"#,
        )
        .unwrap();
        let exe = Path::new(r"D:\Apps\Nudge\nudge.exe");

        assert!(ensure_claude_config(&path, exe).unwrap());
        let parsed: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(parsed["theme"], "dark");
        assert_eq!(parsed["mcpServers"]["other"]["command"], "x");
        assert_eq!(parsed["mcpServers"]["nudge"]["command"], exe.to_string_lossy().as_ref());
        assert_eq!(parsed["mcpServers"]["nudge"]["args"][0], "--nudge-mcp");
        assert_eq!(parsed["mcpServers"]["nudge"]["type"], "stdio");

        // 第二次调用不应改动（值等价返回 false）
        assert!(!ensure_claude_config(&path, exe).unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pi_and_agy_configs_use_expected_formats() {
        let dir = temp_dir();
        let exe = Path::new(r"D:\Apps\Nudge\nudge.exe");

        let pi_path = dir.join("pi").join("mcp.json");
        assert!(ensure_pi_config(&pi_path, exe).unwrap());
        let pi: Value = serde_json::from_str(&fs::read_to_string(&pi_path).unwrap()).unwrap();
        assert_eq!(pi["mcpServers"]["nudge"]["command"], exe.to_string_lossy().as_ref());
        assert_eq!(pi["mcpServers"]["nudge"]["args"][0], "--nudge-mcp");
        assert!(pi["mcpServers"]["nudge"]["description"].as_str().unwrap().contains("Nudge"));

        let agy_path = dir.join("agy").join("mcp_config.json");
        assert!(ensure_agy_config(&agy_path, exe).unwrap());
        let agy: Value = serde_json::from_str(&fs::read_to_string(&agy_path).unwrap()).unwrap();
        assert_eq!(agy["mcpServers"]["nudge"]["disabled"], false);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn codex_config_adds_section_and_preserves_existing_toml() {
        let dir = temp_dir();
        let path = dir.join("config.toml");
        fs::write(&path, "model = \"gpt-5\"\n\n[mcp_servers.other]\ncommand = \"foo\"\n").unwrap();
        let exe = Path::new(r"D:\Apps\Nudge\nudge.exe");

        assert!(ensure_codex_config(&path, exe).unwrap());
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("model = \"gpt-5\""));
        assert!(text.contains("[mcp_servers.other]"));
        assert!(text.contains("[mcp_servers.nudge]"));
        assert!(text.contains(exe.to_string_lossy().as_ref()));
        assert!(text.contains("--nudge-mcp"));
        // 幂等
        assert!(!ensure_codex_config(&path, exe).unwrap());
        let _ = fs::remove_dir_all(&dir);
    }
}
