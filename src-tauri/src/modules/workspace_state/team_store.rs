use super::worker_request::{fingerprint, Member};
use super::worker_roles::Team;
use std::path::{Path, PathBuf};

pub(super) fn path(workspace: &Path, space: &str, root: &str) -> Result<PathBuf, String> {
    let key = fingerprint((space, root))?;
    Ok(workspace.with_file_name(format!("workers-{key}.json")))
}

pub(super) fn tasks_path(workspace: &Path, space: &str, root: &str) -> Result<PathBuf, String> {
    let key = fingerprint((space, root))?;
    Ok(workspace.with_file_name(format!("tasks-{key}.json")))
}

pub(super) fn load(path: &Path) -> Result<Team, String> {
    use std::io::Read;
    let file = match std::fs::File::open(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Team::default()),
        Err(_) => return Err("Cannot open team settings".into()),
        Ok(file) => file,
    };
    let mut bytes = Vec::new();
    file.take(65537)
        .read_to_end(&mut bytes)
        .map_err(|_| "Cannot read team settings")?;
    if bytes.len() > 65536 {
        return Err("Team settings are too large".into());
    }
    let team: Team = serde_json::from_slice(&bytes).map_err(|_| "Invalid team settings")?;
    team.validate()?;
    Ok(team)
}

pub(super) fn save(path: &Path, mut team: Team) -> Result<Team, String> {
    if team.revision != load(path)?.revision {
        return Err("Settings changed. Reopen settings before saving.".into());
    }
    team.revision = team.revision.checked_add(1).ok_or("revision overflow")?;
    team.validate()?;
    let bytes = serde_json::to_vec(&team).map_err(|_| "Invalid team")?;
    if bytes.len() > 65536 {
        return Err("Team settings are too large".into());
    }
    crate::modules::fs::file::write_atomic(path, &bytes)
        .map_err(|_| "Cannot save team settings")?;
    Ok(team)
}

pub(super) fn compose(team: &Team, members: &[Member]) -> Result<Vec<Member>, String> {
    if members.len() > 3 {
        return Err("Too many workers".into());
    }
    members
        .iter()
        .map(|m| {
            if m.brief.trim().is_empty() {
                return Err("Missing task".into());
            }
            team.check_model(&m.provider, m.model.as_deref())?;
            let mut member = m.clone();
            member.title = Some(super::worker_request::resolve_title(
                m.title.as_deref(),
                &m.brief,
            )?);
            member.brief = team.compose(
                m.role.as_deref(),
                &m.provider,
                &m.skills,
                &m.task_skills,
                &m.brief,
            )?;
            Ok(member)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn revision_and_space_boundary() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = dir.path().join("workspace.json");
        let a = path(&workspace, "a", "/same").unwrap();
        let b = path(&workspace, "b", "/same").unwrap();
        let team = load(&a).unwrap();
        assert!(!team.mcp);
        assert_eq!(save(&a, team.clone()).unwrap().revision, 1);
        assert!(save(&a, team).is_err());
        assert_eq!(load(&b).unwrap().revision, 0);
        assert_ne!(a, path(&workspace, "a", "/other").unwrap());
    }
}
