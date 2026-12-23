//! Finished and running tasks per Space, beside the team file.
use super::*;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub(super) const MAX_FINISHED: usize = 50;
const MAX_BYTES: usize = 256 * 1024;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Task {
    pub task_id: String,
    pub title: String,
    pub tab_name: String,
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub report: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact: Option<String>,
    pub started_at: u64,
    pub ended_at: u64,
}

impl Task {
    pub(super) fn json(&self) -> Value {
        serde_json::to_value(self).unwrap_or(Value::Null)
    }

    pub(super) fn running(id: &str, run: &Live) -> Self {
        Self {
            task_id: id.to_owned(),
            title: run.title.clone(),
            tab_name: run.name.clone(),
            provider: run.provider.clone(),
            model: run.model.clone(),
            role: run.role.clone(),
            state: "running".into(),
            report: run.report.clone(),
            artifact: run.artifact.as_ref().and_then(|r| r.path.clone()),
            started_at: run.started_at,
            ended_at: run.updated_at,
        }
    }

    pub(super) fn finished(id: &str, run: &Live, state: &str, now: u64) -> Self {
        Self {
            task_id: id.to_owned(),
            title: run.title.clone(),
            tab_name: run.name.clone(),
            provider: run.provider.clone(),
            model: run.model.clone(),
            role: run.role.clone(),
            state: state.to_owned(),
            report: run.report.clone(),
            artifact: run.artifact.as_ref().and_then(|r| r.path.clone()),
            started_at: run.started_at,
            ended_at: now,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    tasks: Vec<Task>,
}

#[derive(Default)]
pub(super) struct Tasks {
    finished: HashMap<String, Vec<Task>>,
    paths: HashMap<String, PathBuf>,
    loaded: HashSet<String>,
    dirty: HashSet<String>,
}

impl Tasks {
    /// First load per Space; later calls keep the entries in memory.
    pub(super) fn ensure(&mut self, space: &str, path: PathBuf) {
        if self
            .paths
            .insert(space.to_owned(), path.clone())
            .is_some_and(|old| old != path)
        {
            self.loaded.remove(space);
        }
        if !self.loaded.insert(space.to_owned()) {
            return;
        }
        let mut entries = read(&path);
        for task in &mut entries {
            if task.state == "running" {
                task.state = "unknown".into();
            }
        }
        entries.retain(|task| {
            matches!(
                task.state.as_str(),
                "done" | "stopped" | "failed" | "ended" | "unknown"
            )
        });
        entries.sort_by(|a, b| {
            (b.ended_at, b.started_at).cmp(&(a.ended_at, a.started_at))
        });
        entries.truncate(MAX_FINISHED);
        self.finished.insert(space.to_owned(), entries);
    }

    pub(super) fn finished(&self, space: &str) -> &[Task] {
        self.finished
            .get(space)
            .map(Vec::as_slice)
            .unwrap_or_default()
    }

    pub(super) fn touch(&mut self, space: &str) {
        self.dirty.insert(space.to_owned());
    }

    /// Newest first; a task is in the list once.
    pub(super) fn finish(&mut self, space: &str, task: Task) {
        let list = self.finished.entry(space.to_owned()).or_default();
        list.retain(|t| t.task_id != task.task_id);
        list.insert(0, task);
        list.truncate(MAX_FINISHED);
        self.dirty.insert(space.to_owned());
    }

    pub(super) fn clear(&mut self, space: &str) -> bool {
        let Some(list) = self.finished.get_mut(space) else {
            return false;
        };
        if list.is_empty() {
            return false;
        }
        list.clear();
        self.dirty.insert(space.to_owned());
        true
    }

    fn take_dirty(&mut self) -> Vec<(String, PathBuf)> {
        let spaces: Vec<String> = self.dirty.drain().collect();
        spaces
            .into_iter()
            .filter_map(|space| {
                let path = self.paths.get(&space)?.clone();
                Some((space, path))
            })
            .collect()
    }

    fn encode(&self, finished: Vec<Task>, running: Vec<Task>) -> Vec<u8> {
        let mut tasks = running;
        tasks.extend(finished);
        serde_json::to_vec(&File { tasks }).unwrap_or_default()
    }
}

impl Workers {
    /// Write the changed Spaces. The workers lock is not held here, and a
    /// failed write never blocks a worker.
    pub(super) fn take_task_writes(&mut self) -> Vec<(PathBuf, Vec<u8>)> {
        let dirty = self.tasks.take_dirty();
        dirty
            .into_iter()
            .map(|(space, path)| {
                let running: Vec<Task> = self
                    .live
                    .iter()
                    .filter(|(_, run)| run.space == space)
                    .map(|(id, run)| Task::running(id, run))
                    .collect();
                let finished = self.tasks.finished(&space).to_vec();
                (path, self.tasks.encode(finished, running))
            })
            .collect()
    }
}

fn read(path: &Path) -> Vec<Task> {
    use std::io::Read;
    let Ok(file) = std::fs::File::open(path) else {
        return Vec::new();
    };
    let mut bytes = Vec::new();
    if file.take((MAX_BYTES + 1) as u64).read_to_end(&mut bytes).is_err() {
        return Vec::new();
    }
    if bytes.len() > MAX_BYTES {
        return Vec::new();
    }
    serde_json::from_slice::<File>(&bytes)
        .map(|file| file.tasks)
        .unwrap_or_default()
}

pub(super) fn flush(writes: Vec<(PathBuf, Vec<u8>)>) {
    for (path, bytes) in writes {
        if crate::modules::fs::file::write_atomic(&path, &bytes).is_err() {
            continue;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        }
    }
}
