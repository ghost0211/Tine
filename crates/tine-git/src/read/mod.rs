use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Instant;

use gix::bstr::ByteSlice;
use gix::hash::ObjectId;
use gix::revision::walk::{CommitTimeOrder, Sorting};
use gix::state::InProgress;
use tokio::sync::{mpsc, oneshot};

use crate::error::{GitError, Result};
use crate::graph::layout::LaneAllocator;
use crate::types::{
    CommitSummary, GraphPage, GraphQuery, GraphRow, GraphScope, GraphSortOrder, RefInfo, RefKind,
    RepoInfo, RepoState,
};

#[derive(Clone)]
pub struct GixRepoHandle {
    inner: gix::ThreadSafeRepository,
}

impl std::fmt::Debug for GixRepoHandle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GixRepoHandle")
            .field("git_dir", &self.inner.git_dir())
            .finish()
    }
}

#[derive(Debug, Clone)]
pub struct CommitMetadata {
    pub oid: String,
    pub short_oid: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub committer_name: String,
    pub committer_email: String,
    pub commit_time: i64,
    pub subject: String,
    pub body: String,
}

impl GixRepoHandle {
    pub fn discover(path: &Path) -> Result<Self> {
        let repo = gix::ThreadSafeRepository::discover(path).map_err(|_| GitError::NotARepo {
            path: path.to_string_lossy().into_owned(),
        })?;
        Ok(Self { inner: repo })
    }

    pub fn open_local(&self) -> gix::Repository {
        let mut repo = self.inner.to_thread_local();
        repo.object_cache_size_if_unset(4 * 1024 * 1024);
        repo
    }

    pub fn git_dir(&self) -> &Path {
        self.inner.git_dir()
    }

    pub fn workdir(&self) -> Option<&Path> {
        self.inner.work_tree.as_deref()
    }

    pub fn repo_info(&self) -> Result<RepoInfo> {
        let repo = self.open_local();
        let git_dir = stable_repo_path(repo.git_dir());
        let common_dir = stable_repo_path(&crate::worktree::canonical_common_dir(&git_dir));
        let workdir = repo.workdir().map(stable_repo_path);
        let root_path = workdir.clone().unwrap_or_else(|| git_dir.clone());
        let name = root_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| root_path.to_string_lossy().into_owned());

        let is_bare = repo.is_bare();
        let state = map_repo_state(repo.state());

        let mut head_branch = None;
        let mut head_oid = None;
        let mut is_detached = false;

        if let Ok(mut head) = repo.head() {
            is_detached = head.is_detached();
            if let Some(name) = head.referent_name() {
                head_branch = Some(name.shorten().to_str_lossy().into_owned());
            }
            if let Ok(commit) = head.peel_to_commit() {
                head_oid = Some(commit.id.to_hex().to_string());
            }
        }

        Ok(RepoInfo {
            root_path: root_path.to_string_lossy().into_owned(),
            git_dir: git_dir.to_string_lossy().into_owned(),
            common_dir: Some(common_dir.to_string_lossy().into_owned()),
            workdir: workdir.map(|p| p.to_string_lossy().into_owned()),
            name,
            is_bare,
            head_branch,
            head_oid,
            is_detached,
            state,
        })
    }

    pub fn list_refs(&self) -> Result<Vec<RefInfo>> {
        let repo = self.open_local();
        collect_refs(&repo)
    }

    pub fn has_head_commit(&self) -> bool {
        let repo = self.open_local();
        repo.head()
            .ok()
            .and_then(|mut h| h.peel_to_commit().ok())
            .is_some()
    }

    pub fn last_commit_message(&self) -> Result<Option<String>> {
        let repo = self.open_local();
        let Ok(mut head) = repo.head() else {
            return Ok(None);
        };
        let Ok(commit) = head.peel_to_commit() else {
            return Ok(None);
        };
        let decoded = commit
            .decode()
            .map_err(|e| GitError::Internal(format!("failed to decode HEAD commit: {e}")))?;
        Ok(Some(
            decoded
                .message
                .to_str_lossy()
                .trim_end_matches(['\r', '\n'])
                .to_string(),
        ))
    }

    pub fn read_commit_metadata(&self, oid_hex: &str) -> Result<CommitMetadata> {
        let oid = ObjectId::from_hex(oid_hex.as_bytes()).map_err(|_| GitError::InvalidInput {
            message: format!("invalid commit oid: {oid_hex}"),
        })?;
        let repo = self.open_local();
        let commit = repo.find_commit(oid).map_err(|e| GitError::InvalidInput {
            message: format!("commit not found ({oid_hex}): {e}"),
        })?;
        let decoded = commit
            .decode()
            .map_err(|e| GitError::Internal(format!("failed to decode commit {oid_hex}: {e}")))?;

        let author = decoded
            .author()
            .map_err(|e| GitError::Internal(format!("invalid author signature: {e}")))?;
        let committer = decoded
            .committer()
            .map_err(|e| GitError::Internal(format!("invalid committer signature: {e}")))?;

        let full_msg = decoded.message.to_str_lossy();
        let (subject, body) = match full_msg.split_once('\n') {
            Some((first, rest)) => (
                first.trim_end_matches('\r').to_string(),
                rest.trim().to_string(),
            ),
            None => (full_msg.trim_end_matches('\r').to_string(), String::new()),
        };

        let oid_str = commit.id.to_hex().to_string();
        let short_oid = oid_str[..oid_str.len().min(7)].to_string();
        let parents = decoded.parents().map(|p| p.to_hex().to_string()).collect();

        Ok(CommitMetadata {
            oid: oid_str,
            short_oid,
            parents,
            author_name: author.name.to_str_lossy().into_owned(),
            author_email: author.email.to_str_lossy().into_owned(),
            author_time: author.time().ok().map_or(0, |t| t.seconds),
            committer_name: committer.name.to_str_lossy().into_owned(),
            committer_email: committer.email.to_str_lossy().into_owned(),
            commit_time: committer.time().ok().map_or(0, |t| t.seconds),
            subject,
            body,
        })
    }

    /// The raw commit object retains parents beyond a shallow clone's boundary.
    /// Use the same local ancestry as Git's log, blame and diff-tree.
    pub(crate) fn read_diff_metadata(&self, oid: &str) -> Result<CommitMetadata> {
        let mut meta = self.read_commit_metadata(oid)?;
        let boundaries = self
            .open_local()
            .shallow_commits()
            .map_err(|e| GitError::Internal(format!("failed to read shallow boundaries: {e}")))?;
        if let Some(boundaries) = boundaries {
            let id =
                ObjectId::from_hex(meta.oid.as_bytes()).map_err(|_| GitError::InvalidInput {
                    message: "Invalid commit id.".into(),
                })?;
            if boundaries.binary_search(&id).is_ok() {
                meta.parents.clear();
            }
        }
        Ok(meta)
    }

    pub fn start_graph_session(&self, session_id: String, query: GraphQuery) -> GraphWalkSession {
        GraphWalkSession::spawn(self.inner.clone(), session_id, query)
    }
}

fn stable_repo_path(path: &Path) -> PathBuf {
    let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    #[cfg(windows)]
    {
        let text = resolved.to_string_lossy();
        if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    resolved
}

fn map_repo_state(state: Option<InProgress>) -> RepoState {
    match state {
        None => RepoState::Clean,
        Some(InProgress::Merge) => RepoState::Merging,
        Some(InProgress::Rebase) | Some(InProgress::ApplyMailboxRebase) => RepoState::Rebasing,
        Some(InProgress::RebaseInteractive) => RepoState::RebasingInteractive,
        Some(InProgress::CherryPick) | Some(InProgress::CherryPickSequence) => {
            RepoState::CherryPicking
        }
        Some(InProgress::Revert) | Some(InProgress::RevertSequence) => RepoState::Reverting,
        Some(InProgress::Bisect) => RepoState::Bisecting,
        Some(InProgress::ApplyMailbox) => RepoState::ApplyMailbox,
    }
}

fn collect_refs(repo: &gix::Repository) -> Result<Vec<RefInfo>> {
    let mut head_full_name: Option<String> = None;
    let mut detached_head_oid: Option<ObjectId> = None;

    if let Ok(mut head) = repo.head() {
        if head.is_detached() {
            if let Ok(commit) = head.peel_to_commit() {
                detached_head_oid = Some(commit.id);
            }
        } else if let Some(name) = head.referent_name() {
            head_full_name = Some(name.as_bstr().to_str_lossy().into_owned());
        }
    }

    let mut refs = Vec::new();
    let platform = repo
        .references()
        .map_err(|e| GitError::Internal(format!("failed to access references: {e}")))?;
    let iter = platform
        .all()
        .map_err(|e| GitError::Internal(format!("failed to iterate references: {e}")))?;

    for item in iter {
        let mut reference = match item {
            Ok(r) => r,
            Err(_) => continue,
        };
        let full_name = reference.name().as_bstr().to_str_lossy().into_owned();
        // Skip symbolic remote HEAD pointers like refs/remotes/origin/HEAD
        if full_name.ends_with("/HEAD") {
            continue;
        }

        let target_oid = match reference.peel_to_commit() {
            Ok(commit) => commit.id,
            Err(_) => continue,
        };

        let (kind, short_name) = if let Some(rest) = full_name.strip_prefix("refs/heads/") {
            (RefKind::LocalBranch, rest.to_string())
        } else if let Some(rest) = full_name.strip_prefix("refs/remotes/") {
            (RefKind::RemoteBranch, rest.to_string())
        } else if let Some(rest) = full_name.strip_prefix("refs/tags/") {
            (RefKind::Tag, rest.to_string())
        } else if full_name == "refs/stash" {
            (RefKind::Stash, "stash".to_string())
        } else {
            (RefKind::Other, full_name.clone())
        };

        let is_head = head_full_name.as_deref() == Some(full_name.as_str());
        refs.push(RefInfo {
            name: short_name,
            full_name,
            target_oid: target_oid.to_hex().to_string(),
            kind,
            is_head,
        });
    }

    if let Some(oid) = detached_head_oid {
        refs.push(RefInfo {
            name: "HEAD".to_string(),
            full_name: "HEAD".to_string(),
            target_oid: oid.to_hex().to_string(),
            kind: RefKind::Head,
            is_head: true,
        });
    }

    refs.sort_by(|a, b| {
        b.is_head
            .cmp(&a.is_head)
            .then_with(|| a.kind.cmp(&b.kind))
            .then_with(|| a.name.cmp(&b.name))
    });

    Ok(refs)
}

struct NextPageRequest {
    page_size: usize,
    reply: oneshot::Sender<Result<PageChunk>>,
}

struct PageChunk {
    rows: Vec<GraphRow>,
    next_offset: usize,
    has_more: bool,
    max_columns: usize,
    elapsed_ms: u64,
}

/// Live paginated commit-graph session backed by a dedicated walker thread.
///
/// Dropping `GraphWalkSession` closes the channel and cleanly terminates the walker thread.
#[derive(Debug)]
pub struct GraphWalkSession {
    session_id: String,
    tx: mpsc::Sender<NextPageRequest>,
}

impl GraphWalkSession {
    fn spawn(ts_repo: gix::ThreadSafeRepository, session_id: String, query: GraphQuery) -> Self {
        let (tx, mut rx) = mpsc::channel::<NextPageRequest>(4);

        let thread_name = format!("tine-walk-{}", &session_id[..session_id.len().min(8)]);
        let _ = std::thread::Builder::new()
            .name(thread_name)
            .spawn(move || {
                run_walk_actor(ts_repo, query, &mut rx);
            });

        Self { session_id, tx }
    }

    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    pub async fn next_page(&self, page_size: usize) -> Result<GraphPage> {
        let page_size = page_size.clamp(1, 2000);
        let (reply_tx, reply_rx) = oneshot::channel();
        self.tx
            .send(NextPageRequest {
                page_size,
                reply: reply_tx,
            })
            .await
            .map_err(|_| GitError::Internal("graph walk session has terminated".to_string()))?;

        let chunk = reply_rx
            .await
            .map_err(|_| GitError::Internal("graph walk worker dropped reply".to_string()))??;

        Ok(GraphPage {
            session_id: self.session_id.clone(),
            rows: chunk.rows,
            next_offset: chunk.next_offset,
            has_more: chunk.has_more,
            max_columns: chunk.max_columns,
            elapsed_ms: chunk.elapsed_ms,
        })
    }
}

fn run_walk_actor(
    ts_repo: gix::ThreadSafeRepository,
    query: GraphQuery,
    rx: &mut mpsc::Receiver<NextPageRequest>,
) {
    let mut repo = ts_repo.to_thread_local();
    repo.object_cache_size_if_unset(8 * 1024 * 1024);

    let init_result = init_walk_state(&repo, &query);
    let (mut walk_opt, ref_map) = match init_result {
        Ok(state) => state,
        Err(err) => {
            if let Some(req) = rx.blocking_recv() {
                let _ = req.reply.send(Err(err));
            }
            return;
        }
    };

    let search_needle = query
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);

    let mut allocator = LaneAllocator::new();
    let mut lookahead: Option<CommitSummary> = None;

    while let Some(req) = rx.blocking_recv() {
        let started = Instant::now();
        let mut rows = Vec::with_capacity(req.page_size);

        while rows.len() < req.page_size {
            let next_commit = if let Some(cached) = lookahead.take() {
                Some(cached)
            } else {
                pull_next_matching_commit(&repo, &mut walk_opt, &ref_map, search_needle.as_deref())
            };

            match next_commit {
                Some(commit) => rows.push(allocator.push_commit(commit)),
                None => break,
            }
        }

        // Peek one ahead so `has_more` is exact
        if lookahead.is_none() {
            lookahead =
                pull_next_matching_commit(&repo, &mut walk_opt, &ref_map, search_needle.as_deref());
        }

        let chunk = PageChunk {
            rows,
            next_offset: allocator.next_index(),
            has_more: lookahead.is_some(),
            max_columns: allocator.max_columns(),
            elapsed_ms: started.elapsed().as_millis() as u64,
        };
        let _ = req.reply.send(Ok(chunk));
    }
}

type RefMap = HashMap<ObjectId, Vec<RefInfo>>;

fn init_walk_state<'repo>(
    repo: &'repo gix::Repository,
    query: &GraphQuery,
) -> Result<(Option<gix::revision::Walk<'repo>>, RefMap)> {
    let refs = collect_refs(repo)?;
    let mut ref_map: RefMap = HashMap::new();
    let mut tip_set: HashSet<ObjectId> = HashSet::new();
    let mut tips: Vec<ObjectId> = Vec::new();

    for r in &refs {
        if let Ok(oid) = ObjectId::from_hex(r.target_oid.as_bytes()) {
            ref_map.entry(oid).or_default().push(r.clone());
            if query.scope == GraphScope::AllRefs
                && !matches!(r.kind, RefKind::Stash | RefKind::Other)
                && tip_set.insert(oid)
            {
                tips.push(oid);
            }
        }
    }

    // Always include HEAD if present
    if let Ok(mut head) = repo.head()
        && let Ok(commit) = head.peel_to_commit()
    {
        match query.scope {
            GraphScope::CurrentBranch => {
                tips.clear();
                tips.push(commit.id);
            }
            GraphScope::AllRefs => {
                if tip_set.insert(commit.id) {
                    tips.push(commit.id);
                }
            }
        }
    }

    if tips.is_empty() {
        return Ok((None, ref_map));
    }

    let sorting = match query.sort {
        GraphSortOrder::CommitTime => Sorting::ByCommitTime(CommitTimeOrder::NewestFirst),
        GraphSortOrder::Topo => Sorting::TopoOrder,
    };

    let walk = repo
        .rev_walk(tips)
        .sorting(sorting)
        .all()
        .map_err(|e| GitError::Internal(format!("failed to start rev walk: {e}")))?;

    Ok((Some(walk), ref_map))
}

fn pull_next_matching_commit(
    repo: &gix::Repository,
    walk_opt: &mut Option<gix::revision::Walk<'_>>,
    ref_map: &RefMap,
    search_needle: Option<&str>,
) -> Option<CommitSummary> {
    let walk = walk_opt.as_mut()?;

    for entry in walk.by_ref() {
        let info = match entry {
            Ok(i) => i,
            Err(_) => continue,
        };
        let oid = info.id;
        let oid_hex = oid.to_hex().to_string();
        let short_oid = oid_hex[..oid_hex.len().min(7)].to_string();

        let (author_name, author_email, commit_time, subject) =
            match decode_commit_meta(repo, oid, info.commit_time) {
                Some(meta) => meta,
                None => continue,
            };

        if let Some(needle) = search_needle {
            let matches = subject.to_ascii_lowercase().contains(needle)
                || author_name.to_ascii_lowercase().contains(needle)
                || author_email.to_ascii_lowercase().contains(needle)
                || oid_hex.starts_with(needle);
            if !matches {
                continue;
            }
        }

        let parents = info
            .parent_ids
            .iter()
            .map(|p| p.to_hex().to_string())
            .collect();
        let refs = ref_map.get(&oid).cloned().unwrap_or_default();

        return Some(CommitSummary {
            oid: oid_hex,
            short_oid,
            parents,
            author_name,
            author_email,
            commit_time,
            subject,
            refs,
        });
    }

    *walk_opt = None;
    None
}

fn decode_commit_meta(
    repo: &gix::Repository,
    oid: ObjectId,
    walk_commit_time: Option<i64>,
) -> Option<(String, String, i64, String)> {
    let commit = repo.find_commit(oid).ok()?;
    let decoded = commit.decode().ok()?;
    let author = decoded.author().ok()?;
    let author_name = author.name.to_str_lossy().into_owned();
    let author_email = author.email.to_str_lossy().into_owned();
    let commit_time = walk_commit_time
        .or_else(|| {
            decoded
                .committer()
                .ok()
                .and_then(|c| c.time().ok())
                .map(|t| t.seconds)
        })
        .or_else(|| author.time().ok().map(|t| t.seconds))
        .unwrap_or(0);
    let subject = decoded.message_summary().to_str_lossy().into_owned();
    Some((author_name, author_email, commit_time, subject))
}
