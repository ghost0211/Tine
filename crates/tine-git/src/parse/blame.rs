use std::collections::HashMap;

use crate::error::{GitError, Result};
use crate::history::types::{BlameCommit, BlameLine, BlameOriginGroup, BlamePrevious};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedBlame {
    pub commits: Vec<BlameCommit>,
    pub groups: Vec<BlameOriginGroup>,
    pub lines: Vec<BlameLine>,
    pub uncommitted_lines: u32,
}

#[derive(Debug, Default)]
struct RawMetadata {
    any: bool,
    author_name: Option<String>,
    author_email: Option<String>,
    author_time: Option<i64>,
    author_tz: Option<String>,
    committer_name: Option<String>,
    committer_email: Option<String>,
    committer_time: Option<i64>,
    committer_tz: Option<String>,
    summary: Option<String>,
    filename: Option<String>,
    previous: Option<BlamePrevious>,
    boundary: bool,
}

struct PendingHeader {
    oid: String,
    orig_line: u32,
    final_line: u32,
}

struct OpenGroup {
    oid: String,
    total_lines: u32,
    seen_lines: u32,
    metadata: RawMetadata,
    origin_index: Option<u32>,
    pending: Option<PendingHeader>,
}

fn invalid(message: impl Into<String>) -> GitError {
    GitError::InvalidInput {
        message: message.into(),
    }
}

fn is_valid_oid(bytes: &str) -> bool {
    (bytes.len() == 40 || bytes.len() == 64) && bytes.bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_zero_oid(oid: &str) -> bool {
    oid.bytes().all(|b| b == b'0')
}

fn short_oid(oid: &str) -> String {
    oid[..oid.len().min(7)].to_string()
}

fn metadata_text(line: &[u8]) -> Result<&str> {
    std::str::from_utf8(line).map_err(|_| invalid("Blame metadata is not valid UTF-8."))
}

fn split_line_endings(input: &[u8]) -> Vec<&[u8]> {
    let mut lines = Vec::new();
    let mut start = 0;
    for (idx, &byte) in input.iter().enumerate() {
        if byte == b'\n' {
            lines.push(&input[start..idx]);
            start = idx + 1;
        }
    }
    if start < input.len() {
        lines.push(&input[start..]);
    }
    lines
}

fn parse_metadata_line(raw: &[u8], metadata: &mut RawMetadata) -> Result<()> {
    let line = metadata_text(raw)?;
    if let Some(rest) = line.strip_prefix("author-mail ") {
        metadata.author_email = Some(
            rest.trim_start_matches('<')
                .trim_end_matches('>')
                .to_string(),
        );
    } else if let Some(rest) = line.strip_prefix("author-time ") {
        metadata.author_time = Some(
            rest.trim()
                .parse::<i64>()
                .map_err(|_| invalid("Invalid blame author-time."))?,
        );
    } else if let Some(rest) = line.strip_prefix("author-tz ") {
        metadata.author_tz = Some(rest.trim().to_string());
    } else if let Some(rest) = line.strip_prefix("author ") {
        metadata.author_name = Some(rest.to_string());
    } else if let Some(rest) = line.strip_prefix("committer-mail ") {
        metadata.committer_email = Some(
            rest.trim_start_matches('<')
                .trim_end_matches('>')
                .to_string(),
        );
    } else if let Some(rest) = line.strip_prefix("committer-time ") {
        metadata.committer_time = Some(
            rest.trim()
                .parse::<i64>()
                .map_err(|_| invalid("Invalid blame committer-time."))?,
        );
    } else if let Some(rest) = line.strip_prefix("committer-tz ") {
        metadata.committer_tz = Some(rest.trim().to_string());
    } else if let Some(rest) = line.strip_prefix("committer ") {
        metadata.committer_name = Some(rest.to_string());
    } else if let Some(rest) = line.strip_prefix("summary ") {
        metadata.summary = Some(rest.to_string());
    } else if let Some(rest) = line.strip_prefix("filename ") {
        metadata.filename = Some(rest.to_string());
    } else if let Some(rest) = line.strip_prefix("previous ") {
        let (oid, path) = rest
            .split_once(' ')
            .ok_or_else(|| invalid("Malformed blame previous line."))?;
        if !is_valid_oid(oid) {
            return Err(invalid("Malformed blame previous commit id."));
        }
        metadata.previous = Some(BlamePrevious {
            oid: oid.to_string(),
            path: path.to_string(),
        });
    } else if line == "boundary" {
        metadata.boundary = true;
    } else {
        return Err(invalid(format!("Unexpected blame metadata line: {line}")));
    }
    metadata.any = true;
    Ok(())
}

fn parse_header(raw: &[u8]) -> Result<(String, u32, u32, Option<u32>)> {
    let line = metadata_text(raw)?;
    let tokens: Vec<&str> = line.split(' ').collect();
    if tokens.len() != 3 && tokens.len() != 4 {
        return Err(invalid(format!("Malformed blame header line: {line}")));
    }
    let oid = tokens[0];
    if !is_valid_oid(oid) {
        return Err(invalid(format!("Malformed blame commit id: {oid}")));
    }
    let parse_num = |value: &str| {
        value
            .parse::<u32>()
            .map_err(|_| invalid(format!("Malformed blame line number: {value}")))
    };
    let orig = parse_num(tokens[1])?;
    let final_no = parse_num(tokens[2])?;
    if orig == 0 || final_no == 0 {
        return Err(invalid("Blame line numbers must be positive."));
    }
    let count = if tokens.len() == 4 {
        let count = parse_num(tokens[3])?;
        if count == 0 {
            return Err(invalid("Blame group line count must be positive."));
        }
        Some(count)
    } else {
        None
    };
    Ok((oid.to_string(), orig, final_no, count))
}

fn resolve_group_origin(
    oid: &str,
    metadata: &RawMetadata,
    commits: &mut Vec<BlameCommit>,
    commit_index_by_oid: &mut HashMap<String, u32>,
    origin_by_oid: &mut HashMap<String, BlameOriginGroup>,
    expected_path: &str,
    group_index: u32,
) -> Result<u32> {
    let zero = is_zero_oid(oid);
    if zero {
        let path = if let Some(path) = metadata.filename.clone() {
            path
        } else if let Some(previous) = origin_by_oid.get(oid) {
            previous.path.clone()
        } else {
            return Err(invalid(
                "Uncommitted blame group is missing filename metadata.",
            ));
        };
        origin_by_oid.insert(
            oid.to_string(),
            BlameOriginGroup {
                commit_index: None,
                path,
                previous: None,
                boundary: false,
            },
        );
        return Ok(group_index);
    }

    let commit_index = if let Some(&idx) = commit_index_by_oid.get(oid) {
        idx
    } else {
        if !metadata.any
            || metadata.author_name.is_none()
            || metadata.author_email.is_none()
            || metadata.author_time.is_none()
            || metadata.committer_name.is_none()
            || metadata.committer_email.is_none()
            || metadata.committer_time.is_none()
            || metadata.summary.is_none()
        {
            return Err(invalid(format!(
                "Blame output is missing metadata for commit {oid}."
            )));
        }
        let idx = commits.len() as u32;
        commits.push(BlameCommit {
            oid: oid.to_string(),
            short_oid: short_oid(oid),
            author_name: metadata.author_name.clone().unwrap_or_default(),
            author_email: metadata.author_email.clone().unwrap_or_default(),
            author_time: metadata.author_time.unwrap_or(0),
            author_tz: metadata.author_tz.clone().unwrap_or_default(),
            committer_name: metadata.committer_name.clone().unwrap_or_default(),
            committer_email: metadata.committer_email.clone().unwrap_or_default(),
            commit_time: metadata.committer_time.unwrap_or(0),
            committer_tz: metadata.committer_tz.clone().unwrap_or_default(),
            summary: metadata.summary.clone().unwrap_or_default(),
        });
        commit_index_by_oid.insert(oid.to_string(), idx);
        idx
    };

    let origin = if metadata.any {
        let path = if let Some(path) = metadata.filename.clone() {
            path
        } else if let Some(previous) = origin_by_oid.get(oid) {
            previous.path.clone()
        } else {
            return Err(invalid(format!(
                "Blame output is missing filename for commit {oid}."
            )));
        };
        let origin = BlameOriginGroup {
            commit_index: Some(commit_index),
            path,
            previous: metadata.previous.clone(),
            boundary: metadata.boundary,
        };
        origin_by_oid.insert(oid.to_string(), origin.clone());
        origin
    } else {
        origin_by_oid.get(oid).cloned().ok_or_else(|| {
            invalid(format!(
                "Blame output is missing metadata for commit {oid}."
            ))
        })?
    };
    let _ = expected_path;

    // Each contiguous porcelain group gets its own origin group entry even when
    // the same commit metadata is reused, so per-block filename/previous data is
    // never conflated across groups.
    let _ = origin;
    Ok(group_index)
}

/// Parses `git blame --porcelain` output.
///
/// `trailing_newline` describes whether the blamed source file ends with a
/// newline. Porcelain always terminates its content lines with `\n`, so the
/// final line's EOL is corrected from that source-level fact.
pub fn parse_blame_porcelain(
    input: &[u8],
    expected_path: &str,
    trailing_newline: bool,
) -> Result<ParsedBlame> {
    let mut commits: Vec<BlameCommit> = Vec::new();
    let mut commit_index_by_oid: HashMap<String, u32> = HashMap::new();
    let mut origin_by_oid: HashMap<String, BlameOriginGroup> = HashMap::new();
    let mut groups: Vec<BlameOriginGroup> = Vec::new();
    let mut lines: Vec<BlameLine> = Vec::new();
    let mut uncommitted_lines = 0u32;

    let mut open: Option<OpenGroup> = None;
    let mut last_final_line = 0u32;

    for raw_line in split_line_endings(input) {
        if raw_line.is_empty() {
            continue;
        }
        if raw_line[0] == b'\t' {
            let Some(group) = open.as_mut() else {
                return Err(invalid("Blame content line without a header."));
            };
            let Some(pending) = group.pending.take() else {
                return Err(invalid("Blame content line without a pending header."));
            };
            if group.origin_index.is_none() {
                let group_index = groups.len() as u32;
                let _ = resolve_group_origin(
                    &group.oid,
                    &group.metadata,
                    &mut commits,
                    &mut commit_index_by_oid,
                    &mut origin_by_oid,
                    expected_path,
                    group_index,
                )?;
                let origin = if is_zero_oid(&group.oid) {
                    origin_by_oid
                        .get(&group.oid)
                        .cloned()
                        .ok_or_else(|| invalid("missing uncommitted origin metadata"))?
                } else if group.metadata.any {
                    origin_by_oid
                        .get(&group.oid)
                        .cloned()
                        .ok_or_else(|| invalid("missing blame origin metadata"))?
                } else {
                    origin_by_oid
                        .get(&group.oid)
                        .cloned()
                        .ok_or_else(|| invalid("missing blame origin metadata"))?
                };
                let _ = origin;
                // Build a fresh group entry from the cached metadata for this block.
                let cached = origin_by_oid
                    .get(&group.oid)
                    .cloned()
                    .ok_or_else(|| invalid("missing blame origin metadata"))?;
                groups.push(cached);
                group.origin_index = Some(group_index);
            }
            let group_index = group.origin_index.unwrap_or(0);
            let raw_content = &raw_line[1..];
            let (content_bytes, eol) = if let Some(stripped) = raw_content.strip_suffix(b"\r") {
                (stripped, "\r\n")
            } else {
                (raw_content, "\n")
            };
            let content = std::str::from_utf8(content_bytes)
                .map_err(|_| invalid("Blame line content is not valid UTF-8."))?
                .to_string();
            if pending.final_line != last_final_line.saturating_add(1) && last_final_line != 0 {
                return Err(invalid("Blame final line numbers are not contiguous."));
            }
            if pending.final_line == 1 && last_final_line != 0 {
                return Err(invalid("Blame final line numbers restarted unexpectedly."));
            }
            if pending.final_line == 0 {
                return Err(invalid("Blame line number must be positive."));
            }
            last_final_line = pending.final_line;
            if is_zero_oid(&pending.oid) {
                uncommitted_lines += 1;
            }
            lines.push(BlameLine {
                final_line_no: pending.final_line,
                original_line_no: pending.orig_line,
                group_index,
                content,
                eol: eol.to_string(),
            });
            group.seen_lines = group
                .seen_lines
                .checked_add(1)
                .ok_or_else(|| invalid("Blame group line count overflow."))?;
            if group.seen_lines > group.total_lines {
                return Err(invalid("Blame group contains more lines than declared."));
            }
            continue;
        }

        // A header line starts with a hex digit or a-z? OID is hex; metadata lines
        // start with known field names. Distinguish headers by first token hex OID.
        let mut first_space = raw_line
            .iter()
            .position(|&b| b == b' ')
            .unwrap_or(raw_line.len());
        let _ = &mut first_space;
        let first = &raw_line[..first_space];
        let is_header = is_valid_oid(std::str::from_utf8(first).unwrap_or(""));
        if is_header {
            if let Some(group) = open.as_ref()
                && group.pending.is_some()
            {
                return Err(invalid("Blame header without content before next header."));
            }
            let (oid, orig, final_no, count) = parse_header(raw_line)?;
            if let Some(count) = count {
                if let Some(previous_group) = open.as_ref()
                    && previous_group.seen_lines < previous_group.total_lines
                {
                    return Err(invalid("Blame group ended before all lines were emitted."));
                }
                open = Some(OpenGroup {
                    oid,
                    total_lines: count,
                    seen_lines: 0,
                    metadata: RawMetadata::default(),
                    origin_index: None,
                    pending: Some(PendingHeader {
                        oid: String::new(),
                        orig_line: orig,
                        final_line: final_no,
                    }),
                });
                let group = open.as_mut().unwrap();
                group.pending.as_mut().unwrap().oid = group.oid.clone();
            } else {
                let Some(group) = open.as_mut() else {
                    return Err(invalid("Blame continuation header without a group."));
                };
                if group.seen_lines >= group.total_lines {
                    return Err(invalid("Blame continuation header after group ended."));
                }
                if group.pending.is_some() {
                    return Err(invalid("Blame header without content before next header."));
                }
                group.pending = Some(PendingHeader {
                    oid: group.oid.clone(),
                    orig_line: orig,
                    final_line: final_no,
                });
            }
            continue;
        }

        let Some(group) = open.as_mut() else {
            return Err(invalid("Blame metadata line without a header."));
        };
        if group.pending.is_none() {
            return Err(invalid("Blame metadata line after line content."));
        }
        parse_metadata_line(raw_line, &mut group.metadata)?;
    }

    if let Some(group) = open.as_ref() {
        if group.pending.is_some() {
            return Err(invalid("Blame output ended while a line was incomplete."));
        }
        if group.seen_lines != group.total_lines {
            return Err(invalid(
                "Blame output ended before all group lines were emitted.",
            ));
        }
    }

    if !trailing_newline && let Some(last) = lines.last_mut() {
        last.eol = String::new();
    }

    Ok(ParsedBlame {
        commits,
        groups,
        lines,
        uncommitted_lines,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Vec<u8> {
        let a = "1111111111111111111111111111111111111111";
        let b = "2222222222222222222222222222222222222222";
        let zero = "0000000000000000000000000000000000000000";
        let mut out = Vec::new();
        let meta = |out: &mut Vec<u8>, oid: &str, author: &str, summary: &str, extra: &str| {
            out.extend_from_slice(
                format!(
                    "{oid} 1 1 2\nauthor {author}\nauthor-mail <{author}@example.com>\nauthor-time 100\nauthor-tz +0000\ncommitter {author}\ncommitter-mail <{author}@example.com>\ncommitter-time 100\ncommitter-tz +0000\nsummary {summary}\n{extra}filename src/a.rs\n\tline one\n"
                )
                .as_bytes(),
            );
        };
        meta(&mut out, a, "Alice", "first", "boundary\n");
        out.extend_from_slice(format!("{a} 2 2\n\tline two\n").as_bytes());
        out.extend_from_slice(
            format!(
                "{b} 1 3 1\nauthor Bob\nauthor-mail <bob@example.com>\nauthor-time 200\nauthor-tz +0000\ncommitter Bob\ncommitter-mail <bob@example.com>\ncommitter-time 200\ncommitter-tz +0000\nsummary third\nprevious {a} src/a.rs\nfilename src/a.rs\n\thello 世界\t\r\n"
            )
            .as_bytes(),
        );
        out.extend_from_slice(
            format!("{zero} 1 4 1\nsummary uncommitted\nfilename src/a.rs\n\tlocal change\n")
                .as_bytes(),
        );
        out
    }

    #[test]
    fn parses_groups_metadata_previous_and_content() {
        let raw = fixture();
        let parsed = parse_blame_porcelain(&raw, "src/a.rs", true).unwrap();
        assert_eq!(parsed.commits.len(), 2);
        assert_eq!(parsed.commits[0].author_name, "Alice");
        assert_eq!(parsed.commits[1].summary, "third");
        assert_eq!(parsed.groups.len(), 3);
        assert!(parsed.groups[0].boundary);
        assert_eq!(parsed.groups[1].previous.as_ref().unwrap().path, "src/a.rs");
        assert!(parsed.groups[2].commit_index.is_none());
        assert_eq!(parsed.lines.len(), 4);
        assert_eq!(parsed.lines[0].group_index, 0);
        assert_eq!(parsed.lines[1].group_index, 0);
        assert_eq!(parsed.lines[2].eol, "\r\n");
        assert!(parsed.lines[2].content.contains('\t'));
        assert!(parsed.lines[2].content.contains("世界"));
        assert_eq!(parsed.lines[3].content, "local change");
        assert_eq!(parsed.uncommitted_lines, 1);
    }

    #[test]
    fn reuses_commit_metadata_for_repeated_non_contiguous_groups() {
        let a = "1111111111111111111111111111111111111111";
        let b = "2222222222222222222222222222222222222222";
        let raw = format!(
            "{a} 1 1 1\nauthor A\nauthor-mail <a@x>\nauthor-time 1\nauthor-tz +0000\ncommitter A\ncommitter-mail <a@x>\ncommitter-time 1\ncommitter-tz +0000\nsummary one\nfilename f\n\ta\n\
             {b} 1 2 1\nauthor B\nauthor-mail <b@x>\nauthor-time 2\nauthor-tz +0000\ncommitter B\ncommitter-mail <b@x>\ncommitter-time 2\ncommitter-tz +0000\nsummary two\nfilename f\n\tb\n\
             {a} 2 3 1\n\tc\n"
        );
        let parsed = parse_blame_porcelain(raw.as_bytes(), "f", true).unwrap();
        assert_eq!(parsed.commits.len(), 2);
        assert_eq!(parsed.groups.len(), 3);
        assert_eq!(parsed.lines[2].group_index, 2);
        assert_eq!(parsed.groups[2].path, "f");
    }

    #[test]
    fn corrects_last_line_without_trailing_newline() {
        let a = "1111111111111111111111111111111111111111";
        let raw = format!(
            "{a} 1 1 1\nauthor A\nauthor-mail <a@x>\nauthor-time 1\nauthor-tz +0000\ncommitter A\ncommitter-mail <a@x>\ncommitter-time 1\ncommitter-tz +0000\nsummary one\nboundary\nfilename f\n\tno newline\n"
        );
        let parsed = parse_blame_porcelain(raw.as_bytes(), "f", false).unwrap();
        assert_eq!(parsed.lines[0].eol, "");
    }

    #[test]
    fn rejects_malformed_and_truncated_output() {
        assert!(parse_blame_porcelain(b"\torphan\n", "f", true).is_err());
        assert!(parse_blame_porcelain(b"not-a-header\n", "f", true).is_err());
        let a = "1111111111111111111111111111111111111111";
        let truncated = format!("{a} 1 1 2\nauthor A\n");
        assert!(parse_blame_porcelain(truncated.as_bytes(), "f", true).is_err());
        let invalid_oid = "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz 1 1 1\n\tx\n";
        assert!(parse_blame_porcelain(invalid_oid.as_bytes(), "f", true).is_err());
        let missing_meta = format!("{a} 1 1 1\n\tx\n");
        assert!(parse_blame_porcelain(missing_meta.as_bytes(), "f", true).is_err());
    }

    #[test]
    fn parses_empty_blame() {
        let parsed = parse_blame_porcelain(b"", "empty", true).unwrap();
        assert!(parsed.lines.is_empty());
        assert!(parsed.commits.is_empty());
        assert!(parsed.groups.is_empty());
        assert_eq!(parsed.uncommitted_lines, 0);
    }
}
