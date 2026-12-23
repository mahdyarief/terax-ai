//! A follow-up that continues the agent conversation of an earlier worker.
//!
//! Approving one claims the conversation, ends the old process, waits until it
//! is gone and only then starts the new run. A claim is never given back, so a
//! conversation has at most one live process; after any failure the next
//! follow-up is a new conversation.
use super::super::worker_request::{Member, WORKER_SCOPE};
use super::delegation::Coordinator;
use super::*;
use crate::modules::pty::worker::Ended;
use crate::modules::{agent_command, agent_resume};
use terax_control_protocol::hook::AgentEvent;
use terax_state::settings::Settings;
use terax_state::workspace::PaneNode;

/// Exited workers a coordinator can still name, over all Spaces.
const MAX_EXITED: usize = 8;
/// An agent may need a moment to save its session after the hangup.
pub(super) const END_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
pub(super) const STILL_RUNNING: &str = "The old worker's process did not end, so its follow-up was not \
    started. Review the task again to start it as a new conversation.";

/// The agent conversation of one run, known only from the authenticated hook
/// events of its own terminal. The id is never shown, logged or sent.
#[derive(Clone, Default)]
pub(super) struct Talk {
    id: Option<String>,
    /// Another session, a takeover or an earlier claim: never continue it.
    lost: bool,
    /// Agents find a session only from the folder it was made in.
    root: String,
    ended: Ended,
}

impl Talk {
    pub(super) fn new(root: &str, ended: Ended) -> Self {
        Self { root: root.into(), ended, ..Self::default() }
    }
    pub(super) fn seen(&mut self, id: &str) {
        self.lost |= !agent_resume::valid_session_id(id)
            || self.id.as_deref().is_some_and(|known| known != id);
        self.id = Some(id.to_owned());
    }
    /// Also true while no desktop view has taken the terminal's last output.
    pub(super) fn ended(&self) -> bool {
        self.ended.now()
    }
    pub(super) fn lose(&mut self) {
        self.lost = true;
    }
    fn proven(&self) -> Option<&str> {
        self.id.as_deref().filter(|_| !self.lost)
    }
    /// The session of this conversation, only from the same root and never
    /// after it was lost or replaced.
    pub(super) fn session_for(&self, root: &str) -> Option<&str> {
        (self.root == root).then(|| self.proven()).flatten()
    }
    pub(super) fn has_session(&self) -> bool {
        self.proven().is_some()
    }
}

/// What a follow-up needs from a worker, also after its process has exited.
#[derive(Clone)]
pub(super) struct Past {
    pub(super) run: String,
    pub(super) space: String,
    pub(super) epoch: u64,
    pub(super) coordinator: Option<u32>,
    pub(super) pty: u32,
    pub(super) name: String,
    pub(super) provider: String,
    pub(super) model: Option<String>,
    pub(super) role: Option<String>,
    /// Who approved the worker: host authority or a person.
    pub(super) owner_session: String,
    /// A person took this worker over; it never counts as the coordinator's
    /// own again, also after it was returned.
    pub(super) taken_over: bool,
    /// Still running without a report: its process must not be ended.
    busy: bool,
    talk: Talk,
}

impl Past {
    /// The coordinator's own worker for a stop or follow-up; a worker a person
    /// started or took over never is, also after it was returned.
    pub(super) fn own_for(&self, host_session: &str) -> bool {
        self.owner_session == host_session && !self.taken_over
    }

    /// None for a worker that a person controls or that left its Space.
    pub(super) fn of(run_id: &str, run: &Live) -> Option<Self> {
        (!run.manual && !run.hidden).then(|| Self {
            run: run_id.to_owned(),
            space: run.space.clone(),
            epoch: run.epoch,
            coordinator: run.coordinator,
            pty: run.pty,
            name: run.name.clone(),
            provider: run.provider.clone(),
            model: run.model.clone(),
            role: run.role.clone(),
            owner_session: run.owner_session.clone(),
            taken_over: run.taken_over,
            busy: run.report.is_none() && !run.complete,
            talk: run.talk.clone(),
        })
    }

    fn session(&self, model: &Workspace, root: &str) -> Option<String> {
        let id = self.talk.proven()?;
        (!self.busy && self.talk.root == root && !open_elsewhere(model, id, self.pty))
            .then(|| id.to_owned())
    }

    /// Whether a follow-up reviewed now would continue this conversation.
    pub(super) fn continues(&self, settings: &Settings, model: &Workspace, root: &str) -> bool {
        self.session(model, root).is_some_and(|id| {
            agent_command::resolve(settings, &self.provider, WORKER_SCOPE)
                .is_ok_and(|agent| agent_resume::continue_args(&self.provider, &agent, &id).is_some())
        })
    }
}

/// Another pane holds the session, or will resume it when it is opened again.
pub(super) fn open_elsewhere(model: &Workspace, id: &str, own_pty: u32) -> bool {
    fn holds(node: &PaneNode, id: &str, own_pty: u32) -> bool {
        match node {
            PaneNode::Leaf { session, pty_id, .. } => {
                *pty_id != Some(own_pty) && session.as_ref().is_some_and(|s| s.session_id == id)
            }
            PaneNode::Split { children, .. } => children.iter().any(|c| holds(c, id, own_pty)),
        }
    }
    model.spaces().iter().flat_map(|s| &s.tabs).any(|tab| match &tab.kind {
        TabKind::Terminal(terminal) => holds(&terminal.tree, id, own_pty),
        _ => false,
    })
}

/// Where a follow-up is reviewed; every part must match the old worker.
pub(super) struct Place<'a> {
    pub(super) model: &'a Workspace,
    pub(super) space: &'a str,
    pub(super) root: &'a str,
    pub(super) epoch: u64,
    pub(super) coordinator: Option<u32>,
}

/// Every way a run leaves the live list, without the allowed-active count.
pub(super) fn leave_run_bare(
    live: &mut HashMap<String, Live>,
    tasks: &mut super::tasks::Tasks,
    exited: &mut Vec<Past>,
    tasklists: &mut super::tasks::TaskLists,
    run_id: &str,
    state: Option<&'static str>,
    coordinator_live: bool,
) {
    let Some(run) = live.remove(run_id) else {
        return;
    };
    let now = clock();
    let requested = state;
    let state = state.unwrap_or_else(|| {
        if run.report_state.as_deref() == Some("failed") {
            "failed"
        } else if run.report.is_some() {
            "done"
        } else {
            "ended"
        }
    });
    tasks.finish(&run.space, super::tasks::Task::finished(run_id, &run, state, now));
    // Only the person can look at what Freebuff left: it has no session a
    // coordinator could continue or read.
    let needs_person = requested.is_none() && run.is_freebuff();
    let early = run.report.is_none() && now.saturating_sub(run.started_at) <= super::REACH_EARLY_MS;
    let notes = [
        needs_person.then(|| {
            "Freebuff ended without a report. Check what it changed, or start it again.".to_owned()
        }),
        early.then(|| format!("Ended right after its start. It ran: {}", run.ran)),
    ];
    let ended = notes.into_iter().flatten().reduce(|told, ran| format!("{told} {ran}"));
    tasklists.run_exit(
        &run.space,
        run_id,
        &run.title,
        run.report_state.as_deref(),
        run.report.as_deref(),
        requested,
        ended,
        needs_person,
        coordinator_live,
        now,
    );
    let Some(past) = Past::of(run_id, &run).filter(|p| p.coordinator.is_some()) else {
        return;
    };
    exited.retain(|p| p.space != past.space || p.name != past.name);
    if exited.len() >= MAX_EXITED {
        exited.remove(0);
    }
    exited.push(Past { busy: false, ..past });
}

/// Every way a run leaves the live list: exit, stop, a follow-up that
/// replaces it, and runs a person controls.
#[allow(clippy::too_many_arguments)]
pub(super) fn leave_run(
    live: &mut HashMap<String, Live>,
    tasks: &mut super::tasks::Tasks,
    exited: &mut Vec<Past>,
    tasklists: &mut super::tasks::TaskLists,
    coordinators: &mut HashMap<String, Coordinator>,
    run_id: &str,
    state: Option<&'static str>,
    coordinator_live: bool,
) {
    let started = live.get(run_id).map(|r| (r.allow_id, r.space.clone()));
    if let Some((Some(id), space)) = started {
        if let Some(allow) = coordinators
            .get_mut(&space)
            .and_then(|c| c.allow.as_mut())
            .filter(|a| a.id == id)
        {
            allow.active = allow.active.saturating_sub(1);
        }
    }
    leave_run_bare(live, tasks, exited, tasklists, run_id, state, coordinator_live);
}

impl Workers {
    pub(super) fn leave(&mut self, run_id: &str, state: Option<&'static str>) {
        let now = clock();
        let coordinator_live = self
            .live
            .get(run_id)
            .and_then(|run| self.coordinators.get(&run.space))
            .is_some_and(|c| c.live);
        let early = self.live.get(run_id).is_some_and(|run| {
            run.reach_tools
                && !self
                    .contacts
                    .get(&run.pty)
                    .is_some_and(|at| *at >= run.reach_since)
                && now.saturating_sub(run.reach_since) <= super::REACH_EARLY_MS
        });
        leave_run(
            &mut self.live,
            &mut self.tasks,
            &mut self.exited,
            &mut self.tasklists,
            &mut self.coordinators,
            run_id,
            state,
            coordinator_live,
        );
        if early {
            self.finished_reach
                .insert(run_id.to_owned(), "stopped_early");
        }
        self.prune_finished_reach();
    }

    /// Keep a bounded record of a worker whose process is gone or stopped.
    pub(super) fn retire(&mut self, run_id: &str) {
        self.leave(run_id, None);
    }

    /// Records end with their activation, their coordinator or their name.
    pub(super) fn forget_exited(&mut self, space: &str, epoch: u64) {
        let bound = self.coordinators.get(space).filter(|c| c.live).map(|c| c.pty);
        let live = &self.live;
        self.exited.retain(|p| {
            p.space != space
                || p.epoch == epoch
                    && p.coordinator == bound
                    && !live.values().any(|r| r.space == space && r.name == p.name)
        });
    }

    pub(super) fn past(&self, run_id: &str) -> Option<Past> {
        match self.live.get(run_id) {
            Some(run) => Past::of(run_id, run),
            None => self.exited.iter().find(|p| p.run == run_id).cloned(),
        }
    }

    fn resume(&self, at: &Place, member: &Member) -> Option<String> {
        let past = self.past(member.origin.as_deref()?)?;
        let same = past.space == at.space
            && past.epoch == at.epoch
            && past.coordinator.is_some()
            && past.coordinator == at.coordinator
            && past.provider == member.provider;
        same.then(|| past.session(at.model, at.root)).flatten()
    }

    /// The session each member may continue. The first of two follow-ups to one
    /// worker gets it, the other starts a new conversation.
    pub(super) fn resumes(&self, at: &Place, members: &[Member]) -> Vec<Option<String>> {
        let mut taken = std::collections::HashSet::new();
        members
            .iter()
            .map(|m| taken.insert(m.origin.as_deref()?).then(|| self.resume(at, m)).flatten())
            .collect()
    }

    /// The sessions an approval is checked with: looked up again until it is
    /// taken, then the reviewed ones, so a repeated approval still answers.
    pub(super) fn approval_resumes(
        &self,
        approval_id: &str,
        at: &Place,
        members: &[Member],
    ) -> Vec<Option<String>> {
        match self.tickets.get(approval_id) {
            Some(t) if !t.is_pending() => t.resumes.clone(),
            _ => self.resumes(at, members),
        }
    }

    /// Take the conversation for one approved member and ask the old process to
    /// end. The caller waits for `Ended` before it starts anything.
    pub(super) fn claim(
        &mut self,
        view: &HostView,
        at: &Place,
        member: &Member,
        session: Option<&str>,
        stop: impl FnOnce(u32) -> Result<(), String>,
    ) -> Result<(u32, Ended), String> {
        let run_id = member.origin.as_deref().ok_or("stale_context")?;
        if session.is_none() || self.resume(at, member).as_deref() != session {
            return Err("stale_context".into());
        }
        if let Some(pty) = self.live.get(run_id).map(|r| r.pty) {
            stop(pty)?;
            let _ = self.registry.record_exit(view, run_id, &pty.to_string());
            self.leave(run_id, Some("done"));
        }
        let past = self.exited.iter_mut().find(|p| p.run == run_id).ok_or("stale_context")?;
        past.talk.lose();
        Ok((past.pty, past.talk.ended.clone()))
    }

    /// Another agent started by the worker does not change its conversation.
    fn session_seen(&mut self, pane: u32, pty: u32, agent: &str, id: &str) {
        let own = |r: &&mut Live| r.pty == pty && r.pane == pane && r.provider == agent;
        if let Some(run) = self.live.values_mut().find(own) {
            run.talk.seen(id);
        }
        for coordinator in self.coordinators.values_mut() {
            coordinator.session_seen(pane, pty, agent, id);
        }
    }
}

/// An authenticated hook event of the current agent run in its pane.
pub(crate) fn session_seen(app: &AppHandle, event: &AgentEvent) {
    let (Some(id), Some(state)) =
        (event.facts.session_id.as_deref(), app.try_state::<Mutex<Workers>>())
    else {
        return;
    };
    state.lock().unwrap_or_else(|e| e.into_inner()).session_seen(
        event.pane_id,
        event.pty_id,
        event.agent.as_str(),
        id,
    );
}

#[cfg(test)]
mod tests {
    use super::super::super::worker_request::tests::settings;
    use super::super::delegation::tests::coordinator;
    use super::super::tests::{host_view, live, ticket, two_live_workers};
    use super::*;
    use std::time::Duration;
    use terax_state::workspace::AgentSessionRef;

    const ROOT: &str = "/root";

    fn talk(id: &str, ended: bool) -> Talk {
        let mut talk = Talk::new(ROOT, Ended::fake(ended));
        talk.seen(id);
        talk
    }

    /// Two reported codex workers of coordinator 2, sessions `s-0` and `s-1`.
    fn rig() -> (Workers, Workspace, SpaceScope, [String; 2]) {
        let (mut workers, model, scope, ids) = two_live_workers();
        for (i, id) in ids.iter().enumerate() {
            let run = workers.live.get_mut(id).unwrap();
            run.coordinator = Some(2);
            run.talk = talk(&format!("s-{i}"), true);
            run.set_report("done", None);
        }
        workers.coordinators.insert(scope.space_id.clone(), coordinator(5, true, 2));
        (workers, model, scope, ids)
    }

    fn place<'a>(model: &'a Workspace, space: &'a str) -> Place<'a> {
        Place { model, space, root: ROOT, epoch: 5, coordinator: Some(2) }
    }

    fn next(origin: &str) -> Member {
        Member {
            provider: "codex".into(),
            tab_name: format!("{origin}-next"),
            brief: "more".into(),
            origin: Some(origin.into()),
            ..Member::default()
        }
    }

    #[test]
    fn a_session_counts_only_from_its_own_pane_and_while_it_stays_the_same() {
        let (mut workers, _, _, [a, _]) = rig();
        let (pane, pty) = (workers.live[&a].pane, workers.live[&a].pty);
        workers.live.get_mut(&a).unwrap().talk = Talk::new(ROOT, Ended::fake(true));
        let proven = |w: &Workers| w.live[&a].talk.proven().map(str::to_owned);
        workers.session_seen(pane + 100, pty, "codex", "x");
        workers.session_seen(pane, pty + 100, "codex", "x");
        workers.session_seen(pane, pty, "claude", "x");
        assert_eq!(proven(&workers), None);
        workers.session_seen(pane, pty, "codex", "s");
        workers.session_seen(pane, pty, "codex", "s");
        assert_eq!(proven(&workers).as_deref(), Some("s"));
        // A changed session stays unproven, also when the old one returns.
        workers.session_seen(pane, pty, "codex", "other");
        workers.session_seen(pane, pty, "codex", "s");
        assert_eq!(proven(&workers), None);

        let (mut workers, _, scope, [a, _]) = rig();
        let permissions = Permissions::none().allow(Permission::Takeover);
        workers.live.get_mut(&a).unwrap().revision = 1;
        workers.take_over(&HostView { permissions, ..host_view(&scope) }, &a, 1).unwrap();
        assert_eq!(workers.live[&a].talk.proven(), None);
    }

    #[test]
    fn only_a_proven_idle_worker_of_the_same_place_is_continued() {
        let (mut workers, mut model, scope, [a, b]) = rig();
        let space = scope.space_id.clone();
        let one = |w: &Workers, at: &Place, m: &Member| w.resumes(at, std::slice::from_ref(m)).remove(0);
        let at = place(&model, &space);
        assert_eq!(one(&workers, &at, &next(&a)).as_deref(), Some("s-0"));
        for at in [
            Place { space: "other", ..place(&model, &space) },
            Place { root: "/moved", ..place(&model, &space) },
            Place { epoch: 7, ..place(&model, &space) },
            Place { coordinator: Some(3), ..place(&model, &space) },
            Place { coordinator: None, ..place(&model, &space) },
        ] {
            assert_eq!(one(&workers, &at, &next(&a)), None);
        }
        for member in [
            Member { provider: "claude".into(), ..next(&a) },
            Member { origin: None, ..next(&a) },
            next("unknown"),
        ] {
            assert_eq!(one(&workers, &at, &member), None);
        }
        // Two follow-ups to one worker in a group: only the first continues.
        let group = workers.resumes(&at, &[next(&a), next(&a), next(&b)]);
        assert_eq!(group, [Some("s-0".into()), None, Some("s-1".into())]);

        workers.live.get_mut(&b).unwrap().report = None;
        assert_eq!(one(&workers, &at, &next(&b)), None, "it still works on its task");
        // Its process has exited: nothing to interrupt any more.
        workers.retire(&b);
        assert_eq!(one(&workers, &at, &next(&b)).as_deref(), Some("s-1"));

        // A person opened the same session in another pane.
        let tabs = &mut model.spaces_mut()[0].tabs;
        let last = tabs.len() - 2;
        for (tab, pty) in tabs[last..].iter_mut().zip([10, 11]) {
            let TabKind::Terminal(terminal) = &mut tab.kind else { panic!("not a terminal") };
            let PaneNode::Leaf { pty_id, .. } = &mut terminal.tree else { panic!("split") };
            *pty_id = Some(pty);
        }
        let held = Some(AgentSessionRef { agent: "codex".into(), session_id: "s-0".into() });
        assert!(super::super::super::set_leaf_session_in(&mut model, 11, held.clone()));
        assert_eq!(one(&workers, &place(&model, &space), &next(&a)), None);
        super::super::super::set_leaf_session_in(&mut model, 11, None);
        super::super::super::set_leaf_session_in(&mut model, 10, held);
        assert!(one(&workers, &place(&model, &space), &next(&a)).is_some());
    }

    /// Settings whose codex is a file named `codex`, as resuming requires.
    fn codex(dir: &Path, args: &str) -> Settings {
        let program = dir.join(if cfg!(windows) { "codex.exe" } else { "codex" });
        std::fs::copy(std::env::current_exe().unwrap(), &program).unwrap();
        let mut settings = Settings::default();
        let patch = json!({"cliAgents":{"stored":{"overrides":{
            "codex":{"command":format!("'{}' {args}", program.display())}}}}});
        settings.apply_patch(patch.as_object().unwrap().clone()).unwrap();
        settings
    }

    #[test]
    fn the_review_covers_whether_the_conversation_continues() {
        let dir = tempfile::tempdir().unwrap();
        let scope = ReviewScope {
            root: ROOT,
            session: "s",
            epoch: 5,
            coordinator: Some(2),
            cli: None,
        };
        let look = |settings: &Settings, session: Option<&str>| {
            let resumes = [session.map(str::to_owned)];
            review(&scope, &Default::default(), settings, &[next("run")], &resumes).unwrap()
        };
        let safe = codex(dir.path(), "--search");
        let old = look(&safe, Some("s-0"));
        assert_eq!(old.continues, [true]);
        assert_eq!(old.launches[0].argv[1..], ["resume", "--search", "s-0", "more"]);
        assert!(!old.launches[0].command.contains("s-0"), "the shown command has no id");
        let ticket = Ticket { digest: old.digest, ..ticket() };
        assert_eq!(ticket.check_review("key", &look(&safe, Some("s-0")).digest), Ok(()));
        for changed in [None, Some("s-1")] {
            let digest = look(&safe, changed).digest;
            assert_eq!(ticket.check_review("key", &digest), Err("stale_context".into()));
        }
        // An unlisted argument or a program with another name starts anew.
        for other in [codex(dir.path(), "exec"), settings("--search")] {
            let new = look(&other, Some("s-0"));
            assert_eq!(new.continues, [false]);
            assert!(!new.launches[0].argv.iter().any(|a| a == "s-0"));
        }
    }

    #[test]
    fn a_claim_stops_the_exact_process_once() {
        let (mut workers, model, scope, [a, _]) = rig();
        let at = place(&model, &scope.space_id);
        let view = host_view(&scope);
        let member = next(&a);
        let stopped = std::cell::RefCell::new(Vec::new());
        let stop = |pty| {
            stopped.borrow_mut().push(pty);
            Ok(())
        };
        // Not what was reviewed: nothing is stopped.
        for session in [None, Some("s-1")] {
            assert!(workers.claim(&view, &at, &member, session, stop).is_err());
        }
        assert!(stopped.borrow().is_empty() && workers.live.contains_key(&a));
        let (pty, ended) = workers.claim(&view, &at, &member, Some("s-0"), stop).unwrap();
        assert_eq!((pty, stopped.borrow().as_slice()), (10, &[10][..]));
        assert!(ended.wait(Duration::ZERO) && !workers.live.contains_key(&a));
        let finished = workers.tasks.finished(&scope.space_id);
        assert_eq!(
            (finished[0].task_id.as_str(), finished[0].state.as_str()),
            (a.as_str(), "done"),
            "the old task ends as done when a follow-up replaces it"
        );
        assert_eq!(workers.run_for_pty(&scope.space_id, 10), Some(a.clone()));

        // A second follow-up that was reviewed at the same time is refused.
        assert_eq!(workers.resumes(&at, std::slice::from_ref(&member)), [None]);
        assert!(workers.claim(&view, &at, &member, Some("s-0"), stop).is_err());
        assert_eq!(stopped.borrow().len(), 1);
    }

    #[test]
    fn a_process_that_does_not_end_uses_the_conversation_up() {
        let (mut workers, model, scope, [a, b]) = rig();
        let at = place(&model, &scope.space_id);
        workers.live.get_mut(&a).unwrap().talk = talk("s-0", false);
        let member = next(&a);
        let (_, ended) =
            workers.claim(&host_view(&scope), &at, &member, Some("s-0"), |_| Ok(())).unwrap();
        assert!(!ended.wait(Duration::from_millis(30)), "so nothing is started");
        assert_eq!(workers.resumes(&at, &[member]), [None]);
        // A stop that is refused leaves the worker as it was.
        let refused = workers.claim(&host_view(&scope), &at, &next(&b), Some("s-1"), |_| {
            Err("worker exited".into())
        });
        assert!(refused.is_err() && workers.live.contains_key(&b));
    }

    #[test]
    fn a_repeated_approval_is_checked_with_the_reviewed_sessions() {
        let (mut workers, model, scope, [a, _]) = rig();
        let at = place(&model, &scope.space_id);
        let members = [next(&a)];
        let resumes = workers.resumes(&at, &members);
        workers.tickets.insert("approval".into(), Ticket { resumes: resumes.clone(), ..ticket() });
        workers.claim(&host_view(&scope), &at, &members[0], Some("s-0"), |_| Ok(())).unwrap();
        assert_eq!(workers.approval_resumes("approval", &at, &members), [None], "not begun");
        for state in [TicketState::InFlight, TicketState::Committed] {
            workers.tickets.get_mut("approval").unwrap().state = state;
            assert_eq!(workers.approval_resumes("approval", &at, &members), resumes);
        }
    }

    #[test]
    fn records_of_exited_workers_are_bounded_and_end_with_their_binding() {
        let (mut workers, _, scope, [a, b]) = rig();
        let space = scope.space_id.as_str();
        workers.retire(&a);
        assert_eq!(workers.past(&a).unwrap().name, "alpha");
        // Under a person's control or without a coordinator: no record.
        workers.live.get_mut(&b).unwrap().manual = true;
        workers.retire(&b);
        workers.live.insert("own".into(), live(space));
        workers.retire("own");
        assert_eq!(workers.exited.len(), 1);

        workers.forget_exited("other", 9);
        workers.forget_exited(space, 5);
        assert!(workers.past(&a).is_some());
        let mut again = |change: &dyn Fn(&mut Workers), epoch| {
            let kept = workers.exited.clone();
            change(&mut workers);
            workers.forget_exited(space, epoch);
            assert!(workers.exited.is_empty());
            workers.exited = kept;
            workers.live.clear();
            workers.coordinators.insert(space.into(), coordinator(5, true, 2));
        };
        again(&|_| (), 7);
        again(&|w| drop(w.coordinators.remove(space)), 5);
        again(&|w| drop(w.coordinators.insert(space.into(), coordinator(5, true, 9))), 5);
        again(&|w| drop(w.live.insert("n".into(), Live { name: "alpha".into(), ..live(space) })), 5);

        for i in 0..MAX_EXITED + 2 {
            let run = Live { name: format!("w{i}"), coordinator: Some(2), ..live(space) };
            workers.live.insert(format!("r{i}"), run);
            workers.retire(&format!("r{i}"));
        }
        assert_eq!(workers.exited.len(), MAX_EXITED);
        assert!(workers.past("r1").is_none() && workers.past("r2").is_some());
    }
}
