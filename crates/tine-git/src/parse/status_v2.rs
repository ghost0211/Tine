use crate::types::{
    BranchAheadBehind, ConflictEntry, ConflictKind, FileChangeKind, StatusEntry, StatusSummary,
};

fn parse_change_char(c: u8) -> FileChangeKind {
    match c {
        b'.' => FileChangeKind::Unmodified,
        b'M' => FileChangeKind::Modified,
        b'T' => FileChangeKind::TypeChanged,
        b'A' => FileChangeKind::Added,
        b'D' => FileChangeKind::Deleted,
        b'R' => FileChangeKind::Renamed,
        b'C' => FileChangeKind::Copied,
        b'?' => FileChangeKind::Untracked,
        b'!' => FileChangeKind::Ignored,
        _ => FileChangeKind::Modified,
    }
}

fn parse_conflict_kind(xy: &str) -> ConflictKind {
    match xy {
        "DD" => ConflictKind::BothDeleted,
        "AU" => ConflictKind::AddedByUs,
        "UD" => ConflictKind::DeletedByThem,
        "UA" => ConflictKind::AddedByThem,
        "DU" => ConflictKind::DeletedByUs,
        "AA" => ConflictKind::BothAdded,
        _ => ConflictKind::BothModified,
    }
}

fn non_zero_oid(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.bytes().all(|b| b == b'0') {
        None
    } else {
        Some(raw.to_string())
    }
}

fn parse_mode(raw: &str) -> Option<u32> {
    if raw.is_empty() || raw.bytes().all(|b| b == b'0') {
        None
    } else {
        u32::from_str_radix(raw, 8).ok().filter(|mode| *mode != 0)
    }
}

/// Parses output from `git status --porcelain=v2 -z -uall --branch`.
pub fn parse_status_v2_z(input: &[u8]) -> StatusSummary {
    let mut summary = StatusSummary::default();
    let mut iter = input.split(|&b| b == 0);

    while let Some(raw_record) = iter.next() {
        if raw_record.is_empty() {
            continue;
        }
        let record = String::from_utf8_lossy(raw_record);

        if let Some(rest) = record.strip_prefix("# ") {
            if let Some(oid) = rest.strip_prefix("branch.oid ") {
                if oid != "(initial)" {
                    summary.branch_oid = Some(oid.to_string());
                }
            } else if let Some(head) = rest.strip_prefix("branch.head ") {
                if head != "(detached)" {
                    summary.branch_head = Some(head.to_string());
                }
            } else if let Some(upstream) = rest.strip_prefix("branch.upstream ") {
                summary.upstream = Some(upstream.to_string());
            } else if let Some(ab) = rest.strip_prefix("branch.ab ") {
                let mut parts = ab.split_whitespace();
                if let (Some(ahead_raw), Some(behind_raw)) = (parts.next(), parts.next()) {
                    let ahead = ahead_raw
                        .strip_prefix('+')
                        .and_then(|s| s.parse::<u32>().ok())
                        .unwrap_or(0);
                    let behind = behind_raw
                        .strip_prefix('-')
                        .and_then(|s| s.parse::<u32>().ok())
                        .unwrap_or(0);
                    summary.ahead_behind = Some(BranchAheadBehind { ahead, behind });
                }
            }
            continue;
        }

        if let Some(path) = record.strip_prefix("? ") {
            summary.untracked.push(StatusEntry {
                path: path.to_string(),
                orig_path: None,
                index_status: FileChangeKind::Untracked,
                worktree_status: FileChangeKind::Untracked,
                is_submodule: false,
                submodule_commit_changed: false,
                submodule_modified: false,
                submodule_untracked: false,
                head_oid: None,
                index_oid: None,
                is_lfs: false,
                lfs_object_size: None,
                lfs_worktree_size: None,
                lfs_status: None,
            });
            continue;
        }

        if record.starts_with("! ") {
            continue;
        }

        if record.starts_with("1 ") {
            // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
            let parts: Vec<&str> = record.splitn(9, ' ').collect();
            if parts.len() == 9 {
                let xy = parts[1].as_bytes();
                if xy.len() == 2 {
                    let sub = parts[2].as_bytes();
                    let is_submodule = sub.first() == Some(&b'S');
                    let entry = StatusEntry {
                        path: parts[8].to_string(),
                        orig_path: None,
                        index_status: parse_change_char(xy[0]),
                        worktree_status: parse_change_char(xy[1]),
                        is_submodule,
                        submodule_commit_changed: is_submodule && sub.get(1) == Some(&b'C'),
                        submodule_modified: is_submodule && sub.get(2) == Some(&b'M'),
                        submodule_untracked: is_submodule && sub.get(3) == Some(&b'U'),
                        head_oid: is_submodule.then(|| non_zero_oid(parts[6])).flatten(),
                        index_oid: is_submodule.then(|| non_zero_oid(parts[7])).flatten(),
                        is_lfs: false,
                        lfs_object_size: None,
                        lfs_worktree_size: None,
                        lfs_status: None,
                    };
                    push_staged_or_unstaged(&mut summary, entry);
                }
            }
            continue;
        }

        if record.starts_with("2 ") {
            // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>\0
            let parts: Vec<&str> = record.splitn(10, ' ').collect();
            let orig_path = iter
                .next()
                .map(|raw| String::from_utf8_lossy(raw).into_owned());
            if parts.len() == 10 {
                let xy = parts[1].as_bytes();
                if xy.len() == 2 {
                    let sub = parts[2].as_bytes();
                    let is_submodule = sub.first() == Some(&b'S');
                    let entry = StatusEntry {
                        path: parts[9].to_string(),
                        orig_path,
                        index_status: parse_change_char(xy[0]),
                        worktree_status: parse_change_char(xy[1]),
                        is_submodule,
                        submodule_commit_changed: is_submodule && sub.get(1) == Some(&b'C'),
                        submodule_modified: is_submodule && sub.get(2) == Some(&b'M'),
                        submodule_untracked: is_submodule && sub.get(3) == Some(&b'U'),
                        head_oid: is_submodule.then(|| non_zero_oid(parts[6])).flatten(),
                        index_oid: is_submodule.then(|| non_zero_oid(parts[7])).flatten(),
                        is_lfs: false,
                        lfs_object_size: None,
                        lfs_worktree_size: None,
                        lfs_status: None,
                    };
                    push_staged_or_unstaged(&mut summary, entry);
                }
            }
            continue;
        }

        if record.starts_with("u ") {
            // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
            let parts: Vec<&str> = record.splitn(11, ' ').collect();
            if parts.len() == 11 {
                summary.conflicted.push(ConflictEntry {
                    path: parts[10].to_string(),
                    kind: parse_conflict_kind(parts[1]),
                    base_oid: non_zero_oid(parts[7]),
                    ours_oid: non_zero_oid(parts[8]),
                    theirs_oid: non_zero_oid(parts[9]),
                    base_mode: parse_mode(parts[3]),
                    ours_mode: parse_mode(parts[4]),
                    theirs_mode: parse_mode(parts[5]),
                    worktree_mode: parse_mode(parts[6]),
                });
            }
        }
    }

    summary
}

fn push_staged_or_unstaged(summary: &mut StatusSummary, entry: StatusEntry) {
    let has_staged = entry.index_status != FileChangeKind::Unmodified;
    let has_unstaged = entry.worktree_status != FileChangeKind::Unmodified;

    if has_staged && has_unstaged {
        summary.staged.push(entry.clone());
        summary.unstaged.push(entry);
    } else if has_staged {
        summary.staged.push(entry);
    } else if has_unstaged {
        summary.unstaged.push(entry);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_headers_ordinary_rename_conflict_and_unicode_paths() {
        let mut raw = Vec::new();
        let records: &[&[u8]] = &[
            b"# branch.oid 0123456789abcdef0123456789abcdef01234567",
            b"# branch.head main",
            b"# branch.upstream origin/main",
            b"# branch.ab +3 -1",
            b"1 MM N... 100644 100644 100644 111111 222222 src/main file.rs",
            b"1 .M S.M. 160000 160000 160000 111111 111111 libs/sub",
            "2 R. N... 100644 100644 100644 111111 222222 R100 中文目录/新名字.md".as_bytes(),
            "中文目录/旧名字.md".as_bytes(),
            b"u UU N... 100644 100644 100644 100644 aaaaaa bbbbbb cccccc conflict file.txt",
            b"u UD N... 100644 100644 000000 100644 aaaaaa bbbbbb 0000000000000000000000000000000000000000 deleted_by_them.txt",
            "? 未追踪 文件.txt".as_bytes(),
            b"! target/debug/app",
        ];
        for r in records {
            raw.extend_from_slice(r);
            raw.push(0);
        }

        let status = parse_status_v2_z(&raw);
        assert_eq!(
            status.branch_oid.as_deref(),
            Some("0123456789abcdef0123456789abcdef01234567")
        );
        assert_eq!(status.branch_head.as_deref(), Some("main"));
        assert_eq!(status.upstream.as_deref(), Some("origin/main"));
        assert_eq!(
            status.ahead_behind,
            Some(BranchAheadBehind {
                ahead: 3,
                behind: 1
            })
        );

        assert_eq!(status.staged.len(), 2);
        assert_eq!(status.staged[0].path, "src/main file.rs");
        assert_eq!(status.staged[1].path, "中文目录/新名字.md");
        assert_eq!(
            status.staged[1].orig_path.as_deref(),
            Some("中文目录/旧名字.md")
        );
        assert_eq!(status.staged[1].index_status, FileChangeKind::Renamed);

        assert_eq!(status.unstaged.len(), 2);
        assert_eq!(status.unstaged[0].path, "src/main file.rs");
        assert_eq!(status.unstaged[1].path, "libs/sub");
        assert!(status.unstaged[1].is_submodule);
        assert!(!status.unstaged[1].submodule_commit_changed);
        assert!(status.unstaged[1].submodule_modified);
        assert!(!status.unstaged[1].submodule_untracked);
        assert_eq!(status.unstaged[1].head_oid.as_deref(), Some("111111"));
        assert_eq!(status.unstaged[1].index_oid.as_deref(), Some("111111"));

        assert_eq!(status.untracked.len(), 1);
        assert_eq!(status.untracked[0].path, "未追踪 文件.txt");

        assert_eq!(status.conflicted.len(), 2);
        assert_eq!(status.conflicted[0].kind, ConflictKind::BothModified);
        assert_eq!(status.conflicted[0].path, "conflict file.txt");
        assert_eq!(status.conflicted[0].base_oid.as_deref(), Some("aaaaaa"));
        assert_eq!(status.conflicted[1].kind, ConflictKind::DeletedByThem);
        assert_eq!(status.conflicted[1].theirs_oid, None);
        assert_eq!(status.conflicted[0].base_mode, Some(0o100644));
        assert_eq!(status.conflicted[0].ours_mode, Some(0o100644));
        assert_eq!(status.conflicted[0].theirs_mode, Some(0o100644));
        assert_eq!(status.conflicted[0].worktree_mode, Some(0o100644));
        assert_eq!(status.conflicted[1].base_mode, Some(0o100644));
        assert_eq!(status.conflicted[1].ours_mode, Some(0o100644));
        assert_eq!(status.conflicted[1].theirs_mode, None);
    }

    #[test]
    fn parses_all_seven_conflict_kinds_and_stage_presence() {
        let records: &[&[u8]] = &[
            b"u DD N... 100644 000000 000000 000000 aaaa 0000 0000 both_deleted.txt",
            b"u AU N... 000000 100644 000000 100644 0000 bbbb 0000 added_by_us.txt",
            b"u UD N... 100644 100644 000000 100644 aaaa bbbb 0000 deleted_by_them.txt",
            b"u UA N... 000000 000000 100644 100644 0000 0000 cccc added_by_them.txt",
            b"u DU N... 100644 000000 100644 100644 aaaa 0000 cccc deleted_by_us.txt",
            b"u AA N... 000000 100644 100644 100644 0000 bbbb cccc both_added.txt",
            b"u UU N... 100644 100644 100644 100644 aaaa bbbb cccc both_modified.txt",
        ];
        let mut raw = Vec::new();
        for r in records {
            raw.extend_from_slice(r);
            raw.push(0);
        }
        let status = parse_status_v2_z(&raw);
        let kinds: Vec<ConflictKind> = status.conflicted.iter().map(|c| c.kind).collect();
        assert_eq!(
            kinds,
            vec![
                ConflictKind::BothDeleted,
                ConflictKind::AddedByUs,
                ConflictKind::DeletedByThem,
                ConflictKind::AddedByThem,
                ConflictKind::DeletedByUs,
                ConflictKind::BothAdded,
                ConflictKind::BothModified,
            ]
        );
        assert_eq!(status.conflicted[0].base_oid.as_deref(), Some("aaaa"));
        assert!(status.conflicted[0].ours_oid.is_none());
        assert!(status.conflicted[0].theirs_oid.is_none());
        assert_eq!(status.conflicted[1].ours_mode, Some(0o100644));
        assert!(status.conflicted[1].base_mode.is_none());
        assert_eq!(status.conflicted[2].ours_oid.as_deref(), Some("bbbb"));
        assert!(status.conflicted[2].theirs_mode.is_none());
        assert_eq!(status.conflicted[3].theirs_oid.as_deref(), Some("cccc"));
        assert!(status.conflicted[3].ours_oid.is_none());
        assert_eq!(status.conflicted[4].base_oid.as_deref(), Some("aaaa"));
        assert!(status.conflicted[4].ours_oid.is_none());
        assert_eq!(status.conflicted[5].base_oid, None);
        assert_eq!(status.conflicted[5].ours_oid.as_deref(), Some("bbbb"));
        assert_eq!(status.conflicted[6].theirs_oid.as_deref(), Some("cccc"));
    }

    #[test]
    fn preserves_empty_file_mode_presence_vs_absent_stage() {
        // An empty regular file still has a valid mode and OID; absent stages are all zero.
        let raw =
            b"u UU N... 100755 100755 100644 100644 aaaa bbbb cccc executable conflict script.sh\0";
        let status = parse_status_v2_z(raw);
        let c = &status.conflicted[0];
        assert_eq!(c.base_mode, Some(0o100755));
        assert_eq!(c.ours_mode, Some(0o100755));
        assert_eq!(c.theirs_mode, Some(0o100644));
        assert_eq!(c.worktree_mode, Some(0o100644));
    }

    #[test]
    fn handles_initial_unborn_and_detached_headers() {
        let raw = b"# branch.oid (initial)\0# branch.head main\0";
        let status = parse_status_v2_z(raw);
        assert_eq!(status.branch_oid, None);
        assert_eq!(status.branch_head.as_deref(), Some("main"));

        let raw_detached = b"# branch.oid deadbeef\0# branch.head (detached)\0";
        let detached = parse_status_v2_z(raw_detached);
        assert_eq!(detached.branch_oid.as_deref(), Some("deadbeef"));
        assert_eq!(detached.branch_head, None);
    }
}
