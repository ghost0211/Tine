/// Parsed representation of one record from `git worktree list --porcelain [-z]`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RawWorktreeRecord {
    pub path: String,
    pub head_oid: Option<String>,
    pub branch_ref: Option<String>,
    pub is_bare: bool,
    pub is_detached: bool,
    pub is_locked: bool,
    pub lock_reason: Option<String>,
    pub is_prunable: bool,
    pub prune_reason: Option<String>,
    pub is_corrupt: bool,
    pub has_invalid_utf8: bool,
    pub unknown_fields: Vec<String>,
}

/// Decodes a Git C-quoted string if wrapped in double quotes.
/// Returns `(decoded_string, had_invalid_utf8)`.
pub fn unquote_git_path(raw: &str) -> (String, bool) {
    if !(raw.len() >= 2 && raw.starts_with('"') && raw.ends_with('"')) {
        return (raw.to_string(), false);
    }
    let inner = &raw[1..raw.len() - 1];
    let bytes = inner.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            match bytes[i + 1] {
                b'n' => {
                    out.push(b'\n');
                    i += 2;
                }
                b'r' => {
                    out.push(b'\r');
                    i += 2;
                }
                b't' => {
                    out.push(b'\t');
                    i += 2;
                }
                b'b' => {
                    out.push(0x08);
                    i += 2;
                }
                b'f' => {
                    out.push(0x0c);
                    i += 2;
                }
                b'a' => {
                    out.push(0x07);
                    i += 2;
                }
                b'v' => {
                    out.push(0x0b);
                    i += 2;
                }
                b'\\' => {
                    out.push(b'\\');
                    i += 2;
                }
                b'"' => {
                    out.push(b'"');
                    i += 2;
                }
                d1 @ b'0'..=b'3'
                    if i + 3 < bytes.len()
                        && (b'0'..=b'7').contains(&bytes[i + 2])
                        && (b'0'..=b'7').contains(&bytes[i + 3]) =>
                {
                    let val = (d1 - b'0') * 64 + (bytes[i + 2] - b'0') * 8 + (bytes[i + 3] - b'0');
                    out.push(val);
                    i += 4;
                }
                other => {
                    out.push(other);
                    i += 2;
                }
            }
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    match String::from_utf8(out) {
        Ok(s) => (s, false),
        Err(err) => (String::from_utf8_lossy(err.as_bytes()).into_owned(), true),
    }
}

fn is_valid_oid_hex(raw: &str) -> bool {
    matches!(raw.len(), 40 | 64) && raw.bytes().all(|b| b.is_ascii_hexdigit())
}

fn decode_utf8_field(raw: &[u8], nul_terminated: bool) -> (String, bool) {
    match std::str::from_utf8(raw) {
        Ok(s) => {
            if nul_terminated {
                (s.to_string(), false)
            } else {
                unquote_git_path(s)
            }
        }
        Err(_) => (String::from_utf8_lossy(raw).into_owned(), true),
    }
}

fn parse_record_fields(fields: &[&[u8]], nul_terminated: bool) -> Option<RawWorktreeRecord> {
    if fields.is_empty() {
        return None;
    }
    let mut record = RawWorktreeRecord::default();
    let mut saw_worktree = false;

    for raw in fields {
        if raw.is_empty() {
            continue;
        }
        if let Some(rest) = raw.strip_prefix(b"worktree ") {
            let (path, bad_utf8) = decode_utf8_field(rest, nul_terminated);
            record.path = path;
            record.has_invalid_utf8 |= bad_utf8;
            if record.path.is_empty() {
                record.is_corrupt = true;
            }
            saw_worktree = true;
        } else if let Some(rest) = raw.strip_prefix(b"HEAD ") {
            let (oid, bad_utf8) = decode_utf8_field(rest, true);
            record.has_invalid_utf8 |= bad_utf8;
            let trimmed = oid.trim();
            if is_valid_oid_hex(trimmed) {
                record.head_oid = Some(trimmed.to_ascii_lowercase());
            } else {
                record.is_corrupt = true;
            }
        } else if let Some(rest) = raw.strip_prefix(b"branch ") {
            let (branch_ref, bad_utf8) = decode_utf8_field(rest, nul_terminated);
            record.has_invalid_utf8 |= bad_utf8;
            if branch_ref.is_empty() {
                record.is_corrupt = true;
            } else {
                record.branch_ref = Some(branch_ref);
            }
        } else if *raw == b"bare" {
            record.is_bare = true;
        } else if *raw == b"detached" {
            record.is_detached = true;
        } else if *raw == b"locked" {
            record.is_locked = true;
        } else if let Some(rest) = raw.strip_prefix(b"locked ") {
            record.is_locked = true;
            let (reason, bad_utf8) = decode_utf8_field(rest, nul_terminated);
            record.has_invalid_utf8 |= bad_utf8;
            if !reason.is_empty() {
                record.lock_reason = Some(reason);
            }
        } else if *raw == b"prunable" {
            record.is_prunable = true;
        } else if let Some(rest) = raw.strip_prefix(b"prunable ") {
            record.is_prunable = true;
            let (reason, bad_utf8) = decode_utf8_field(rest, nul_terminated);
            record.has_invalid_utf8 |= bad_utf8;
            if !reason.is_empty() {
                record.prune_reason = Some(reason);
            }
        } else {
            // Preserve unknown porcelain keys for forward compatibility (Git newer than 2.43).
            let (text, bad_utf8) = decode_utf8_field(raw, true);
            record.has_invalid_utf8 |= bad_utf8;
            let key = text
                .split_once(' ')
                .map(|(k, _)| k)
                .unwrap_or(text.as_str());
            if !key.is_empty() && record.unknown_fields.len() < 16 {
                record.unknown_fields.push(key.to_string());
            }
        }
    }

    if !saw_worktree {
        // Malformed stanza without `worktree <path>`: surface as corrupt record instead of silently crashing.
        record.is_corrupt = true;
    }
    Some(record)
}

/// Parses `git worktree list --porcelain -z` output (Git >= 2.36).
///
/// Format: fields are terminated by NUL (`\0`), and each worktree record is
/// terminated by an empty NUL-separated field (`\0\0`).
pub fn parse_worktree_list_porcelain_z(bytes: &[u8]) -> Vec<RawWorktreeRecord> {
    if bytes.is_empty() {
        return Vec::new();
    }
    let mut records = Vec::new();
    let mut current: Vec<&[u8]> = Vec::new();

    for token in bytes.split(|&b| b == 0) {
        if token.is_empty() {
            if let Some(record) = parse_record_fields(&current, true) {
                records.push(record);
            }
            current.clear();
        } else {
            current.push(token);
        }
    }
    if let Some(record) = parse_record_fields(&current, true) {
        records.push(record);
    }
    records
}

/// Parses legacy `git worktree list --porcelain` output (Git 2.30–2.35 fallback).
///
/// Strips trailing `\r` to remain CRLF-safe on Windows and unquotes C-escaped fields.
pub fn parse_worktree_list_porcelain(bytes: &[u8]) -> Vec<RawWorktreeRecord> {
    if bytes.is_empty() {
        return Vec::new();
    }
    let mut records = Vec::new();
    let mut current: Vec<&[u8]> = Vec::new();

    for raw_line in bytes.split(|&b| b == b'\n') {
        let line = raw_line.strip_suffix(b"\r").unwrap_or(raw_line);
        if line.is_empty() {
            if let Some(record) = parse_record_fields(&current, false) {
                records.push(record);
            }
            current.clear();
        } else {
            current.push(line);
        }
    }
    if let Some(record) = parse_record_fields(&current, false) {
        records.push(record);
    }
    records
}

/// Extracts short branch name from `refs/heads/<name>`.
pub fn short_branch_name(branch_ref: &str) -> Option<String> {
    branch_ref
        .strip_prefix("refs/heads/")
        .map(str::to_string)
        .filter(|s| !s.is_empty())
}

/// Returns true if an OID string represents Git's all-zero unborn HEAD hash.
pub fn is_zero_oid(oid: &str) -> bool {
    !oid.is_empty() && oid.bytes().all(|b| b == b'0')
}

/// Parsed status summary from `git status --porcelain=v2 -z -uall --ignored=matching --branch`.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct DetailedStatusCounts {
    pub head_oid: Option<String>,
    pub head_branch: Option<String>,
    pub is_detached: bool,
    pub is_unborn: bool,
    pub staged_count: usize,
    pub unstaged_count: usize,
    pub untracked_count: usize,
    pub ignored_count: usize,
    pub conflict_count: usize,
    pub has_invalid_utf8: bool,
}

/// Parses porcelain v2 `-z` status including ignored entries (`! <path>`).
pub fn parse_status_v2_counts_with_ignored(input: &[u8]) -> DetailedStatusCounts {
    let mut counts = DetailedStatusCounts::default();
    let mut seen_branch_oid = false;
    let mut saw_detached = false;
    let mut iter = input.split(|&b| b == 0);

    while let Some(raw) = iter.next() {
        if raw.is_empty() {
            continue;
        }
        let Ok(record) = std::str::from_utf8(raw) else {
            counts.has_invalid_utf8 = true;
            // Still classify record type conservatively by leading byte so counts stay safe.
            match raw[0] {
                b'?' => counts.untracked_count += 1,
                b'!' => counts.ignored_count += 1,
                b'u' => counts.conflict_count += 1,
                b'1' => {
                    if let Some(xy) = raw.split(|&b| b == b' ').nth(1)
                        && xy.len() == 2
                    {
                        if xy[0] != b'.' {
                            counts.staged_count += 1;
                        }
                        if xy[1] != b'.' {
                            counts.unstaged_count += 1;
                        }
                    }
                }
                b'2' => {
                    if let Some(xy) = raw.split(|&b| b == b' ').nth(1)
                        && xy.len() == 2
                    {
                        if xy[0] != b'.' {
                            counts.staged_count += 1;
                        }
                        if xy[1] != b'.' {
                            counts.unstaged_count += 1;
                        }
                    }
                    // Consume NUL-terminated orig path for rename/copy.
                    let _ = iter.next();
                }
                _ => {}
            }
            continue;
        };

        if let Some(rest) = record.strip_prefix("# ") {
            if let Some(oid) = rest.strip_prefix("branch.oid ") {
                seen_branch_oid = true;
                if oid == "(initial)" {
                    counts.is_unborn = true;
                } else {
                    counts.head_oid = Some(oid.to_string());
                }
            } else if let Some(head) = rest.strip_prefix("branch.head ") {
                if head == "(detached)" {
                    saw_detached = true;
                } else {
                    counts.head_branch = Some(head.to_string());
                }
            }
        } else if record.starts_with("? ") {
            counts.untracked_count += 1;
        } else if record.starts_with("! ") {
            counts.ignored_count += 1;
        } else if record.starts_with("u ") {
            counts.conflict_count += 1;
        } else if record.starts_with("1 ") {
            let mut parts = record.splitn(9, ' ');
            let _ = parts.next();
            if let Some(xy) = parts.next() {
                let b = xy.as_bytes();
                if b.len() == 2 {
                    if b[0] != b'.' {
                        counts.staged_count += 1;
                    }
                    if b[1] != b'.' {
                        counts.unstaged_count += 1;
                    }
                }
            }
        } else if record.starts_with("2 ") {
            let mut parts = record.splitn(10, ' ');
            let _ = parts.next();
            if let Some(xy) = parts.next() {
                let b = xy.as_bytes();
                if b.len() == 2 {
                    if b[0] != b'.' {
                        counts.staged_count += 1;
                    }
                    if b[1] != b'.' {
                        counts.unstaged_count += 1;
                    }
                }
            }
            // Skip NUL-terminated original path.
            let _ = iter.next();
        }
    }

    if seen_branch_oid && saw_detached && counts.head_oid.is_some() {
        counts.is_detached = true;
    }
    counts
}

/// One parsed line from `git worktree prune --dry-run --verbose` (or non-dry-run `--verbose`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedPruneLine {
    pub admin_dir: Option<String>,
    pub reason: String,
    pub raw_line: String,
}

/// Parses verbose output of `git worktree prune --verbose` under `LC_ALL=C`.
///
/// Typical line: `Removing worktrees/feature: gitdir file points to non-existent location`
pub fn parse_worktree_prune_verbose(output: &str) -> Vec<ParsedPruneLine> {
    let mut lines = Vec::new();
    for raw in output.lines() {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Diagnostics (e.g. warnings about config) are not prune candidates.
        let Some(body) = trimmed.strip_prefix("Removing worktrees/") else {
            continue;
        };
        let Some((name, reason)) = body.split_once(": ") else {
            continue;
        };
        if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\']) {
            continue;
        }
        lines.push(ParsedPruneLine {
            admin_dir: Some(format!("worktrees/{name}")),
            reason: reason.trim().to_string(),
            raw_line: trimmed.to_string(),
        });
    }
    lines
}

/// Checks whether stderr indicates `git worktree list` does not support `-z` (Git < 2.36).
pub fn is_unsupported_porcelain_z_error(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("unknown switch `z'")
        || lower.contains("unknown switch 'z'")
        || lower.contains("unknown option `z'")
        || lower.contains("unknown option `-z'")
        || (lower.contains("usage: git worktree list") && lower.contains("porcelain"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_porcelain_z_with_unicode_spaces_locked_prunable_and_unknown_fields() {
        let mut raw = Vec::new();
        // Main worktree
        raw.extend_from_slice(b"worktree /tmp/repo \xe4\xb8\xad\xe6\x96\x87\0");
        raw.extend_from_slice(b"HEAD 1111111111111111111111111111111111111111\0");
        raw.extend_from_slice(b"branch refs/heads/main\0");
        raw.extend_from_slice(b"\0");
        // Linked locked worktree with reason containing spaces and newline
        raw.extend_from_slice(b"worktree /tmp/wt -dash [1]\0");
        raw.extend_from_slice(b"HEAD 2222222222222222222222222222222222222222\0");
        raw.extend_from_slice(b"detached\0");
        raw.extend_from_slice(b"locked on removable\tdrive\0");
        raw.extend_from_slice(b"future-flag some value\0");
        raw.extend_from_slice(b"\0");
        // Linked prunable worktree with lock without reason
        raw.extend_from_slice(b"worktree /tmp/missing\0");
        raw.extend_from_slice(b"HEAD 0000000000000000000000000000000000000000\0");
        raw.extend_from_slice(b"prunable gitdir file points to non-existent location\0");
        raw.extend_from_slice(b"\0");

        let parsed = parse_worktree_list_porcelain_z(&raw);
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0].path, "/tmp/repo 中文");
        assert_eq!(parsed[0].branch_ref.as_deref(), Some("refs/heads/main"));
        assert!(!parsed[0].is_detached);
        assert!(!parsed[0].is_corrupt);

        assert_eq!(parsed[1].path, "/tmp/wt -dash [1]");
        assert!(parsed[1].is_detached);
        assert!(parsed[1].is_locked);
        assert_eq!(
            parsed[1].lock_reason.as_deref(),
            Some("on removable\tdrive")
        );
        assert_eq!(parsed[1].unknown_fields, vec!["future-flag"]);

        assert_eq!(parsed[2].path, "/tmp/missing");
        assert!(is_zero_oid(parsed[2].head_oid.as_deref().unwrap()));
        assert!(parsed[2].is_prunable);
        assert_eq!(
            parsed[2].prune_reason.as_deref(),
            Some("gitdir file points to non-existent location")
        );
    }

    #[test]
    fn parses_legacy_porcelain_with_crlf_quoted_paths_bare_and_corrupt_records() {
        let legacy = concat!(
            "worktree C:/repos/bare.git\r\n",
            "bare\r\n",
            "\r\n",
            "worktree \"/tmp/\\344\\270\\255\\346\\226\\207 \\\"quoted\\\"\"\r\n",
            "HEAD aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\r\n",
            "branch refs/heads/feat/one\r\n",
            "locked\r\n",
            "prunable\r\n",
            "\r\n",
            "HEAD not-an-oid\r\n",
            "unknown-key value\r\n",
        );
        let parsed = parse_worktree_list_porcelain(legacy.as_bytes());
        assert_eq!(parsed.len(), 3);
        assert!(parsed[0].is_bare);
        assert_eq!(parsed[0].path, "C:/repos/bare.git");

        assert_eq!(parsed[1].path, "/tmp/中文 \"quoted\"");
        assert!(parsed[1].is_locked);
        assert_eq!(parsed[1].lock_reason, None);
        assert!(parsed[1].is_prunable);
        assert_eq!(parsed[1].prune_reason, None);

        assert!(parsed[2].is_corrupt);
        assert_eq!(parsed[2].unknown_fields, vec!["unknown-key"]);
    }

    #[test]
    fn parses_status_v2_counts_including_ignored_and_renames() {
        let mut raw = Vec::new();
        raw.extend_from_slice(b"# branch.oid 1111111111111111111111111111111111111111\0");
        raw.extend_from_slice(b"# branch.head main\0");
        raw.extend_from_slice(b"1 M. N... 100644 100644 100644 aaa bbb tracked.txt\0");
        raw.extend_from_slice(b"1 .M N... 100644 100644 100644 aaa bbb dirty.txt\0");
        raw.extend_from_slice(b"2 R. N... 100644 100644 100644 aaa bbb R100 new.txt\0old.txt\0");
        raw.extend_from_slice(b"u UU N... 100644 100644 100644 100644 a b c conflict.txt\0");
        raw.extend_from_slice(b"? untracked.txt\0");
        raw.extend_from_slice(b"! build/\0");
        raw.extend_from_slice(b"! .env.local\0");

        let counts = parse_status_v2_counts_with_ignored(&raw);
        assert_eq!(
            counts.head_oid.as_deref(),
            Some("1111111111111111111111111111111111111111")
        );
        assert_eq!(counts.head_branch.as_deref(), Some("main"));
        assert!(!counts.is_detached);
        assert!(!counts.is_unborn);
        assert_eq!(counts.staged_count, 2);
        assert_eq!(counts.unstaged_count, 1);
        assert_eq!(counts.untracked_count, 1);
        assert_eq!(counts.ignored_count, 2);
        assert_eq!(counts.conflict_count, 1);
        assert!(!counts.has_invalid_utf8);
    }

    #[test]
    fn parses_prune_verbose_lines() {
        let out = "Removing worktrees/old-wt: gitdir file points to non-existent location\n\
                   Removing worktrees/bad: invalid gitdir file\n";
        let lines = parse_worktree_prune_verbose(out);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].admin_dir.as_deref(), Some("worktrees/old-wt"));
        assert_eq!(
            lines[0].reason,
            "gitdir file points to non-existent location"
        );
        assert_eq!(lines[1].admin_dir.as_deref(), Some("worktrees/bad"));
    }

    #[test]
    fn detects_unsupported_porcelain_z_error() {
        assert!(is_unsupported_porcelain_z_error(
            "error: unknown switch `z'"
        ));
        assert!(is_unsupported_porcelain_z_error(
            "usage: git worktree list [--porcelain]"
        ));
        assert!(!is_unsupported_porcelain_z_error(
            "fatal: not a git repository"
        ));
    }
}
