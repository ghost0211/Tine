//! Rebuild one file's patch from the trusted Git diff, never from client-supplied patch text.
use crate::cli::{GitCommandRunner, diff::get_file_diff_with_options};
use crate::error::{GitError, Result};
use crate::types::{
    DiffHunk, DiffLineKind as Kind, DiffOptions, DiffTarget, FileChangeKind, FileDiff,
};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PatchAction {
    Stage,
    Unstage,
    Discard,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Selection {
    Hunk { hunk: usize },
    Lines { lines: Vec<(usize, usize)> },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchRequest {
    pub action: PatchAction,
    pub target: DiffTarget,
    pub patch_id: String,
    pub selection: Selection,
    #[serde(default)]
    pub context_lines: Option<u8>,
    #[serde(default)]
    pub ignore_whitespace: Option<bool>,
}

fn invalid(message: &str) -> GitError {
    GitError::InvalidInput {
        message: message.into(),
    }
}

fn indices(diff: &FileDiff, selection: &Selection) -> Result<BTreeMap<usize, BTreeSet<usize>>> {
    let bad = || invalid("Select added or deleted lines from the current diff.");
    let mut groups = BTreeMap::<usize, BTreeSet<usize>>::new();
    match selection {
        Selection::Hunk { hunk } => {
            for (i, line) in diff
                .hunks
                .get(*hunk)
                .ok_or_else(bad)?
                .lines
                .iter()
                .enumerate()
            {
                if matches!(line.kind, Kind::Addition | Kind::Deletion) {
                    groups.entry(*hunk).or_default().insert(i);
                }
            }
        }
        Selection::Lines { lines } => {
            for &(h, i) in lines {
                let line = diff
                    .hunks
                    .get(h)
                    .and_then(|v| v.lines.get(i))
                    .ok_or_else(bad)?;
                if !matches!(line.kind, Kind::Addition | Kind::Deletion) {
                    return Err(bad());
                }
                groups.entry(h).or_default().insert(i);
            }
        }
    }
    if groups.is_empty() {
        return Err(bad());
    }
    Ok(groups)
}

// Quote paths in Git's C-style syntax. Never interpolate a literal newline into a header.
fn quoted(side: char, path: &str) -> String {
    let mut s = format!("\"{side}/");
    for c in path.chars() {
        match c {
            '"' | '\\' => {
                s.push('\\');
                s.push(c);
            }
            '\0'..='\x1f' | '\x7f' => write!(s, "\\{:03o}", c as u32).unwrap(),
            _ => s.push(c),
        }
    }
    s.push('"');
    s
}

fn header(path: &str, diff: &FileDiff, reverse: bool, all: bool) -> String {
    let a = quoted('a', path);
    let b = quoted('b', path);
    let mut out = format!("diff --git {a} {b}\n");
    let mode = if diff.raw_headers.iter().any(|h| {
        matches!(
            h.as_str(),
            "new file mode 100755" | "deleted file mode 100755"
        )
    }) {
        "100755"
    } else {
        "100644"
    };
    match diff.status {
        FileChangeKind::Added | FileChangeKind::Untracked if !reverse || all => {
            out.push_str(&format!("new file mode {mode}\n--- /dev/null\n+++ {b}\n"))
        }
        FileChangeKind::Deleted if reverse || all => out.push_str(&format!(
            "deleted file mode {mode}\n--- {a}\n+++ /dev/null\n"
        )),
        _ => out.push_str(&format!("--- {a}\n+++ {b}\n")),
    }
    out
}

fn range(offset: i64, count: i64) -> String {
    // A zero-length range names the line before the insertion.
    format!("{},{}", offset + i64::from(count != 0), count)
}

fn append_hunk(
    out: &mut String,
    hunk: &DiffHunk,
    selected: &BTreeSet<usize>,
    reverse: bool,
    delta: &mut i64,
) -> Result<()> {
    let (remove, insert, source_start, source_count) = if reverse {
        ('+', '-', hunk.new_start, hunk.new_lines)
    } else {
        ('-', '+', hunk.old_start, hunk.old_lines)
    };
    let offset = i64::from(source_start) - i64::from(source_count != 0);
    let mut body = String::new();
    let mut consumed = 0;
    let mut produced = 0;
    let project = |i: usize| {
        let sign = match hunk.lines[i].kind {
            Kind::Context => ' ',
            Kind::Addition => '+',
            Kind::Deletion => '-',
            Kind::NoNewline => return None,
        };
        if selected.contains(&i) {
            Some(sign)
        } else if sign == insert {
            None
        } else {
            Some(' ')
        }
    };
    for (i, line) in hunk.lines.iter().enumerate() {
        let Some(sign) = project(i) else { continue };
        let missing = hunk
            .lines
            .get(i + 1)
            .is_some_and(|l| l.kind == Kind::NoNewline);
        // An unterminated last line cannot become an interior line: include
        // its separator when the selection appends text after that line.
        let interior = missing
            && sign != remove
            && (i + 2..hunk.lines.len())
                .filter_map(project)
                .any(|later| later != remove);
        let mut emit = |prefix: char, missing: bool| {
            if prefix != insert {
                consumed += 1;
            }
            if prefix != remove {
                produced += 1;
            }
            body.push(prefix);
            body.push_str(&line.content);
            body.push_str(&line.eol);
            if line.eol.is_empty() {
                body.push('\n');
            }
            if missing {
                body.push_str("\\ No newline at end of file\n");
            }
        };
        if interior && sign == ' ' {
            emit(remove, true);
            emit(insert, false);
        } else {
            emit(sign, missing && !interior);
        }
    }
    if consumed != i64::from(source_count) || offset < 0 || offset + *delta < 0 {
        return Err(invalid(
            "Incomplete hunk. Reload the file before applying changes.",
        ));
    }
    let source = range(offset, consumed);
    let result = range(offset + *delta, produced);
    let (old, new) = if reverse {
        (result, source)
    } else {
        (source, result)
    };
    writeln!(out, "@@ -{old} +{new} @@").unwrap();
    out.push_str(&body);
    *delta += produced - consumed;
    Ok(())
}

fn build_patch(
    path: &str,
    diff: &FileDiff,
    selection: &Selection,
    reverse: bool,
) -> Result<String> {
    if diff.is_binary || diff.is_truncated {
        return Err(invalid("A complete text diff is required."));
    }
    let groups = indices(diff, selection)?;
    let count = groups.values().map(BTreeSet::len).sum::<usize>();
    let mut out = header(
        path,
        diff,
        reverse,
        count == diff.additions as usize + diff.deletions as usize,
    );
    let mut delta = 0;
    for (h, lines) in groups {
        append_hunk(&mut out, &diff.hunks[h], &lines, reverse, &mut delta)?;
    }
    Ok(out)
}

pub async fn apply_selection(
    runner: &GitCommandRunner,
    wd: &Path,
    request: &PatchRequest,
) -> Result<()> {
    use PatchAction::*;
    let path = match (&request.target, request.action) {
        (DiffTarget::WorktreeStaged { path }, Unstage)
        | (
            DiffTarget::WorktreeUnstaged { path } | DiffTarget::Untracked { path },
            Stage | Discard,
        ) => path,
        _ => return Err(invalid("This operation is not available for this diff.")),
    };
    // Never apply line/hunk-level staging or discards to Git LFS filtered files.
    if let Ok(attrs) = crate::lfs::attributes::check_attrs_batch(
        runner,
        wd,
        std::slice::from_ref(path),
        &["filter"],
    )
    .await
        && attrs
            .get(path)
            .and_then(|m| m.get("filter"))
            .is_some_and(|v| v == "lfs")
    {
        return Err(invalid(
            "Line-level and hunk-level patch operations are disabled for Git LFS tracked files. Use whole-file Stage, Unstage, or Git LFS actions instead.",
        ));
    }
    if request.ignore_whitespace.unwrap_or(false) {
        return Err(invalid(
            "Line-level and hunk-level staging is disabled while Ignore Whitespace is enabled. Disable Ignore Whitespace to stage, unstage, or discard selected lines.",
        ));
    }
    let options = DiffOptions::sanitized(request.context_lines, Some(false));
    let diff =
        get_file_diff_with_options(runner, wd, Some(wd), &request.target, true, options).await?;
    if diff.patch_id.as_deref() != Some(&request.patch_id) {
        return Err(invalid(
            "The diff changed. Review the latest version and select the lines again.",
        ));
    }
    let reverse = request.action != Stage;
    let patch = build_patch(path, &diff, &request.selection, reverse)?;
    let mut args = vec![
        "-c",
        "apply.ignoreWhitespace=no",
        "apply",
        "--whitespace=nowarn",
    ];
    if request.action != Discard {
        args.push("--cached");
    }
    if reverse {
        args.push("--reverse");
    }
    args.push("-");
    runner.run_write(wd, &args, Some(patch.as_bytes())).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse::diff::parse_unified_diff;

    fn sample() -> FileDiff {
        parse_unified_diff(
            b"@@ -1,4 +1,4 @@\n first\r\n-a\n-b\r\n+c\n+d\r\n end\n\\ No newline at end of file\n",
            "f",
            FileChangeKind::Modified,
            false,
        )
    }

    #[test]
    fn unselected_changes_become_context_on_the_source_side() {
        let selection = Selection::Lines {
            lines: vec![(0, 2), (0, 3)],
        };
        let stage = build_patch("f", &sample(), &selection, false).unwrap();
        assert!(stage.ends_with(
            "@@ -1,4 +1,4 @@\n first\r\n a\n-b\r\n+c\n end\n\\ No newline at end of file\n"
        ));
        let undo = build_patch("f", &sample(), &selection, true).unwrap();
        assert!(undo.ends_with(
            "@@ -1,4 +1,4 @@\n first\r\n-b\r\n+c\n d\r\n end\n\\ No newline at end of file\n"
        ));
    }

    #[test]
    fn selection_must_contain_only_changed_lines() {
        for lines in [
            vec![],
            vec![(0, 0)],
            vec![(1, 0)],
            vec![(0, 6)],
            vec![(0, 1), (0, 9)],
        ] {
            assert!(build_patch("f", &sample(), &Selection::Lines { lines }, false).is_err());
        }
    }

    #[test]
    fn skipped_hunks_do_not_shift_the_result() {
        let diff = parse_unified_diff(
            b"@@ -1,1 +1,3 @@\n a\n+b\n+c\n@@ -10,2 +12,3 @@\n x\n+y\n z\n",
            "f",
            FileChangeKind::Modified,
            false,
        );
        let selection = Selection::Hunk { hunk: 1 };
        assert!(
            build_patch("f", &diff, &selection, false)
                .unwrap()
                .contains("@@ -10,2 +10,3 @@")
        );
        assert!(
            build_patch("f", &diff, &selection, true)
                .unwrap()
                .contains("@@ -12,2 +12,3 @@")
        );
    }
}
