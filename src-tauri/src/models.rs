use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionStatus {
    Active,
    Closed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: String,
    pub name: String,
    pub cwd: String,
    pub status: SessionStatus,
    pub created_at: u64,
    pub last_output_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyOutputEvent {
    pub session_id: String,
    pub data: String,
    pub timestamp: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SendMessageRequest {
    pub from_id: String,
    pub to_name: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SendMessageResponse {
    pub ok: bool,
    pub from_name: String,
    pub to_id: String,
    pub to_name: String,
    pub delivered_text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct HubErrorResponse {
    pub error: String,
}
