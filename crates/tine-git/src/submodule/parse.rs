use std::collections::{BTreeMap, BTreeSet};

/// One parsed `[submodule "<name>"]` configuration entry.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SubmoduleConfigEntry {
    pub name: String,
    pub path: Option<String>,
    pub url: Option<String>,
    pub branch: Option<String>,
    pub update: Option<String>,
    pub active: Option<bool>,
    pub ignore: Option<String>,
    pub has_invalid_utf8: bool,
}

/// Output of parsing `git config --null --list` (either `.gitmodules` or local `.git/config`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ParsedSubmoduleConfigs {
    pub entries: BTreeMap<String, SubmoduleConfigEntry>,
    pub has_invalid_utf8: bool,
    pub remotes: BTreeMap<String, String>,
    pub push_remotes: BTreeMap<String, String>,
}

/// Parses NUL-delimited Git config output (`git config --null --list`).
/// Handles names containing dots, spaces, Unicode, and newlines in values.
pub fn parse_git_config_null_list(bytes: &[u8]) -> ParsedSubmoduleConfigs {
    let mut parsed = ParsedSubmoduleConfigs::default();
    if bytes.is_empty() {
        return parsed;
    }
    for raw_record in bytes.split(|&b| b == 0) {
        if raw_record.is_empty() {
            continue;
        }
        let (raw_key, raw_val) = match raw_record.iter().position(|&b| b == b'\n') {
            Some(pos) => (&raw_record[..pos], Some(&raw_record[pos + 1..])),
            None => (raw_record, None),
        };
        let key_utf8 = std::str::from_utf8(raw_key);
        let key_invalid = key_utf8.is_err();
        let key = key_utf8
            .map(str::to_string)
            .unwrap_or_else(|_| String::from_utf8_lossy(raw_key).into_owned());
        let val_utf8 = raw_val.map(std::str::from_utf8);
        let val_invalid = val_utf8.as_ref().is_some_and(Result::is_err);
        let value = raw_val.map(|raw| {
            std::str::from_utf8(raw)
                .map(str::to_string)
                .unwrap_or_else(|_| String::from_utf8_lossy(raw).into_owned())
        });

        if key_invalid || val_invalid {
            parsed.has_invalid_utf8 = true;
        }

        if let Some(rest) = key.strip_prefix("submodule.")
            && let Some((name, field)) = rest.rsplit_once('.')
            && !name.is_empty()
        {
            let entry =
                parsed
                    .entries
                    .entry(name.to_string())
                    .or_insert_with(|| SubmoduleConfigEntry {
                        name: name.to_string(),
                        ..Default::default()
                    });
            if key_invalid || val_invalid {
                entry.has_invalid_utf8 = true;
            }
            let field_lower = field.to_ascii_lowercase();
            match field_lower.as_str() {
                "path" => entry.path = value,
                "url" => entry.url = value,
                "branch" => entry.branch = value,
                "update" => entry.update = value,
                "ignore" => entry.ignore = value,
                "active" => {
                    entry.active = value.as_deref().and_then(|v| {
                        match v.trim().to_ascii_lowercase().as_str() {
                            "true" | "yes" | "on" | "1" => Some(true),
                            "false" | "no" | "off" | "0" => Some(false),
                            _ => None,
                        }
                    });
                }
                _ => {}
            }
            continue;
        }

        if let Some(rest) = key.strip_prefix("remote.")
            && let Some((remote_name, field)) = rest.rsplit_once('.')
            && !remote_name.is_empty()
            && let Some(val) = value
        {
            match field.to_ascii_lowercase().as_str() {
                "url" => {
                    parsed.remotes.insert(remote_name.to_string(), val);
                }
                "pushurl" => {
                    parsed.push_remotes.insert(remote_name.to_string(), val);
                }
                _ => {}
            }
        }
    }
    parsed
}

/// One gitlink entry extracted from `git ls-files --stage -z`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct IndexGitlinkEntry {
    pub path: String,
    /// Stage 0 OID when not conflicted.
    pub stage0_oid: Option<String>,
    pub stage1_oid: Option<String>,
    pub stage2_oid: Option<String>,
    pub stage3_oid: Option<String>,
    pub conflicted: bool,
    pub has_invalid_utf8: bool,
}

/// Parses `git ls-files --stage -z` and returns all gitlink (`160000`) entries keyed by path.
/// Also tracks unmerged non-gitlink conflicts (e.g. `.gitmodules`) via `conflicted_paths`.
pub fn parse_ls_files_stage_z(
    bytes: &[u8],
) -> (BTreeMap<String, IndexGitlinkEntry>, BTreeSet<String>) {
    let mut gitlinks: BTreeMap<String, IndexGitlinkEntry> = BTreeMap::new();
    let mut conflicted_paths = BTreeSet::new();
    for raw_record in bytes.split(|&b| b == 0) {
        if raw_record.is_empty() {
            continue;
        }
        let Some(tab_pos) = raw_record.iter().position(|&b| b == b'\t') else {
            continue;
        };
        let meta = String::from_utf8_lossy(&raw_record[..tab_pos]);
        let mut parts = meta.split_whitespace();
        let (Some(mode), Some(oid), Some(stage_str)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let raw_path = &raw_record[tab_pos + 1..];
        let path_utf8 = std::str::from_utf8(raw_path);
        let invalid_utf8 = path_utf8.is_err();
        let path = path_utf8
            .map(str::to_string)
            .unwrap_or_else(|_| String::from_utf8_lossy(raw_path).into_owned());
        if stage_str != "0" {
            conflicted_paths.insert(path.clone());
        }
        if mode != "160000" {
            continue;
        }
        let entry = gitlinks
            .entry(path.clone())
            .or_insert_with(|| IndexGitlinkEntry {
                path,
                ..Default::default()
            });
        entry.has_invalid_utf8 |= invalid_utf8;
        match stage_str {
            "0" => entry.stage0_oid = Some(oid.to_string()),
            "1" => {
                entry.stage1_oid = Some(oid.to_string());
                entry.conflicted = true;
            }
            "2" => {
                entry.stage2_oid = Some(oid.to_string());
                entry.conflicted = true;
            }
            "3" => {
                entry.stage3_oid = Some(oid.to_string());
                entry.conflicted = true;
            }
            _ => {}
        }
    }
    (gitlinks, conflicted_paths)
}

/// One gitlink entry extracted from `git ls-tree -r -z HEAD`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeGitlinkEntry {
    pub path: String,
    pub oid: String,
    pub has_invalid_utf8: bool,
}

/// Parses `git ls-tree -r -z HEAD` and returns all commit/gitlink (`160000`) entries.
pub fn parse_ls_tree_gitlinks_z(bytes: &[u8]) -> BTreeMap<String, TreeGitlinkEntry> {
    let mut gitlinks = BTreeMap::new();
    for raw_record in bytes.split(|&b| b == 0) {
        if raw_record.is_empty() {
            continue;
        }
        let Some(tab_pos) = raw_record.iter().position(|&b| b == b'\t') else {
            continue;
        };
        let meta = String::from_utf8_lossy(&raw_record[..tab_pos]);
        let mut parts = meta.split_whitespace();
        let (Some(mode), Some(obj_type), Some(oid)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        if mode != "160000" && obj_type != "commit" {
            continue;
        }
        let raw_path = &raw_record[tab_pos + 1..];
        let path_utf8 = std::str::from_utf8(raw_path);
        let has_invalid_utf8 = path_utf8.is_err();
        let path = path_utf8
            .map(str::to_string)
            .unwrap_or_else(|_| String::from_utf8_lossy(raw_path).into_owned());
        gitlinks.insert(
            path.clone(),
            TreeGitlinkEntry {
                path,
                oid: oid.to_string(),
                has_invalid_utf8,
            },
        );
    }
    gitlinks
}

/// Parses a `gitdir:` file content (such as a submodule's `.git` gitfile).
pub fn parse_gitfile_pointer(content: &str) -> Option<String> {
    let first_line = content.lines().next()?.trim_end_matches('\r');
    let rest = first_line.strip_prefix("gitdir:")?.trim();
    if rest.is_empty() || rest.contains('\0') {
        None
    } else {
        Some(rest.to_string())
    }
}

/// Returns true if a Git `submodule.<name>.update` value specifies a custom shell command (`!...`).
pub fn is_custom_update_command(update: &str) -> bool {
    update.trim_start().starts_with('!')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_gitmodules_with_mismatch_names_dots_spaces_unicode_and_invalid_utf8() {
        let mut raw = Vec::new();
        for item in [
            "submodule.core.lib.path\nlibs/中文 空格\0".as_bytes(),
            "submodule.core.lib.url\n../core-lib.git\0".as_bytes(),
            "submodule.core.lib.branch\n.\0".as_bytes(),
            "submodule.evil.update\n!sh -c whoami\0".as_bytes(),
            "submodule.evil.path\nlibs/evil\0".as_bytes(),
            "submodule.evil.active\nfalse\0".as_bytes(),
            "remote.origin.url\nhttps://example.com/org/parent.git\0".as_bytes(),
        ] {
            raw.extend_from_slice(item);
        }
        let parsed = parse_git_config_null_list(&raw);
        assert!(!parsed.has_invalid_utf8);
        let core = parsed.entries.get("core.lib").unwrap();
        assert_eq!(core.path.as_deref(), Some("libs/中文 空格"));
        assert_eq!(core.url.as_deref(), Some("../core-lib.git"));
        assert_eq!(core.branch.as_deref(), Some("."));
        let evil = parsed.entries.get("evil").unwrap();
        assert_eq!(evil.active, Some(false));
        assert!(is_custom_update_command(evil.update.as_deref().unwrap()));
        assert_eq!(
            parsed.remotes.get("origin").map(String::as_str),
            Some("https://example.com/org/parent.git")
        );

        let mut bad = b"submodule.bad.path\nlibs/".to_vec();
        bad.extend_from_slice(&[0xff, 0xfe, 0]);
        let bad_parsed = parse_git_config_null_list(&bad);
        assert!(bad_parsed.has_invalid_utf8);
        assert!(bad_parsed.entries["bad"].has_invalid_utf8);
    }

    #[test]
    fn parses_ls_files_stage_and_ls_tree_gitlinks_including_conflicts() {
        let stage_raw = concat!(
            "100644 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 0\tREADME.md\0",
            "160000 1111111111111111111111111111111111111111 0\tlibs/clean\0",
            "160000 2222222222222222222222222222222222222222 1\tlibs/conflict sub\0",
            "160000 3333333333333333333333333333333333333333 2\tlibs/conflict sub\0",
            "160000 4444444444444444444444444444444444444444 3\tlibs/conflict sub\0",
            "100644 bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb 2\t.gitmodules\0",
        )
        .as_bytes();
        let (gitlinks, conflicts) = parse_ls_files_stage_z(stage_raw);
        assert_eq!(gitlinks.len(), 2);
        assert!(!gitlinks["libs/clean"].conflicted);
        assert_eq!(
            gitlinks["libs/clean"].stage0_oid.as_deref(),
            Some("1111111111111111111111111111111111111111")
        );
        assert!(gitlinks["libs/conflict sub"].conflicted);
        assert_eq!(
            gitlinks["libs/conflict sub"].stage2_oid.as_deref(),
            Some("3333333333333333333333333333333333333333")
        );
        assert!(conflicts.contains(".gitmodules"));
        assert!(conflicts.contains("libs/conflict sub"));

        let tree_raw = concat!(
            "100644 blob aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\tREADME.md\0",
            "160000 commit 5555555555555555555555555555555555555555\tlibs/中文 sub\0",
        )
        .as_bytes();
        let tree = parse_ls_tree_gitlinks_z(tree_raw);
        assert_eq!(tree.len(), 1);
        assert_eq!(
            tree["libs/中文 sub"].oid,
            "5555555555555555555555555555555555555555"
        );
    }

    #[test]
    fn parses_gitfile_pointer() {
        assert_eq!(
            parse_gitfile_pointer("gitdir: ../../.git/modules/sub\n").as_deref(),
            Some("../../.git/modules/sub")
        );
        assert_eq!(
            parse_gitfile_pointer("gitdir: ../.git/modules/sub\r\n").as_deref(),
            Some("../.git/modules/sub")
        );
        assert_eq!(parse_gitfile_pointer("not a gitfile"), None);
    }
}
