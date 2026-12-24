use tauri::AppHandle;

use super::types::{
    GithubFiles, GithubFound, GithubItem, GithubProblem, GithubRepo, MergeMethod, Result,
};
use crate::modules::workspace::WorkspaceEnv;

/// Only local folders may establish a GitHub repository context.
pub(crate) fn only_local(workspace: Option<WorkspaceEnv>) -> Result<()> {
    match WorkspaceEnv::from_option(workspace) {
        WorkspaceEnv::Local => Ok(()),
        WorkspaceEnv::Wsl { .. } => Err(GithubProblem::Wsl),
        WorkspaceEnv::Ssh { .. } => Err(GithubProblem::failed(
            "GitHub is only supported in local workspaces",
        )),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn github_repository(
    folder: String,
    workspace: Option<WorkspaceEnv>,
    app: AppHandle,
) -> Result<GithubRepo> {
    only_local(workspace)?;
    let _ = (folder, app);
    Err(GithubProblem::failed("not ready"))
}

#[tauri::command]
#[specta::specta]
pub async fn github_item(repo: GithubRepo, number: u32, app: AppHandle) -> Result<GithubItem> {
    let _ = (repo, number, app);
    Err(GithubProblem::failed("not ready"))
}

#[tauri::command]
#[specta::specta]
pub async fn github_files(
    repo: GithubRepo,
    number: u32,
    base: String,
    head: String,
    app: AppHandle,
) -> Result<GithubFiles> {
    let _ = (repo, number, base, head, app);
    Err(GithubProblem::failed("not ready"))
}

#[tauri::command]
#[specta::specta]
pub async fn github_mine(repo: GithubRepo, app: AppHandle) -> Result<Vec<GithubFound>> {
    let _ = (repo, app);
    Err(GithubProblem::failed("not ready"))
}

#[tauri::command]
#[specta::specta]
pub async fn github_search(
    repo: GithubRepo,
    words: String,
    app: AppHandle,
) -> Result<Vec<GithubFound>> {
    let _ = (repo, words, app);
    Err(GithubProblem::failed("not ready"))
}

#[tauri::command]
#[specta::specta]
pub async fn github_merge(
    repo: GithubRepo,
    number: u32,
    method: MergeMethod,
    head: String,
    app: AppHandle,
) -> Result<()> {
    let _ = (repo, number, method, head, app);
    Err(GithubProblem::failed("not ready"))
}
