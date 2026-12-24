use tauri::Webview;

use super::types::{AgentSessionRow, AgentSessionsPage};
use terax_state::workspace::{SpaceId, TabId};

#[tauri::command]
#[specta::specta]
pub async fn agent_sessions_list(
    space_id: SpaceId,
    webview: Webview,
) -> Result<AgentSessionsPage, String> {
    let _ = (space_id, webview);
    Err("not ready".into())
}

#[tauri::command]
#[specta::specta]
pub async fn agent_sessions_search(
    space_id: SpaceId,
    words: String,
    webview: Webview,
) -> Result<Vec<AgentSessionRow>, String> {
    let _ = (space_id, words, webview);
    Err("not ready".into())
}

#[tauri::command]
#[specta::specta]
pub async fn agent_session_continue(key: String, webview: Webview) -> Result<TabId, String> {
    let _ = (key, webview);
    Err("not ready".into())
}
