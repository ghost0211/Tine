use std::collections::HashMap;

use crate::types::{CommitFileChange, DiffHunk, DiffLine, DiffLineKind, FileChangeKind, FileDiff};

pub const MAX_DIFF_BYTES: usize = 2 * 1024 * 1024; // 2 MiB
pub const MAX_DIFF_LINES: usize = 20_000;
const BINARY_SNIFF_LEN: usize = 8192;

/// Splits a byte slice into `(line_without_eol, eol_str)` slices while preserving exact `\r\n` vs `\n`.
struct ByteLines<'a> {
    remaining: &'a [u8],
}

impl<'a> ByteLines<'a> {
    fn new(input: &'a [u8]) -> Self {
        Self { remaining: input }
    }
}

impl<'a> Iterator for ByteLines<'a> {
    type Item = (&'a [u8], &'static str);

    fn next(&mut self) -> Option<Self::Item> {
        if self.remaining.is_empty() {
            return None;
        }
        if let Some(pos) = self.remaining.iter().position(|&b| b == b'\n') {
            let line = &self.remaining[..pos];
            self.remaining = &self.remaining[pos + 1..];
            if let Some(stripped) = line.strip_suffix(b"\r") {
                Some((stripped, "\r\n"))
            } else {
                Some((line, "\n"))
            }
        } else {
            let line = self.remaining;
            self.remaining = &[];
            Some((line, ""))
        }
    }
}

fn parse_hunk_range(token: &str) -> Option<(u32, u32)> {
    if let Some((start_s, count_s)) = token.split_once(',') {
        Some((start_s.parse().ok()?, count_s.parse().ok()?))
    } else {
        Some((token.parse().ok()?, 1))
    }
}

/// Parses a unified diff header line like `@@ -12,7 +14,9 @@ fn foo()`.
pub fn parse_hunk_header(line: &str) -> Option<(u32, u32, u32, u32)> {
    let rest = line.strip_prefix("@@ -")?;
    let end = rest.find(" @@")?;
    let range_part = &rest[..end];
    let (old_part, new_part) = range_part.split_once(" +")?;
    let (old_start, old_lines) = parse_hunk_range(old_part)?;
    let (new_start, new_lines) = parse_hunk_range(new_part)?;
    Some((old_start, old_lines, new_start, new_lines))
}

fn strip_git_diff_prefix(path: &str, prefix: &str) -> Option<String> {
    if path == "/dev/null" {
        return None;
    }
    Some(path.strip_prefix(prefix).unwrap_or(path).to_string())
}

/// Parses a single-file unified diff output from `git diff` / `git diff-tree -p`.
pub fn parse_unified_diff(
    raw: &[u8],
    fallback_path: &str,
    fallback_status: FileChangeKind,
    force_large: bool,
) -> FileDiff {
    let total_bytes = raw.len();
    if !force_large && total_bytes > MAX_DIFF_BYTES {
        return FileDiff {
            patch_id: None,
            old_path: Some(fallback_path.to_string()),
            new_path: Some(fallback_path.to_string()),
            status: fallback_status,
            is_binary: false,
            is_truncated: true,
            total_bytes,
            additions: 0,
            deletions: 0,
            hunks: Vec::new(),
            raw_headers: Vec::new(),
            lfs_diff: None,
            ignore_whitespace: false,
        };
    }

    let mut old_path: Option<String> = None;
    let mut new_path: Option<String> = None;
    let mut status = fallback_status;
    let mut is_binary = false;
    let mut is_truncated = false;
    let mut additions: u32 = 0;
    let mut deletions: u32 = 0;
    let mut hunks: Vec<DiffHunk> = Vec::new();
    let mut raw_headers: Vec<String> = Vec::new();

    let mut current_hunk: Option<DiffHunk> = None;
    let mut old_line: u32 = 0;
    let mut new_line: u32 = 0;
    let mut total_lines: usize = 0;

    for (line_bytes, eol) in ByteLines::new(raw) {
        if let Some(hunk) = current_hunk.as_mut() {
            // Inside hunk: check if a new hunk or new file header begins
            if line_bytes.starts_with(b"@@ -") {
                let header_str = String::from_utf8_lossy(line_bytes).into_owned();
                if let Some((os, ol, ns, nl)) = parse_hunk_header(&header_str) {
                    if let Some(done) = current_hunk.take() {
                        hunks.push(done);
                    }
                    old_line = os;
                    new_line = ns;
                    current_hunk = Some(DiffHunk {
                        header: header_str,
                        old_start: os,
                        old_lines: ol,
                        new_start: ns,
                        new_lines: nl,
                        lines: Vec::new(),
                    });
                    continue;
                }
            }

            if line_bytes.starts_with(b"diff --git ") {
                if let Some(done) = current_hunk.take() {
                    hunks.push(done);
                }
                break;
            }

            if !force_large && total_lines >= MAX_DIFF_LINES {
                is_truncated = true;
                break;
            }

            let Some((&prefix, body)) = line_bytes.split_first() else {
                // Empty context line inside a hunk (some diffs omit the leading space on blank lines)
                hunk.lines.push(DiffLine {
                    kind: DiffLineKind::Context,
                    old_line_no: Some(old_line),
                    new_line_no: Some(new_line),
                    content: String::new(),
                    eol: eol.to_string(),
                });
                old_line += 1;
                new_line += 1;
                total_lines += 1;
                continue;
            };

            let content = String::from_utf8_lossy(body).into_owned();
            match prefix {
                b' ' => {
                    hunk.lines.push(DiffLine {
                        kind: DiffLineKind::Context,
                        old_line_no: Some(old_line),
                        new_line_no: Some(new_line),
                        content,
                        eol: eol.to_string(),
                    });
                    old_line += 1;
                    new_line += 1;
                    total_lines += 1;
                }
                b'+' => {
                    hunk.lines.push(DiffLine {
                        kind: DiffLineKind::Addition,
                        old_line_no: None,
                        new_line_no: Some(new_line),
                        content,
                        eol: eol.to_string(),
                    });
                    new_line += 1;
                    additions += 1;
                    total_lines += 1;
                }
                b'-' => {
                    hunk.lines.push(DiffLine {
                        kind: DiffLineKind::Deletion,
                        old_line_no: Some(old_line),
                        new_line_no: None,
                        content,
                        eol: eol.to_string(),
                    });
                    old_line += 1;
                    deletions += 1;
                    total_lines += 1;
                }
                b'\\' => {
                    hunk.lines.push(DiffLine {
                        kind: DiffLineKind::NoNewline,
                        old_line_no: None,
                        new_line_no: None,
                        content: String::from_utf8_lossy(line_bytes).into_owned(),
                        eol: eol.to_string(),
                    });
                    total_lines += 1;
                }
                _ => {
                    // Unexpected line ends current hunk cleanly
                    if let Some(done) = current_hunk.take() {
                        hunks.push(done);
                    }
                }
            }
            continue;
        }

        // File header section
        let line_str = String::from_utf8_lossy(line_bytes);
        if line_str.starts_with("@@ -")
            && let Some((os, ol, ns, nl)) = parse_hunk_header(&line_str)
        {
            old_line = os;
            new_line = ns;
            current_hunk = Some(DiffHunk {
                header: line_str.into_owned(),
                old_start: os,
                old_lines: ol,
                new_start: ns,
                new_lines: nl,
                lines: Vec::new(),
            });
            continue;
        }

        if line_str.starts_with("new file mode ") {
            status = FileChangeKind::Added;
        } else if line_str.starts_with("deleted file mode ") {
            status = FileChangeKind::Deleted;
        } else if let Some(from) = line_str.strip_prefix("rename from ") {
            status = FileChangeKind::Renamed;
            old_path = Some(from.to_string());
        } else if let Some(to) = line_str.strip_prefix("rename to ") {
            status = FileChangeKind::Renamed;
            new_path = Some(to.to_string());
        } else if let Some(from) = line_str.strip_prefix("copy from ") {
            status = FileChangeKind::Copied;
            old_path = Some(from.to_string());
        } else if let Some(to) = line_str.strip_prefix("copy to ") {
            status = FileChangeKind::Copied;
            new_path = Some(to.to_string());
        } else if (line_str.starts_with("Binary files ") && line_str.ends_with(" differ"))
            || line_str == "GIT binary patch"
        {
            is_binary = true;
        } else if let Some(p) = line_str.strip_prefix("--- ") {
            old_path = strip_git_diff_prefix(p, "a/");
        } else if let Some(p) = line_str.strip_prefix("+++ ") {
            new_path = strip_git_diff_prefix(p, "b/");
        }

        if !line_str.is_empty() {
            raw_headers.push(line_str.into_owned());
        }
    }

    if let Some(done) = current_hunk.take() {
        hunks.push(done);
    }

    if old_path.is_none() && new_path.is_none() {
        new_path = Some(fallback_path.to_string());
        if status != FileChangeKind::Added && status != FileChangeKind::Untracked {
            old_path = Some(fallback_path.to_string());
        }
    }

    FileDiff {
        patch_id: None,
        old_path,
        new_path,
        status,
        is_binary,
        is_truncated,
        total_bytes,
        additions,
        deletions,
        hunks,
        raw_headers,
        lfs_diff: None,
        ignore_whitespace: false,
    }
}

/// Synthesizes a structured `FileDiff` for an untracked file directly from its disk bytes.
pub fn build_untracked_file_diff(path: &str, bytes: &[u8], force_large: bool) -> FileDiff {
    let total_bytes = bytes.len();
    let sniff_len = total_bytes.min(BINARY_SNIFF_LEN);
    let is_binary = bytes[..sniff_len].contains(&0);

    if is_binary {
        return FileDiff {
            patch_id: None,
            old_path: None,
            new_path: Some(path.to_string()),
            status: FileChangeKind::Untracked,
            is_binary: true,
            is_truncated: false,
            total_bytes,
            additions: 0,
            deletions: 0,
            hunks: Vec::new(),
            raw_headers: vec![
                format!("diff --git a/{path} b/{path}"),
                "new file mode 100644".to_string(),
                "Binary file".to_string(),
            ],
            lfs_diff: None,
            ignore_whitespace: false,
        };
    }

    if !force_large && total_bytes > MAX_DIFF_BYTES {
        return FileDiff {
            patch_id: None,
            old_path: None,
            new_path: Some(path.to_string()),
            status: FileChangeKind::Untracked,
            is_binary: false,
            is_truncated: true,
            total_bytes,
            additions: 0,
            deletions: 0,
            hunks: Vec::new(),
            raw_headers: vec![
                format!("diff --git a/{path} b/{path}"),
                "new file mode 100644".to_string(),
            ],
            lfs_diff: None,
            ignore_whitespace: false,
        };
    }

    let mut lines = Vec::new();
    let mut line_no: u32 = 0;
    let mut is_truncated = false;
    let mut missing_trailing_newline = false;

    for (line_bytes, eol) in ByteLines::new(bytes) {
        if !force_large && lines.len() >= MAX_DIFF_LINES {
            is_truncated = true;
            break;
        }
        line_no += 1;
        if eol.is_empty() {
            missing_trailing_newline = true;
        }
        lines.push(DiffLine {
            kind: DiffLineKind::Addition,
            old_line_no: None,
            new_line_no: Some(line_no),
            content: String::from_utf8_lossy(line_bytes).into_owned(),
            eol: eol.to_string(),
        });
    }

    if missing_trailing_newline && !is_truncated {
        lines.push(DiffLine {
            kind: DiffLineKind::NoNewline,
            old_line_no: None,
            new_line_no: None,
            content: "\\ No newline at end of file".to_string(),
            eol: String::new(),
        });
    }

    let hunks = if line_no == 0 {
        Vec::new()
    } else {
        vec![DiffHunk {
            header: format!("@@ -0,0 +1,{line_no} @@"),
            old_start: 0,
            old_lines: 0,
            new_start: 1,
            new_lines: line_no,
            lines,
        }]
    };

    FileDiff {
        patch_id: None,
        old_path: None,
        new_path: Some(path.to_string()),
        status: FileChangeKind::Untracked,
        is_binary: false,
        is_truncated,
        total_bytes,
        additions: line_no,
        deletions: 0,
        hunks,
        raw_headers: vec![
            format!("diff --git a/{path} b/{path}"),
            "new file mode 100644".to_string(),
            "--- /dev/null".to_string(),
            format!("+++ b/{path}"),
        ],
        lfs_diff: None,
        ignore_whitespace: false,
    }
}

fn parse_raw_status_code(code: &str) -> FileChangeKind {
    match code.as_bytes().first().copied().unwrap_or(b'M') {
        b'A' => FileChangeKind::Added,
        b'M' => FileChangeKind::Modified,
        b'D' => FileChangeKind::Deleted,
        b'R' => FileChangeKind::Renamed,
        b'C' => FileChangeKind::Copied,
        b'T' => FileChangeKind::TypeChanged,
        _ => FileChangeKind::Modified,
    }
}

/// Parses combined `git diff-tree --root -m --first-parent --no-commit-id -r -M --raw --numstat -z` output.
pub fn parse_diff_tree_raw_numstat_z(input: &[u8]) -> Vec<CommitFileChange> {
    let mut files: Vec<CommitFileChange> = Vec::new();
    let mut index_by_path: HashMap<String, usize> = HashMap::new();
    let mut iter = input.split(|&b| b == 0);

    while let Some(raw_token) = iter.next() {
        if raw_token.is_empty() {
            continue;
        }
        let token = String::from_utf8_lossy(raw_token);

        if token.starts_with(':') {
            // Raw format: `:<m1> <m2> <h1> <h2> <status>\0<path>\0`
            // For R/C:    `:<m1> <m2> <h1> <h2> R100\0<origPath>\0<newPath>\0`
            let status_code = token.split_whitespace().last().unwrap_or("M");
            let status = parse_raw_status_code(status_code);
            let (orig_path, path) =
                if matches!(status, FileChangeKind::Renamed | FileChangeKind::Copied) {
                    let orig = iter.next().map(|b| String::from_utf8_lossy(b).into_owned());
                    let new_p = iter
                        .next()
                        .map(|b| String::from_utf8_lossy(b).into_owned())
                        .unwrap_or_default();
                    (orig, new_p)
                } else {
                    let p = iter
                        .next()
                        .map(|b| String::from_utf8_lossy(b).into_owned())
                        .unwrap_or_default();
                    (None, p)
                };

            if !path.is_empty() {
                let idx = files.len();
                index_by_path.insert(path.clone(), idx);
                files.push(CommitFileChange {
                    path,
                    orig_path,
                    status,
                    additions: None,
                    deletions: None,
                    is_binary: false,
                });
            }
            continue;
        }

        // Numstat format: `<add>\t<del>\t<path>` or `<add>\t<del>\t\0<origPath>\0<newPath>\0`
        let parts: Vec<&str> = token.splitn(3, '\t').collect();
        if parts.len() == 3 {
            let is_binary = parts[0] == "-" && parts[1] == "-";
            let additions = parts[0].parse::<u32>().ok();
            let deletions = parts[1].parse::<u32>().ok();

            let path = if parts[2].is_empty() {
                let _orig = iter.next();
                iter.next()
                    .map(|b| String::from_utf8_lossy(b).into_owned())
                    .unwrap_or_default()
            } else {
                parts[2].to_string()
            };

            if let Some(&idx) = index_by_path.get(&path) {
                files[idx].additions = additions;
                files[idx].deletions = deletions;
                files[idx].is_binary = is_binary;
            }
        }
    }

    files
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_unified_diff_preserving_crlf_and_no_newline() {
        let raw = concat!(
            "diff --git a/src/demo.rs b/src/demo.rs\n",
            "index 1111111..2222222 100644\n",
            "--- a/src/demo.rs\n",
            "+++ b/src/demo.rs\n",
            "@@ -1,3 +1,3 @@ fn main() {\n",
            " let a = 1;\r\n",
            "-let b = 2;\r\n",
            "+let b = 3;\r\n",
            " let c = 4;\n",
            "\\ No newline at end of file\n",
        );

        let diff = parse_unified_diff(
            raw.as_bytes(),
            "src/demo.rs",
            FileChangeKind::Modified,
            false,
        );
        assert_eq!(diff.old_path.as_deref(), Some("src/demo.rs"));
        assert_eq!(diff.new_path.as_deref(), Some("src/demo.rs"));
        assert!(!diff.is_binary);
        assert!(!diff.is_truncated);
        assert_eq!(diff.additions, 1);
        assert_eq!(diff.deletions, 1);
        assert_eq!(diff.hunks.len(), 1);

        let lines = &diff.hunks[0].lines;
        assert_eq!(lines.len(), 5);
        assert_eq!(lines[0].eol, "\r\n");
        assert_eq!(lines[1].kind, DiffLineKind::Deletion);
        assert_eq!(lines[1].old_line_no, Some(2));
        assert_eq!(lines[1].new_line_no, None);
        assert_eq!(lines[1].eol, "\r\n");
        assert_eq!(lines[2].kind, DiffLineKind::Addition);
        assert_eq!(lines[2].old_line_no, None);
        assert_eq!(lines[2].new_line_no, Some(2));
        assert_eq!(lines[4].kind, DiffLineKind::NoNewline);
    }

    #[test]
    fn parses_binary_diff_and_untracked_binary() {
        let raw =
            b"diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n";
        let diff = parse_unified_diff(raw, "logo.png", FileChangeKind::Modified, false);
        assert!(diff.is_binary);
        assert!(diff.hunks.is_empty());

        let untracked = build_untracked_file_diff("blob.bin", &[0x89, 0x50, 0x00, 0x47], false);
        assert!(untracked.is_binary);
        assert_eq!(untracked.status, FileChangeKind::Untracked);
    }

    #[test]
    fn synthesizes_untracked_text_diff_with_no_eof_newline() {
        let diff = build_untracked_file_diff("notes.txt", b"hello\nworld", false);
        assert!(!diff.is_binary);
        assert_eq!(diff.additions, 2);
        assert_eq!(diff.hunks.len(), 1);
        assert_eq!(diff.hunks[0].lines.len(), 3);
        assert_eq!(diff.hunks[0].lines[0].content, "hello");
        assert_eq!(diff.hunks[0].lines[1].content, "world");
        assert_eq!(diff.hunks[0].lines[2].kind, DiffLineKind::NoNewline);
    }

    #[test]
    fn parses_combined_diff_tree_raw_and_numstat() {
        let mut raw = Vec::new();
        let tokens: &[&[u8]] = &[
            b":100644 100644 111 222 R100",
            b"old name.txt",
            b"new name.txt",
            b":100644 100644 333 444 M",
            b"bin.dat",
            b":000000 100644 000 555 A",
            b"added.rs",
            b"0\t0\t",
            b"old name.txt",
            b"new name.txt",
            b"-\t-\tbin.dat",
            b"12\t0\tadded.rs",
        ];
        for t in tokens {
            raw.extend_from_slice(t);
            raw.push(0);
        }
        let changes = parse_diff_tree_raw_numstat_z(&raw);
        assert_eq!(changes.len(), 3);

        assert_eq!(changes[0].status, FileChangeKind::Renamed);
        assert_eq!(changes[0].orig_path.as_deref(), Some("old name.txt"));
        assert_eq!(changes[0].path, "new name.txt");
        assert_eq!(changes[0].additions, Some(0));
        assert_eq!(changes[0].deletions, Some(0));

        assert_eq!(changes[1].path, "bin.dat");
        assert!(changes[1].is_binary);
        assert_eq!(changes[1].additions, None);

        assert_eq!(changes[2].path, "added.rs");
        assert_eq!(changes[2].status, FileChangeKind::Added);
        assert_eq!(changes[2].additions, Some(12));
        assert_eq!(changes[2].deletions, Some(0));
    }
}
