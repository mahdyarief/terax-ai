//! Host resource usage for the status bar: CPU, memory, Terax's own memory
//! (the app and every process it started, such as shells and their jobs) and
//! the load average. A browser on `/app` reads it through the relay, so it
//! shows the host machine, not the browser's.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

/// Keeps one `System` between calls: CPU usage is the change since the
/// previous refresh, so a fresh one would always read 0 %.
pub struct SysMonState {
    /// None where sysinfo cannot read this OS; the command then says so.
    system: Arc<Mutex<Option<System>>>,
}

impl Default for SysMonState {
    fn default() -> Self {
        let system = System::new().ok().map(|mut system| {
            // The first sample is the baseline the first reading compares to.
            system.refresh_cpu_usage();
            system
        });
        Self {
            system: Arc::new(Mutex::new(system)),
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResourceUsage {
    /// All cores together, 0–100.
    pub cpu_percent: f32,
    pub mem_used_bytes: u64,
    pub mem_total_bytes: u64,
    /// Resident memory of Terax and every process below it.
    pub terax_bytes: u64,
    /// The one-minute load average; none where the OS has none (Windows).
    pub load1: Option<f64>,
    /// Logical CPUs, so the card can say what 100 % means.
    pub cpu_count: usize,
    /// The machine's name, so a browser on /app sees which host it reads.
    pub host_name: Option<String>,
}

/// Resident memory of `root` and all its descendants. `processes` maps each
/// pid to its parent and its resident bytes. A cycle in the parent links
/// (pid reuse) cannot loop: each pid is counted once.
pub(crate) fn tree_bytes(processes: &HashMap<u32, (Option<u32>, u64)>, root: u32) -> u64 {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (&pid, &(parent, _)) in processes {
        if let Some(parent) = parent {
            if parent != pid {
                children.entry(parent).or_default().push(pid);
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    let mut stack = vec![root];
    let mut total = 0;
    while let Some(pid) = stack.pop() {
        if !seen.insert(pid) {
            continue;
        }
        if let Some(&(_, bytes)) = processes.get(&pid) {
            total += bytes;
        }
        if let Some(kids) = children.get(&pid) {
            stack.extend(kids.iter().copied());
        }
    }
    total
}

fn sample(system: &mut System) -> ResourceUsage {
    system.refresh_cpu_usage();
    system.refresh_memory();
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        // Without `without_tasks`, Linux lists every thread as a process
        // sharing its parent's memory, and the tree sum counted it once per
        // thread (49 GB for a 1 GB Terax).
        ProcessRefreshKind::nothing().with_memory().without_tasks(),
    );
    let processes: HashMap<u32, (Option<u32>, u64)> = system
        .processes()
        .iter()
        .filter(|(_, process)| process.thread_kind().is_none())
        .map(|(pid, process)| {
            (
                pid.as_u32(),
                (process.parent().map(Pid::as_u32), process.memory()),
            )
        })
        .collect();
    // Windows has no load average; there sysinfo reports an error or zeros.
    let load1 = if cfg!(windows) {
        None
    } else {
        System::load_average().ok().map(|load| load.one)
    };
    ResourceUsage {
        cpu_percent: system.global_cpu_usage(),
        mem_used_bytes: system.used_memory(),
        mem_total_bytes: system.total_memory(),
        terax_bytes: tree_bytes(&processes, std::process::id()),
        load1,
        cpu_count: system.cpus().len(),
        host_name: System::host_name().ok(),
    }
}

/// One reading of the host's resources. It walks every process, so it runs
/// on a blocking worker, never on the main thread a sync command would use.
#[tauri::command]
pub async fn sys_resource_usage(
    state: tauri::State<'_, SysMonState>,
) -> Result<ResourceUsage, String> {
    let system = Arc::clone(&state.system);
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = system.lock().unwrap_or_else(|e| e.into_inner());
        let system = guard
            .as_mut()
            .ok_or_else(|| "resource usage is not available on this system".to_string())?;
        Ok(sample(system))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table(rows: &[(u32, Option<u32>, u64)]) -> HashMap<u32, (Option<u32>, u64)> {
        rows.iter()
            .map(|&(pid, parent, bytes)| (pid, (parent, bytes)))
            .collect()
    }

    #[test]
    fn counts_the_app_and_every_process_below_it() {
        // 10 is Terax; 11 and 12 are shells; 13 is a job in shell 11.
        let processes = table(&[
            (1, None, 1_000),
            (10, Some(1), 100),
            (11, Some(10), 20),
            (12, Some(10), 30),
            (13, Some(11), 5),
            (20, Some(1), 7_000),
        ]);
        assert_eq!(tree_bytes(&processes, 10), 155);
    }

    #[test]
    fn a_parent_cycle_is_counted_once() {
        let processes = table(&[(10, Some(11), 100), (11, Some(10), 20), (12, Some(12), 3)]);
        assert_eq!(tree_bytes(&processes, 10), 120);
        assert_eq!(tree_bytes(&processes, 12), 3);
    }

    #[test]
    fn an_unknown_root_has_no_memory() {
        assert_eq!(tree_bytes(&table(&[(1, None, 9)]), 42), 0);
    }

    #[test]
    fn a_reading_covers_this_process_and_the_host() {
        let state = SysMonState::default();
        let mut guard = state.system.lock().unwrap();
        let usage = sample(guard.as_mut().expect("sysinfo supports this OS"));
        assert!(usage.mem_total_bytes > 0);
        assert!(usage.mem_used_bytes <= usage.mem_total_bytes);
        assert!(usage.terax_bytes > 0, "the test process itself has memory");
        // Threads share their process's memory; counted once each, the sum
        // ran past the machine's total.
        assert!(usage.terax_bytes <= usage.mem_total_bytes);
        assert!((0.0..=100.0).contains(&usage.cpu_percent));
        assert!(usage.cpu_count > 0);
        if cfg!(windows) {
            assert!(usage.load1.is_none());
        }
    }
}
