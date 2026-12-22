use crate::error::{GitError, Result};
use crate::history::types::FileHistoryEntry;
use crate::types::FileChangeKind;

const MAX_LOG_TOKEN_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone)]
struct RawRecord {
    status: FileChangeKind,
    path: String,
    orig_path: Option<String>,
    additions: Option<u32>,
    deletions: Option<u32>,
    is_binary: bool,
    has_stats: bool,
}

#[derive(Debug, Clone)]
struct CommitBuilder {
    oid: String,
    author_name: String,
    author_email: String,
    author_time: i64,
    commit_time: i64,
    parents_raw: String,
    subject: String,
    records: Vec<RawRecord>,
}

impl CommitBuilder {
    fn new(oid: String) -> Self {
        Self {
            oid,
            author_name: String::new(),
            author_email: String::new(),
            author_time: 0,
            commit_time: 0,
            parents_raw: String::new(),
            subject: String::new(),
            records: Vec::new(),
        }
    }
}

#[derive(Debug)]
enum ParseState {
    NeedCommit,
    Meta {
        next_field: usize,
    },
    DiffOrNext,
    RawPath {
        record_index: usize,
        remaining: usize,
        expect_orig: bool,
        pending: Option<String>,
    },
    NumstatPath {
        record_index: usize,
        remaining: usize,
        expect_orig: bool,
        pending: Option<String>,
    },
}

fn invalid(message: impl Into<String>) -> GitError {
    GitError::InvalidInput {
        message: message.into(),
    }
}

fn parse_oid_bytes(bytes: &[u8]) -> Result<String> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| invalid("File history contains a non-UTF-8 commit id."))?;
    if (text.len() != 40 && text.len() != 64) || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(invalid(format!(
            "Malformed commit id in file history: {text}"
        )));
    }
    Ok(text.to_ascii_lowercase())
}

fn parse_path_bytes(bytes: &[u8]) -> Result<String> {
    std::str::from_utf8(bytes)
        .map_err(|_| invalid("File history contains a filename that is not valid UTF-8."))
        .map(str::to_string)
}

fn parse_i64_text(bytes: &[u8], field: &str) -> Result<i64> {
    std::str::from_utf8(bytes)
        .map_err(|_| invalid(format!("Malformed {field} in file history.")))?
        .trim()
        .parse::<i64>()
        .map_err(|_| invalid(format!("Malformed {field} in file history.")))
}

fn map_status_code(code: &str) -> FileChangeKind {
    match code.as_bytes().first().copied().unwrap_or(b'M') {
        b'A' => FileChangeKind::Added,
        b'D' => FileChangeKind::Deleted,
        b'R' => FileChangeKind::Renamed,
        b'C' => FileChangeKind::Copied,
        b'T' => FileChangeKind::TypeChanged,
        b'M' => FileChangeKind::Modified,
        b'U' => FileChangeKind::Modified,
        _ => FileChangeKind::Modified,
    }
}

fn parse_raw_record(token: &[u8]) -> Result<(FileChangeKind, usize)> {
    let text = std::str::from_utf8(token)
        .map_err(|_| invalid("File history contains a non-UTF-8 raw diff header."))?;
    let text = text.trim_start_matches('\n');
    let text = text.trim_start_matches(':');
    let parts: Vec<&str> = text.split_whitespace().collect();
    if parts.len() < 5 {
        return Err(invalid(format!(
            "Malformed raw diff header in file history: {text}"
        )));
    }
    let status = parts.last().copied().unwrap_or("M");
    let kind = map_status_code(status);
    let paths = if matches!(kind, FileChangeKind::Renamed | FileChangeKind::Copied) {
        2
    } else {
        1
    };
    Ok((kind, paths))
}

struct NumstatToken {
    additions: Option<u32>,
    deletions: Option<u32>,
    inline_path: Option<String>,
    path_tokens: usize,
}

fn parse_numstat_token(token: &[u8]) -> Result<NumstatToken> {
    let text = std::str::from_utf8(token)
        .map_err(|_| invalid("File history contains non-UTF-8 numstat output."))?;
    let text = text.trim_start_matches('\n');
    let mut parts = text.splitn(3, '\t');
    let add_s = parts
        .next()
        .ok_or_else(|| invalid("Malformed numstat line in file history."))?;
    let del_s = parts
        .next()
        .ok_or_else(|| invalid("Malformed numstat line in file history."))?;
    let rest = parts
        .next()
        .ok_or_else(|| invalid("Malformed numstat line in file history."))?;
    let is_binary = add_s == "-" && del_s == "-";
    let additions = if is_binary {
        None
    } else {
        Some(
            add_s
                .parse::<u32>()
                .map_err(|_| invalid("Malformed numstat additions in file history."))?,
        )
    };
    let deletions = if is_binary {
        None
    } else {
        Some(
            del_s
                .parse::<u32>()
                .map_err(|_| invalid("Malformed numstat deletions in file history."))?,
        )
    };
    if rest.is_empty() {
        // Rename/copy numstat: the old and new paths follow as separate NUL tokens.
        Ok(NumstatToken {
            additions,
            deletions,
            inline_path: None,
            path_tokens: 2,
        })
    } else {
        Ok(NumstatToken {
            additions,
            deletions,
            inline_path: Some(rest.to_string()),
            path_tokens: 0,
        })
    }
}

/// Incremental parser for the NUL-separated `git log --follow --raw --numstat -z`
/// format used by Tine file history sessions.
pub struct FileHistoryStreamParser {
    tracked_path: String,
    token_buf: Vec<u8>,
    state: ParseState,
    current: Option<CommitBuilder>,
}

impl FileHistoryStreamParser {
    pub fn new(initial_path: impl Into<String>) -> Self {
        Self {
            tracked_path: initial_path.into(),
            token_buf: Vec::new(),
            state: ParseState::NeedCommit,
            current: None,
        }
    }

    /// Feeds an arbitrary stdout chunk. Complete entries are appended to `out`.
    pub fn push_bytes(&mut self, bytes: &[u8], out: &mut Vec<FileHistoryEntry>) -> Result<()> {
        self.token_buf.extend_from_slice(bytes);
        loop {
            let Some(pos) = self.token_buf.iter().position(|&b| b == 0) else {
                if self.token_buf.len() > MAX_LOG_TOKEN_BYTES {
                    return Err(invalid(
                        "File history output token exceeded the safety limit.",
                    ));
                }
                break;
            };
            if pos > MAX_LOG_TOKEN_BYTES {
                return Err(invalid(
                    "File history output token exceeded the safety limit.",
                ));
            }
            let token: Vec<u8> = self.token_buf.drain(..=pos).collect();
            let token = &token[..token.len() - 1];
            if let Some(entry) = self.push_token(token)? {
                out.push(entry);
            }
        }
        Ok(())
    }

    /// Finalizes the last buffered commit at EOF. An incomplete trailing token or
    /// incomplete record is rejected as truncated output.
    pub fn finish(&mut self) -> Result<Option<FileHistoryEntry>> {
        if !self.token_buf.is_empty() {
            return Err(invalid("File history output ended with a truncated token."));
        }
        if !matches!(self.state, ParseState::DiffOrNext | ParseState::NeedCommit) {
            return Err(invalid(
                "File history output ended in the middle of a commit record.",
            ));
        }
        Ok(self.current.take().map(|builder| self.finalize(builder)))
    }

    fn start_commit(&mut self, marker_token: &[u8]) -> Result<Option<FileHistoryEntry>> {
        let oid_bytes = marker_token
            .strip_prefix(&[0x1e])
            .ok_or_else(|| invalid("Malformed file history commit marker."))?;
        let oid = parse_oid_bytes(oid_bytes)?;
        let previous = self.current.take().map(|builder| self.finalize(builder));
        self.current = Some(CommitBuilder::new(oid));
        self.state = ParseState::Meta { next_field: 0 };
        Ok(previous)
    }

    fn push_token(&mut self, token: &[u8]) -> Result<Option<FileHistoryEntry>> {
        // Only a record boundary can introduce the next commit. Subjects
        // and NUL-delimited file names may themselves begin with 0x1e.
        if token.starts_with(&[0x1e])
            && matches!(self.state, ParseState::NeedCommit | ParseState::DiffOrNext)
        {
            return self.start_commit(token);
        }

        match std::mem::replace(&mut self.state, ParseState::NeedCommit) {
            ParseState::NeedCommit => Err(invalid(
                "File history output does not start with a commit record.",
            )),
            ParseState::Meta { next_field } => {
                let Some(builder) = self.current.as_mut() else {
                    return Err(invalid("File history metadata without a commit."));
                };
                match next_field {
                    0 => {
                        builder.author_name = String::from_utf8_lossy(token).into_owned();
                    }
                    1 => {
                        builder.author_email = String::from_utf8_lossy(token).into_owned();
                    }
                    2 => builder.author_time = parse_i64_text(token, "author time")?,
                    3 => builder.commit_time = parse_i64_text(token, "commit time")?,
                    4 => builder.parents_raw = String::from_utf8_lossy(token).into_owned(),
                    5 => {
                        builder.subject = String::from_utf8_lossy(token).into_owned();
                        self.state = ParseState::DiffOrNext;
                        return Ok(None);
                    }
                    _ => return Err(invalid("Malformed file history metadata state.")),
                }
                self.state = ParseState::Meta {
                    next_field: next_field + 1,
                };
                Ok(None)
            }
            ParseState::DiffOrNext => {
                let trimmed = token.strip_prefix(b"\n").unwrap_or(token);
                if trimmed.starts_with(b":") {
                    let (kind, path_count) = parse_raw_record(token)?;
                    let Some(builder) = self.current.as_mut() else {
                        return Err(invalid("File history diff without a commit."));
                    };
                    let record_index = builder.records.len();
                    builder.records.push(RawRecord {
                        status: kind,
                        path: String::new(),
                        orig_path: None,
                        additions: None,
                        deletions: None,
                        is_binary: false,
                        has_stats: false,
                    });
                    self.state = ParseState::RawPath {
                        record_index,
                        remaining: path_count,
                        expect_orig: matches!(
                            kind,
                            FileChangeKind::Renamed | FileChangeKind::Copied
                        ),
                        pending: None,
                    };
                } else {
                    let NumstatToken {
                        additions,
                        deletions,
                        inline_path,
                        path_tokens: path_count,
                    } = parse_numstat_token(token)?;
                    let Some(builder) = self.current.as_mut() else {
                        return Err(invalid("File history numstat without a commit."));
                    };
                    let record_index =
                        find_matching_record(builder, inline_path.as_deref()).unwrap_or(0);
                    if builder.records.is_empty() {
                        builder.records.push(RawRecord {
                            status: FileChangeKind::Modified,
                            path: inline_path.clone().unwrap_or_default(),
                            orig_path: None,
                            additions: None,
                            deletions: None,
                            is_binary: false,
                            has_stats: false,
                        });
                    } else {
                        let rec = &mut builder.records[record_index];
                        rec.additions = additions;
                        rec.deletions = deletions;
                        rec.is_binary = additions.is_none() && deletions.is_none();
                        rec.has_stats = true;
                        if rec.path.is_empty()
                            && let Some(path) = inline_path.clone()
                        {
                            rec.path = path;
                        }
                    }
                    if path_count > 0 {
                        self.state = ParseState::NumstatPath {
                            record_index,
                            remaining: path_count,
                            expect_orig: true,
                            pending: None,
                        };
                    } else {
                        self.state = ParseState::DiffOrNext;
                    }
                }
                Ok(None)
            }
            ParseState::RawPath {
                record_index,
                remaining,
                expect_orig,
                pending,
            } => {
                let path = parse_path_bytes(token)?;
                let Some(builder) = self.current.as_mut() else {
                    return Err(invalid("File history path without a commit."));
                };
                let Some(record) = builder.records.get_mut(record_index) else {
                    return Err(invalid("File history path without a diff record."));
                };
                let (new_state, finished) =
                    consume_record_path(record, path, remaining, expect_orig, pending)?;
                self.state = match new_state {
                    RecordPathStep::More {
                        remaining,
                        expect_orig,
                        pending,
                    } => ParseState::RawPath {
                        record_index,
                        remaining,
                        expect_orig,
                        pending,
                    },
                    RecordPathStep::Done => ParseState::DiffOrNext,
                };
                let _ = finished;
                Ok(None)
            }
            ParseState::NumstatPath {
                record_index,
                remaining,
                expect_orig,
                pending,
            } => {
                let path = parse_path_bytes(token)?;
                let Some(builder) = self.current.as_mut() else {
                    return Err(invalid("File history numstat path without a commit."));
                };
                let Some(record) = builder.records.get_mut(record_index) else {
                    return Err(invalid("File history numstat path without a diff record."));
                };
                let (new_state, _) =
                    consume_record_path(record, path, remaining, expect_orig, pending)?;
                self.state = match new_state {
                    RecordPathStep::More {
                        remaining,
                        expect_orig,
                        pending,
                    } => ParseState::NumstatPath {
                        record_index,
                        remaining,
                        expect_orig,
                        pending,
                    },
                    RecordPathStep::Done => ParseState::DiffOrNext,
                };
                Ok(None)
            }
        }
    }

    fn finalize(&mut self, builder: CommitBuilder) -> FileHistoryEntry {
        let mut record = select_record(&builder.records, &self.tracked_path);
        let mut path = self.tracked_path.clone();
        let mut orig_path = None;
        let mut status = FileChangeKind::Modified;
        let mut is_binary = false;
        let mut additions = None;
        let mut deletions = None;
        let mut file_exists = true;
        if let Some(rec) = record.take() {
            status = rec.status;
            path = rec.path;
            orig_path = rec.orig_path;
            is_binary = rec.is_binary;
            additions = rec.additions;
            deletions = rec.deletions;
            if status == FileChangeKind::Deleted {
                file_exists = false;
            }
            self.tracked_path =
                if matches!(status, FileChangeKind::Renamed | FileChangeKind::Copied)
                    && orig_path.is_some()
                {
                    orig_path.clone().unwrap_or_else(|| path.clone())
                } else {
                    path.clone()
                };
        }
        let short_oid = builder.oid[..builder.oid.len().min(7)].to_string();
        let parents = builder
            .parents_raw
            .split_whitespace()
            .filter(|p| !p.is_empty())
            .map(str::to_string)
            .collect();
        FileHistoryEntry {
            oid: builder.oid,
            short_oid,
            parents,
            author_name: builder.author_name,
            author_email: builder.author_email,
            author_time: builder.author_time,
            commit_time: builder.commit_time,
            subject: builder.subject,
            path,
            orig_path,
            status,
            additions,
            deletions,
            is_binary,
            file_exists,
        }
    }
}

enum RecordPathStep {
    More {
        remaining: usize,
        expect_orig: bool,
        pending: Option<String>,
    },
    Done,
}

fn consume_record_path(
    record: &mut RawRecord,
    path: String,
    remaining: usize,
    expect_orig: bool,
    pending: Option<String>,
) -> Result<(RecordPathStep, bool)> {
    if remaining == 0 {
        return Err(invalid("File history received too many path tokens."));
    }
    if expect_orig && remaining == 2 {
        return Ok((
            RecordPathStep::More {
                remaining: remaining - 1,
                expect_orig: true,
                pending: Some(path),
            },
            false,
        ));
    }
    if expect_orig && remaining == 1 {
        record.orig_path = pending;
        record.path = path;
    } else if pending.is_some() {
        let _ = pending;
        return Err(invalid("Malformed file history path sequence."));
    } else {
        record.path = path;
    }
    if remaining == 1 {
        Ok((RecordPathStep::Done, true))
    } else {
        Ok((
            RecordPathStep::More {
                remaining: remaining - 1,
                expect_orig,
                pending: record.orig_path.clone(),
            },
            false,
        ))
    }
}

fn find_matching_record(builder: &CommitBuilder, path: Option<&str>) -> Option<usize> {
    let path = path?;
    builder
        .records
        .iter()
        .position(|record| record.path == path || record.orig_path.as_deref() == Some(path))
        .or_else(|| builder.records.iter().position(|r| r.path.is_empty()))
}

fn select_record(records: &[RawRecord], tracked_path: &str) -> Option<RawRecord> {
    records
        .iter()
        .find(|record| record.path == tracked_path)
        .or_else(|| {
            records.iter().find(|record| {
                record.orig_path.as_deref() == Some(tracked_path) || record.path.is_empty()
            })
        })
        .or_else(|| records.first())
        .cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn push_commit_tokens(
        parser: &mut FileHistoryStreamParser,
        oid: &str,
        subject: &str,
        parents: &str,
        diff_tokens: &[&[u8]],
    ) -> Vec<FileHistoryEntry> {
        let mut out = Vec::new();
        let mut tokens: Vec<Vec<u8>> = vec![
            format!("\x1e{oid}").into_bytes(),
            b"Alice".to_vec(),
            b"alice@example.com".to_vec(),
            b"100".to_vec(),
            b"200".to_vec(),
            parents.as_bytes().to_vec(),
            subject.as_bytes().to_vec(),
        ];
        tokens.extend(diff_tokens.iter().map(|t| t.to_vec()));
        for mut token in tokens {
            token.push(0);
            parser.push_bytes(&token, &mut out).unwrap();
        }
        out
    }

    #[test]
    fn parses_commits_renames_and_stats_across_chunks() {
        let mut parser = FileHistoryStreamParser::new("new.txt");
        let mut out = Vec::new();
        let diff: &[&[u8]] = &[
            b"\n:100644 100644 aaa bbb R075",
            b"old.txt",
            b"new.txt",
            b"1\t2\t",
            b"old.txt",
            b"new.txt",
        ];
        let tokens: Vec<Vec<u8>> = vec![
            b"\x1e1111111111111111111111111111111111111111".to_vec(),
            b"Alice".to_vec(),
            b"alice@example.com".to_vec(),
            b"100".to_vec(),
            b"200".to_vec(),
            b"2222222222222222222222222222222222222222".to_vec(),
            b"rename and edit".to_vec(),
        ]
        .into_iter()
        .chain(diff.iter().map(|t| t.to_vec()))
        .chain([
            b"\x1e2222222222222222222222222222222222222222".to_vec(),
            b"Bob".to_vec(),
            b"bob@example.com".to_vec(),
            b"50".to_vec(),
            b"60".to_vec(),
            b"".to_vec(),
            b"initial".to_vec(),
            b"\n:000000 100644 000 aaa A".to_vec(),
            b"old.txt".to_vec(),
            b"3\t0\told.txt".to_vec(),
        ])
        .collect();

        // Feed every token in two-byte chunks to exercise incremental tokenization.
        for token in &tokens {
            let mut data = token.clone();
            data.push(0);
            for chunk in data.chunks(2) {
                parser.push_bytes(chunk, &mut out).unwrap();
            }
        }
        let last = parser.finish().unwrap();
        if let Some(entry) = last {
            out.push(entry);
        }
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].subject, "rename and edit");
        assert_eq!(out[0].status, FileChangeKind::Renamed);
        assert_eq!(out[0].path, "new.txt");
        assert_eq!(out[0].orig_path.as_deref(), Some("old.txt"));
        assert_eq!(out[0].additions, Some(1));
        assert_eq!(out[0].deletions, Some(2));
        assert_eq!(out[1].path, "old.txt");
        assert_eq!(out[1].status, FileChangeKind::Added);
        assert_eq!(out[1].additions, Some(3));
    }

    #[test]
    fn handles_deletion_and_recreation_without_mixing_paths() {
        let mut parser = FileHistoryStreamParser::new("f.txt");
        let mut all = Vec::new();
        let mut out = push_commit_tokens(
            &mut parser,
            "1111111111111111111111111111111111111111",
            "recreate",
            "2222222222222222222222222222222222222222",
            &[b"\n:000000 100644 000 aaa A", b"f.txt", b"1\t0\tf.txt"],
        );
        all.append(&mut out);
        let mut out = push_commit_tokens(
            &mut parser,
            "2222222222222222222222222222222222222222",
            "delete",
            "3333333333333333333333333333333333333333",
            &[b"\n:100644 000000 aaa 000 D", b"f.txt", b"0\t1\tf.txt"],
        );
        all.append(&mut out);
        let mut out = push_commit_tokens(
            &mut parser,
            "3333333333333333333333333333333333333333",
            "add",
            "",
            &[b"\n:000000 100644 000 aaa A", b"f.txt", b"1\t0\tf.txt"],
        );
        all.append(&mut out);
        if let Some(entry) = parser.finish().unwrap() {
            all.push(entry);
        }
        assert_eq!(all.len(), 3);
        assert!(all[0].file_exists);
        assert!(!all[1].file_exists);
        assert_eq!(all[1].status, FileChangeKind::Deleted);
        assert_eq!(all[2].status, FileChangeKind::Added);
    }

    #[test]
    fn rejects_invalid_utf8_paths_binary_names_and_truncated_output() {
        let mut parser = FileHistoryStreamParser::new("f");
        let mut out = Vec::new();
        let mut bad = b"\x1e1111111111111111111111111111111111111111\0Alice\0a@x\0 1 \0 1 \0\0s\0\n:000000 100644 000 aaa A\0".to_vec();
        bad.extend_from_slice(&[0xff, 0xfe, 0]);
        assert!(parser.push_bytes(&bad, &mut out).is_err());

        let mut parser = FileHistoryStreamParser::new("f");
        let mut out = Vec::new();
        parser
            .push_bytes(b"\x1e1111111111111111111111111111111111111111\0", &mut out)
            .unwrap();
        assert!(parser.finish().is_err());

        let mut parser = FileHistoryStreamParser::new("f");
        let mut out = Vec::new();
        assert!(parser.push_bytes(b"garbage\0", &mut out).is_err());
    }

    #[test]
    fn handles_empty_files_and_commits_without_diff_records() {
        let mut parser = FileHistoryStreamParser::new("empty.txt");
        let mut out = push_commit_tokens(
            &mut parser,
            "1111111111111111111111111111111111111111",
            "empty file",
            "",
            &[
                b"\n:000000 100644 000 e69de29 A",
                b"empty.txt",
                b"0\t0\tempty.txt",
            ],
        );
        if let Some(entry) = parser.finish().unwrap() {
            out.push(entry);
        }
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].status, FileChangeKind::Added);
        assert_eq!(out[0].path, "empty.txt");
        assert_eq!(out[0].additions, Some(0));
        assert_eq!(out[0].deletions, Some(0));

        let mut parser = FileHistoryStreamParser::new("fallback.txt");
        let mut entries = push_commit_tokens(
            &mut parser,
            "2222222222222222222222222222222222222222",
            "no diff record",
            "",
            &[],
        );
        if let Some(entry) = parser.finish().unwrap() {
            entries.push(entry);
        }
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].path, "fallback.txt");
        assert_eq!(entries[0].status, FileChangeKind::Modified);
        assert!(entries[0].file_exists);
    }

    #[test]
    fn handles_filenames_with_spaces_unicode_tabs_and_newlines() {
        let mut parser = FileHistoryStreamParser::new("语 文\t名\n字.txt");
        let mut out = vec![];
        let mut tokens: Vec<Vec<u8>> = vec![
            b"\x1e1111111111111111111111111111111111111111".to_vec(),
            b"A\tuthor".to_vec(),
            b"a@example.com".to_vec(),
            b"1".to_vec(),
            b"1".to_vec(),
            b"".to_vec(),
            b"subject\twith tab".to_vec(),
            b"\n:000000 100644 000 aaa A".to_vec(),
        ];
        tokens.push("语 文\t名\n字.txt".as_bytes().to_vec());
        tokens.push("1\t0\t语 文\t名\n字.txt".as_bytes().to_vec());
        for mut token in tokens {
            token.push(0);
            parser.push_bytes(&token, &mut out).unwrap();
        }
        if let Some(entry) = parser.finish().unwrap() {
            out.push(entry);
        }
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].path, "语 文\t名\n字.txt");
        assert_eq!(out[0].author_name, "A\tuthor");
        assert_eq!(out[0].subject, "subject\twith tab");
    }
}
