use std::collections::HashSet;

use thiserror::Error;

use super::types::{
    RebasePlanEntry, RebasePlanItem, RebasePlanSubmission, RebaseTodoAction, RebaseTodoEntry,
};
use crate::error::{GitError, Result};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RebaseTodo {
    pub entries: Vec<RebaseTodoEntry>,
    /// Comment lines starting with `#` preserved so editing a plan never silently loses text.
    pub comments: Vec<String>,
}

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum TodoError {
    #[error("line {line}: unsupported rebase todo directive '{directive}'")]
    UnsupportedDirective { line: usize, directive: String },
    #[error("line {line}: unsupported rebase todo option '{option}'")]
    UnsupportedOption { line: usize, option: String },
    #[error("line {line}: missing commit ID")]
    MissingOid { line: usize },
    #[error("line {line}: invalid commit ID '{value}'")]
    InvalidOid { line: usize, value: String },
}

impl From<TodoError> for GitError {
    fn from(value: TodoError) -> Self {
        GitError::InvalidInput {
            message: value.to_string(),
        }
    }
}

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum PlanValidationError {
    #[error("the rebase plan is empty")]
    Empty,
    #[error("the rebase plan would drop all commits")]
    AllDropped,
    #[error("duplicate commit in rebase plan: {0}")]
    DuplicateCommit(String),
    #[error("unknown commit in rebase plan: {0}")]
    UnknownCommit(String),
    #[error("missing commit from rebase plan: {0}")]
    MissingCommit(String),
    #[error("the first kept commit cannot be squashed or fixed up")]
    InvalidLeadingSquash,
}

impl From<PlanValidationError> for GitError {
    fn from(value: PlanValidationError) -> Self {
        GitError::InvalidInput {
            message: value.to_string(),
        }
    }
}

fn is_valid_oid(token: &str) -> bool {
    (4..=64).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_hexdigit())
}

fn take_token<'a>(rest: &mut &'a str) -> &'a str {
    *rest = rest.trim_start_matches([' ', '\t']);
    let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
    let (token, remainder) = rest.split_at(end);
    *rest = remainder;
    token
}

fn parse_line(
    line_no: usize,
    raw: &str,
) -> std::result::Result<Option<RebaseTodoEntry>, TodoError> {
    let line = raw.trim_end_matches(['\r', '\n']);
    let trimmed = line.trim();
    if trimmed.is_empty() || line.starts_with('#') {
        return Ok(None);
    }
    if trimmed.starts_with('#') {
        // Indented comments are still comments for humans; Git ignores lines starting with #.
        return Ok(None);
    }

    let mut rest = trimmed;
    let directive = take_token(&mut rest);
    if directive.starts_with('-') {
        return Err(TodoError::UnsupportedOption {
            line: line_no,
            option: directive.to_string(),
        });
    }
    let Some(action) = RebaseTodoAction::parse(directive) else {
        return Err(TodoError::UnsupportedDirective {
            line: line_no,
            directive: directive.to_string(),
        });
    };
    let oid = take_token(&mut rest);
    if oid.is_empty() {
        return Err(TodoError::MissingOid { line: line_no });
    }
    if oid.starts_with('-') {
        return Err(TodoError::UnsupportedOption {
            line: line_no,
            option: oid.to_string(),
        });
    }
    if !is_valid_oid(oid) {
        return Err(TodoError::InvalidOid {
            line: line_no,
            value: oid.to_string(),
        });
    }
    let subject = rest.trim_start_matches([' ', '\t']).to_string();

    Ok(Some(RebaseTodoEntry {
        action,
        oid: oid.to_string(),
        subject,
    }))
}

/// Parses a Git rebase todo file (including CRLF and comment lines).
pub fn parse_todo(text: &str) -> std::result::Result<RebaseTodo, TodoError> {
    let mut entries = Vec::new();
    let mut comments = Vec::new();
    for (index, raw) in text.lines().enumerate() {
        let line_no = index + 1;
        let line = raw.trim_end_matches('\r');
        if line.starts_with('#') {
            comments.push(line.to_string());
            continue;
        }
        if line.trim().is_empty() {
            continue;
        }
        if line.trim_start().starts_with('#') {
            comments.push(line.trim_start().to_string());
            continue;
        }
        if let Some(entry) = parse_line(line_no, line)? {
            entries.push(entry);
        }
    }
    Ok(RebaseTodo { entries, comments })
}

/// Serializes entries in the given order using LF line endings, then preserves comments.
pub fn serialize_todo(todo: &RebaseTodo) -> String {
    let mut out = String::new();
    for entry in &todo.entries {
        out.push_str(entry.action.command());
        out.push(' ');
        out.push_str(&entry.oid);
        let subject = entry.subject.replace(['\r', '\n'], " ");
        let subject = subject.trim();
        if !subject.is_empty() {
            out.push(' ');
            out.push_str(subject);
        }
        out.push('\n');
    }
    if !todo.comments.is_empty() {
        if !todo.entries.is_empty() {
            out.push('\n');
        }
        for comment in &todo.comments {
            out.push_str(comment.trim_end_matches('\r'));
            out.push('\n');
        }
    }
    out
}

/// Resolves plan entries from the frontend against the original plan metadata.
pub fn plan_entries_from_submission(
    original: &[RebasePlanEntry],
    submission: &RebasePlanSubmission,
) -> std::result::Result<Vec<RebaseTodoEntry>, PlanValidationError> {
    let expected: Vec<String> = original.iter().map(|entry| entry.oid.clone()).collect();
    let items: Vec<RebaseTodoEntry> = submission
        .entries
        .iter()
        .map(|item| RebaseTodoEntry {
            action: item.action,
            oid: item.oid.clone(),
            subject: String::new(),
        })
        .collect();
    validate_plan_entries(&expected, &items)?;
    let mut entries = Vec::with_capacity(submission.entries.len());
    for item in &submission.entries {
        let source = original
            .iter()
            .find(|entry| entry.oid == item.oid)
            .ok_or_else(|| PlanValidationError::UnknownCommit(item.oid.clone()))?;
        entries.push(RebaseTodoEntry {
            action: item.action,
            oid: source.oid.clone(),
            subject: source.subject.clone(),
        });
    }
    Ok(entries)
}

/// Validates a reordered plan against the expected commits from the original range.
pub fn validate_plan_entries(
    expected_oids: &[String],
    entries: &[RebaseTodoEntry],
) -> std::result::Result<(), PlanValidationError> {
    if entries.is_empty() {
        return Err(PlanValidationError::Empty);
    }
    let expected: HashSet<&str> = expected_oids.iter().map(String::as_str).collect();
    let mut seen = HashSet::new();
    let mut kept = 0usize;
    let mut has_kept_predecessor = false;
    for entry in entries {
        if !expected.contains(entry.oid.as_str()) {
            return Err(PlanValidationError::UnknownCommit(entry.oid.clone()));
        }
        if !seen.insert(entry.oid.as_str()) {
            return Err(PlanValidationError::DuplicateCommit(entry.oid.clone()));
        }
        if entry.action.is_drop() {
            continue;
        }
        if entry.action.is_squash_like() && !has_kept_predecessor {
            return Err(PlanValidationError::InvalidLeadingSquash);
        }
        has_kept_predecessor = true;
        kept += 1;
    }
    if kept == 0 {
        return Err(PlanValidationError::AllDropped);
    }
    for oid in expected_oids {
        if !seen.contains(oid.as_str()) {
            return Err(PlanValidationError::MissingCommit(oid.clone()));
        }
    }
    Ok(())
}

/// Convenience validation for plan entries carrying UI metadata.
pub fn validate_plan(entries: &[RebasePlanEntry]) -> std::result::Result<(), PlanValidationError> {
    let expected: Vec<String> = entries.iter().map(|entry| entry.oid.clone()).collect();
    let todo_entries: Vec<RebaseTodoEntry> = entries
        .iter()
        .map(|entry| RebaseTodoEntry {
            action: entry.action,
            oid: entry.oid.clone(),
            subject: entry.subject.clone(),
        })
        .collect();
    validate_plan_entries(&expected, &todo_entries)
}

/// Maps a validated submission back into plan entries with metadata attached.
pub fn apply_submission_to_plan(
    original: &[RebasePlanEntry],
    submission: &RebasePlanSubmission,
) -> Result<Vec<RebasePlanEntry>> {
    let todo_entries = plan_entries_from_submission(original, submission)?;
    Ok(todo_entries
        .into_iter()
        .map(|entry| {
            let source = original
                .iter()
                .find(|item| item.oid == entry.oid)
                .expect("validated commit exists");
            RebasePlanEntry {
                oid: entry.oid,
                short_oid: source.short_oid.clone(),
                subject: entry.subject,
                action: entry.action,
            }
        })
        .collect())
}

/// Validates a plan item list without metadata (used by tests and frontend parity helpers).
pub fn validate_plan_items(
    expected_oids: &[String],
    items: &[RebasePlanItem],
) -> std::result::Result<(), PlanValidationError> {
    let entries: Vec<RebaseTodoEntry> = items
        .iter()
        .map(|item| RebaseTodoEntry {
            action: item.action,
            oid: item.oid.clone(),
            subject: String::new(),
        })
        .collect();
    validate_plan_entries(expected_oids, &entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn todo(text: &str) -> RebaseTodo {
        parse_todo(text).expect("parse todo")
    }

    #[test]
    fn parses_all_six_actions_aliases_and_comments() {
        let parsed = todo(concat!(
            "# comment line\r\n",
            "pick aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa first commit\r\n",
            "reword bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb second commit\r\n",
            "e cccccccccccccccccccccccccccccccccccccccc third commit\r\n",
            "squash dddddddddddddddddddddddddddddddddddddddd fourth commit\r\n",
            "f eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee fifth commit\r\n",
            "\r\n",
            "d ffffffffffffffffffffffffffffffffffffffff sixth commit\r\n",
        ));
        assert_eq!(parsed.comments, vec!["# comment line"]);
        assert_eq!(parsed.entries.len(), 6);
        let actions: Vec<_> = parsed.entries.iter().map(|e| e.action).collect();
        assert_eq!(
            actions,
            vec![
                RebaseTodoAction::Pick,
                RebaseTodoAction::Reword,
                RebaseTodoAction::Edit,
                RebaseTodoAction::Squash,
                RebaseTodoAction::Fixup,
                RebaseTodoAction::Drop,
            ]
        );
        assert_eq!(parsed.entries[0].subject, "first commit");
        assert_eq!(parsed.entries[5].oid, "f".repeat(40));
    }

    #[test]
    fn preserves_commit_subjects_and_comment_blocks_on_serialization() {
        let parsed = todo(concat!(
            "pick abcdef1 fix \"quotes\" 中文 issue #42\n",
            "# Rebase 1111111..2222222\n",
            "# keep this note\n",
        ));
        let text = serialize_todo(&parsed);
        assert!(text.contains("pick abcdef1 fix \"quotes\" 中文 issue #42\n"));
        assert!(text.contains("# Rebase 1111111..2222222\n"));
        assert!(text.contains("# keep this note\n"));
        let reparsed = parse_todo(&text).unwrap();
        assert_eq!(reparsed.entries, parsed.entries);
        assert_eq!(reparsed.comments, parsed.comments);
    }

    #[test]
    fn rejects_unsupported_directives_and_options_instead_of_dropping_them() {
        for (line, needle) in [
            ("exec echo hi", "exec"),
            ("break", "break"),
            ("label base", "label"),
            ("reset base", "reset"),
            ("merge -C abc base", "merge"),
            ("update-ref refs/heads/x abc", "update-ref"),
            ("noop", "noop"),
            ("unknown abcdef1 subject", "unknown"),
        ] {
            let err = parse_todo(&format!("{line}\n")).unwrap_err();
            assert!(
                matches!(err, TodoError::UnsupportedDirective { .. }),
                "{line}: {err:?}"
            );
            assert!(err.to_string().contains(needle));
        }
        let err = parse_todo("fixup -C abcdef1 subject\n").unwrap_err();
        assert!(matches!(err, TodoError::UnsupportedOption { .. }));
        let err = parse_todo("fixup -c abcdef1 subject\n").unwrap_err();
        assert!(matches!(err, TodoError::UnsupportedOption { .. }));
    }

    #[test]
    fn rejects_missing_and_invalid_oids() {
        assert!(matches!(
            parse_todo("pick\n").unwrap_err(),
            TodoError::MissingOid { line: 1 }
        ));
        for value in ["xyz123", "12", "abc def", "0".repeat(65).as_str()] {
            let err = parse_todo(&format!("pick {value}\n")).unwrap_err();
            assert!(
                matches!(err, TodoError::InvalidOid { .. }),
                "{value}: {err:?}"
            );
        }
        // 64 character SHA-256 object IDs are accepted.
        assert!(parse_todo(&format!("pick {}\n", "a".repeat(64))).is_ok());
    }

    #[test]
    fn rejects_empty_null_and_unknown_plan_entries() {
        assert_eq!(
            validate_plan_entries(&["a".into()], &[]),
            Err(PlanValidationError::Empty)
        );

        let entries = vec![RebaseTodoEntry {
            action: RebaseTodoAction::Pick,
            oid: "a".into(),
            subject: String::new(),
        }];
        assert_eq!(
            validate_plan_entries(&["a".into(), "b".into()], &entries),
            Err(PlanValidationError::MissingCommit("b".into()))
        );
        assert_eq!(
            validate_plan_entries(&["a".into()], &[]),
            Err(PlanValidationError::Empty)
        );
        let duplicate = vec![entries[0].clone(), entries[0].clone()];
        assert_eq!(
            validate_plan_entries(&["a".into()], &duplicate),
            Err(PlanValidationError::DuplicateCommit("a".into()))
        );
        let foreign = vec![RebaseTodoEntry {
            action: RebaseTodoAction::Pick,
            oid: "zzz".into(),
            subject: String::new(),
        }];
        assert_eq!(
            validate_plan_entries(&["a".into()], &foreign),
            Err(PlanValidationError::UnknownCommit("zzz".into()))
        );
    }

    #[test]
    fn validates_first_non_drop_action_and_all_drop_protection() {
        let oids = vec!["a".to_string(), "b".to_string(), "c".to_string()];
        let mut entries = vec![
            RebaseTodoEntry {
                action: RebaseTodoAction::Drop,
                oid: "a".into(),
                subject: String::new(),
            },
            RebaseTodoEntry {
                action: RebaseTodoAction::Squash,
                oid: "b".into(),
                subject: String::new(),
            },
            RebaseTodoEntry {
                action: RebaseTodoAction::Pick,
                oid: "c".into(),
                subject: String::new(),
            },
        ];
        assert_eq!(
            validate_plan_entries(&oids, &entries),
            Err(PlanValidationError::InvalidLeadingSquash)
        );
        entries[1].action = RebaseTodoAction::Fixup;
        assert_eq!(
            validate_plan_entries(&oids, &entries),
            Err(PlanValidationError::InvalidLeadingSquash)
        );
        // A leading pick enables later squash/fixup even if an earlier entry is dropped.
        entries[1].action = RebaseTodoAction::Pick;
        entries[2].action = RebaseTodoAction::Fixup;
        assert!(validate_plan_entries(&oids, &entries).is_ok());

        for entry in &mut entries {
            entry.action = RebaseTodoAction::Drop;
        }
        assert_eq!(
            validate_plan_entries(&oids, &entries),
            Err(PlanValidationError::AllDropped)
        );
    }

    #[test]
    fn builds_submission_entries_with_original_metadata() {
        let original = vec![
            RebasePlanEntry {
                oid: "a".repeat(40),
                short_oid: "aaaaaaa".into(),
                subject: "first".into(),
                action: RebaseTodoAction::Pick,
            },
            RebasePlanEntry {
                oid: "b".repeat(40),
                short_oid: "bbbbbbb".into(),
                subject: "second".into(),
                action: RebaseTodoAction::Pick,
            },
        ];
        let submission = RebasePlanSubmission {
            entries: vec![
                RebasePlanItem {
                    oid: "b".repeat(40),
                    action: RebaseTodoAction::Reword,
                },
                RebasePlanItem {
                    oid: "a".repeat(40),
                    action: RebaseTodoAction::Pick,
                },
            ],
        };
        let entries = plan_entries_from_submission(&original, &submission).unwrap();
        assert_eq!(entries[0].oid, "b".repeat(40));
        assert_eq!(entries[0].action, RebaseTodoAction::Reword);
        assert_eq!(entries[0].subject, "second");
        let serialized = serialize_todo(&RebaseTodo {
            entries,
            comments: vec![],
        });
        assert!(serialized.starts_with(&format!("reword {} second\n", "b".repeat(40))));
        assert!(serialized.contains(&format!("pick {} first\n", "a".repeat(40))));
    }
}
