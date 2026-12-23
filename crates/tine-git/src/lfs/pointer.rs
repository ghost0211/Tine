use std::collections::BTreeSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use super::types::{
    LFS_SPEC_V1, LfsPointer, LfsPointerExtension, LfsPointerParseResult, LfsPointerStatus,
    MAX_LFS_POINTER_BYTES, MAX_LFS_POINTER_SNIFF_BYTES,
};

const VERSION_LINE_PREFIX: &str = "version https://git-lfs.github.com/spec/v1";

fn not_a_pointer() -> LfsPointerParseResult {
    LfsPointerParseResult {
        status: LfsPointerStatus::NotAPointer,
        pointer: None,
        reason: None,
    }
}

fn corrupt(reason: impl Into<String>) -> LfsPointerParseResult {
    LfsPointerParseResult {
        status: LfsPointerStatus::CorruptOrNonStandard,
        pointer: None,
        reason: Some(reason.into()),
    }
}

fn is_valid_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn is_valid_ext_key(key: &str) -> Option<(u32, String)> {
    let rest = key.strip_prefix("ext-")?;
    let (order_str, name) = rest.split_once('-')?;
    if order_str.is_empty()
        || !order_str.bytes().all(|b| b.is_ascii_digit())
        || (order_str.len() > 1 && order_str.starts_with('0'))
    {
        return None;
    }
    let sort_order = order_str.parse::<u32>().ok()?;
    if name.is_empty()
        || !name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-')
    {
        return None;
    }
    Some((sort_order, name.to_string()))
}

fn parse_oid_value(value: &str) -> Result<(String, String), String> {
    let Some((algo, hex)) = value.split_once(':') else {
        return Err(format!(
            "Invalid LFS oid format (expected 'sha256:<64 hex>', found '{value}')."
        ));
    };
    if algo != "sha256" {
        return Err(format!("Unsupported LFS hash algorithm '{algo}'."));
    }
    if hex.len() != 64 {
        return Err(format!(
            "Invalid sha256 OID length ({}; expected 64 hex characters).",
            hex.len()
        ));
    }
    if !is_valid_sha256_hex(hex) {
        return Err("LFS sha256 OID must contain lowercase hexadecimal digits only.".into());
    }
    Ok((algo.to_string(), hex.to_string()))
}

fn parse_size_value(value: &str) -> Result<u64, String> {
    if value.is_empty() {
        return Err("LFS pointer size is empty.".into());
    }
    if value.starts_with('-') {
        return Err("LFS pointer size cannot be negative.".into());
    }
    if !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err("LFS pointer size must be a base-10 non-negative integer.".into());
    }
    if value.len() > 1 && value.starts_with('0') {
        return Err("LFS pointer size cannot have leading zeros.".into());
    }
    value
        .parse::<u64>()
        .map_err(|_| "LFS pointer size overflows 64-bit unsigned integer range.".into())
}

fn has_exact_version_prefix(text: &str) -> bool {
    let Some(rest) = text.strip_prefix(VERSION_LINE_PREFIX) else {
        return false;
    };
    rest.is_empty() || rest.starts_with('\n') || rest.starts_with("\r\n")
}

/// Parses raw bytes as a Git LFS v1 pointer according to the official spec.
///
/// Distinguishes valid pointers, corrupt/non-standard pointer candidates,
/// ordinary files, and inputs too large to confirm safely.
pub fn parse_pointer_bytes(bytes: &[u8]) -> LfsPointerParseResult {
    if bytes.is_empty() {
        return not_a_pointer();
    }
    if bytes.contains(&0) {
        return not_a_pointer();
    }
    if bytes.len() > MAX_LFS_POINTER_SNIFF_BYTES {
        let prefix = &bytes[..VERSION_LINE_PREFIX.len().min(bytes.len()) + 2.min(bytes.len())];
        if let Ok(text) = std::str::from_utf8(prefix)
            && has_exact_version_prefix(text)
        {
            return LfsPointerParseResult {
                status: LfsPointerStatus::TooLargeToConfirm,
                pointer: None,
                reason: Some(format!(
                    "File starts with a Git LFS v1 version line but exceeds {} bytes.",
                    MAX_LFS_POINTER_BYTES
                )),
            };
        }
        return not_a_pointer();
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return not_a_pointer();
    };
    parse_pointer_text(text)
}

/// Parses UTF-8 text as a Git LFS v1 pointer.
pub fn parse_pointer_text(text: &str) -> LfsPointerParseResult {
    if text.is_empty() || text.contains('\0') {
        return not_a_pointer();
    }
    if !has_exact_version_prefix(text) {
        return not_a_pointer();
    }
    let oversized = text.len() > MAX_LFS_POINTER_BYTES;

    let mut saw_lf = false;
    let mut saw_crlf = false;
    let mut saw_bare_cr = false;
    let trailing_newline = text.ends_with('\n');
    let mut lines: Vec<&str> = Vec::new();
    let bytes = text.as_bytes();
    let mut start = 0usize;
    for (idx, &b) in bytes.iter().enumerate() {
        if b == b'\n' {
            if idx > start && bytes[idx - 1] == b'\r' {
                saw_crlf = true;
                lines.push(&text[start..idx - 1]);
            } else {
                saw_lf = true;
                lines.push(&text[start..idx]);
            }
            start = idx + 1;
        }
    }
    if start < bytes.len() {
        lines.push(&text[start..]);
    }
    for line in &lines {
        if line.contains('\r') {
            saw_bare_cr = true;
        }
    }

    // Plain prose or docs that merely start with the version declaration line
    // (no oid/size/ext keys and extra narrative lines) should not be misclassified
    // as a valid pointer. If it has only the version line, treat as ordinary text.
    if lines.len() == 1 {
        return not_a_pointer();
    }
    let looks_like_pointer_kv = lines.iter().skip(1).any(|line| {
        line.starts_with("oid ")
            || line.starts_with("size ")
            || line.starts_with("ext-")
            || *line == "oid"
            || *line == "size"
    });
    if !looks_like_pointer_kv {
        return not_a_pointer();
    }
    if oversized {
        return LfsPointerParseResult {
            status: LfsPointerStatus::TooLargeToConfirm,
            pointer: None,
            reason: Some(format!(
                "LFS pointer candidate exceeds the {} byte specification limit ({} bytes).",
                MAX_LFS_POINTER_BYTES,
                text.len()
            )),
        };
    }
    if saw_bare_cr {
        return corrupt("LFS pointer contains bare carriage-return characters.");
    }

    let mut seen_keys = BTreeSet::new();
    let mut version: Option<String> = None;
    let mut oid_type: Option<String> = None;
    let mut oid: Option<String> = None;
    let mut size: Option<u64> = None;
    let mut extensions: Vec<LfsPointerExtension> = Vec::new();
    let mut prev_non_version_key: Option<&str> = None;
    let mut keys_sorted = true;

    for (line_idx, raw_line) in lines.iter().enumerate() {
        if raw_line.is_empty() {
            return corrupt(format!(
                "LFS pointer contains an empty line at line {}.",
                line_idx + 1
            ));
        }
        let Some((key, value)) = raw_line.split_once(' ') else {
            return corrupt(format!(
                "LFS pointer line {} is missing a single space separating key and value.",
                line_idx + 1
            ));
        };
        if key.is_empty() || value.is_empty() || value.contains(' ') {
            return corrupt(format!(
                "LFS pointer line {} has an invalid key or value format.",
                line_idx + 1
            ));
        }
        if !seen_keys.insert(key.to_string()) {
            return corrupt(format!("LFS pointer contains duplicate key '{key}'."));
        }
        if line_idx == 0 {
            if key != "version" || value != LFS_SPEC_V1 {
                return corrupt(
                    "LFS pointer must begin with 'version https://git-lfs.github.com/spec/v1'.",
                );
            }
            version = Some(value.to_string());
            continue;
        }
        if let Some(prev) = prev_non_version_key
            && key < prev
        {
            keys_sorted = false;
        }
        prev_non_version_key = Some(key);

        if key == "version" {
            return corrupt("LFS pointer contains duplicate 'version' key.");
        } else if key == "oid" {
            match parse_oid_value(value) {
                Ok((algo, hex)) => {
                    oid_type = Some(algo);
                    oid = Some(hex);
                }
                Err(msg) => return corrupt(msg),
            }
        } else if key == "size" {
            match parse_size_value(value) {
                Ok(parsed) => size = Some(parsed),
                Err(msg) => return corrupt(msg),
            }
        } else if let Some((sort_order, name)) = is_valid_ext_key(key) {
            match parse_oid_value(value) {
                Ok((algo, hex)) => extensions.push(LfsPointerExtension {
                    key: key.to_string(),
                    sort_order,
                    name,
                    oid_type: algo,
                    oid: hex,
                }),
                Err(msg) => return corrupt(format!("Invalid extension '{key}': {msg}")),
            }
        } else {
            return corrupt(format!("LFS pointer contains unsupported key '{key}'."));
        }
    }

    let (Some(version), Some(oid_type), Some(oid), Some(size)) =
        (version, oid_type, oid.as_deref(), size)
    else {
        let mut missing = Vec::new();
        if oid.is_none() {
            missing.push("oid");
        }
        if size.is_none() {
            missing.push("size");
        }
        return corrupt(format!(
            "LFS pointer is missing required field(s): {}.",
            missing.join(", ")
        ));
    };
    let oid = oid.to_string();

    let line_ending = match (saw_crlf, saw_lf) {
        (true, false) => "crlf",
        (false, true) => "lf",
        (true, true) => "mixed",
        (false, false) => "none",
    };
    let canonical = !saw_crlf && trailing_newline && keys_sorted;

    LfsPointerParseResult {
        status: LfsPointerStatus::Valid,
        pointer: Some(LfsPointer {
            version,
            oid_type,
            oid,
            size,
            extensions,
            raw: text.to_string(),
            canonical,
            line_ending: line_ending.to_string(),
        }),
        reason: None,
    }
}

/// Fast check returning true only for a strictly valid LFS v1 pointer.
pub fn is_valid_pointer_bytes(bytes: &[u8]) -> bool {
    parse_pointer_bytes(bytes).status == LfsPointerStatus::Valid
}

/// Bounded read of a working tree file to inspect whether it is an LFS pointer.
/// Never reads files larger than `MAX_LFS_POINTER_SNIFF_BYTES + 1` bytes into memory.
pub fn inspect_pointer_file(path: &Path) -> std::io::Result<(u64, LfsPointerParseResult)> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.file_type().is_file() {
        return Ok((0, not_a_pointer()));
    }
    let len = meta.len();
    if len == 0 {
        return Ok((0, not_a_pointer()));
    }
    if len > MAX_LFS_POINTER_SNIFF_BYTES as u64 {
        // Sniff only the version line prefix to detect an oversized malformed pointer.
        let mut file = fs::File::open(path)?;
        let mut sniff = [0u8; 64];
        let n = file.read(&mut sniff)?;
        let result = if n >= VERSION_LINE_PREFIX.len()
            && std::str::from_utf8(&sniff[..n]).is_ok_and(has_exact_version_prefix)
        {
            LfsPointerParseResult {
                status: LfsPointerStatus::TooLargeToConfirm,
                pointer: None,
                reason: Some(format!(
                    "File starts with a Git LFS v1 version header but is {len} bytes."
                )),
            }
        } else {
            not_a_pointer()
        };
        return Ok((len, result));
    }
    let file = fs::File::open(path)?;
    let mut buf = Vec::with_capacity(len as usize);
    file.take(MAX_LFS_POINTER_SNIFF_BYTES as u64 + 1)
        .read_to_end(&mut buf)?;
    Ok((len, parse_pointer_bytes(&buf)))
}

/// Resolves the exact local object cache path for a validated sha256 OID.
/// Returns `None` if `oid_type` is unsupported or `oid` is not 64 lowercase hex characters.
pub fn lfs_object_cache_path(media_dir: &Path, oid_type: &str, oid: &str) -> Option<PathBuf> {
    if oid_type != "sha256" || !is_valid_sha256_hex(oid) {
        return None;
    }
    Some(media_dir.join(&oid[0..2]).join(&oid[2..4]).join(oid))
}

/// Checks whether a local LFS object exists in `media_dir` without reading or hashing it.
pub fn local_object_cache_size(media_dir: &Path, oid_type: &str, oid: &str) -> Option<u64> {
    let path = lfs_object_cache_path(media_dir, oid_type, oid)?;
    let meta = fs::metadata(path).ok()?;
    meta.is_file().then_some(meta.len())
}

/// Formats a canonical LFS v1 pointer string.
pub fn format_canonical_pointer(oid_type: &str, oid: &str, size: u64) -> String {
    format!("version {LFS_SPEC_V1}\noid {oid_type}:{oid}\nsize {size}\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_OID: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    #[test]
    fn parses_valid_lf_and_crlf_and_no_trailing_newline_pointers() {
        let lf = format!("version {LFS_SPEC_V1}\noid sha256:{SAMPLE_OID}\nsize 123456789\n");
        let parsed = parse_pointer_text(&lf);
        assert_eq!(parsed.status, LfsPointerStatus::Valid);
        let ptr = parsed.pointer.unwrap();
        assert_eq!(ptr.oid_type, "sha256");
        assert_eq!(ptr.oid, SAMPLE_OID);
        assert_eq!(ptr.size, 123_456_789);
        assert!(ptr.canonical);
        assert_eq!(ptr.line_ending, "lf");

        let crlf = format!("version {LFS_SPEC_V1}\r\noid sha256:{SAMPLE_OID}\r\nsize 0\r\n");
        let parsed_crlf = parse_pointer_text(&crlf);
        assert_eq!(parsed_crlf.status, LfsPointerStatus::Valid);
        let ptr_crlf = parsed_crlf.pointer.unwrap();
        assert_eq!(ptr_crlf.size, 0);
        assert!(!ptr_crlf.canonical);
        assert_eq!(ptr_crlf.line_ending, "crlf");

        let no_nl = format!("version {LFS_SPEC_V1}\noid sha256:{SAMPLE_OID}\nsize 42");
        let parsed_no_nl = parse_pointer_text(&no_nl);
        assert_eq!(parsed_no_nl.status, LfsPointerStatus::Valid);
        assert!(!parsed_no_nl.pointer.unwrap().canonical);
    }

    #[test]
    fn parses_supported_extensions_and_detects_non_canonical_key_order() {
        let text = format!(
            "version {LFS_SPEC_V1}\next-0-foo sha256:{SAMPLE_OID}\noid sha256:{SAMPLE_OID}\nsize 99\n"
        );
        let parsed = parse_pointer_text(&text);
        assert_eq!(parsed.status, LfsPointerStatus::Valid);
        let ptr = parsed.pointer.unwrap();
        assert!(ptr.canonical);
        assert_eq!(ptr.extensions.len(), 1);
        assert_eq!(ptr.extensions[0].sort_order, 0);
        assert_eq!(ptr.extensions[0].name, "foo");

        let unsorted = format!("version {LFS_SPEC_V1}\nsize 99\noid sha256:{SAMPLE_OID}\n");
        let parsed_unsorted = parse_pointer_text(&unsorted);
        assert_eq!(parsed_unsorted.status, LfsPointerStatus::Valid);
        assert!(!parsed_unsorted.pointer.unwrap().canonical);
    }

    #[test]
    fn rejects_invalid_or_spoofed_pointers_accurately() {
        // Plain text containing only the version declaration line
        assert_eq!(
            parse_pointer_text(&format!("version {LFS_SPEC_V1}\n")).status,
            LfsPointerStatus::NotAPointer
        );
        // Prose referencing the spec line
        assert_eq!(
            parse_pointer_text(&format!(
                "version {LFS_SPEC_V1}\nThis document describes Git LFS.\n"
            ))
            .status,
            LfsPointerStatus::NotAPointer
        );
        // Embedded declaration later in file
        assert_eq!(
            parse_pointer_text(&format!(
                "hello\nversion {LFS_SPEC_V1}\noid sha256:{SAMPLE_OID}\nsize 1\n"
            ))
            .status,
            LfsPointerStatus::NotAPointer
        );
        // Binary bytes
        assert_eq!(
            parse_pointer_bytes(b"version https://git-lfs.github.com/spec/v1\n\0oid sha256:x\n")
                .status,
            LfsPointerStatus::NotAPointer
        );

        // Corrupt/non-standard pointer candidates
        let bad_cases = [
            // Invalid hex
            format!(
                "version {LFS_SPEC_V1}\noid sha256:{}\nsize 12\n",
                "g".repeat(64)
            ),
            // Uppercase hex
            format!(
                "version {LFS_SPEC_V1}\noid sha256:{}\nsize 12\n",
                SAMPLE_OID.to_ascii_uppercase()
            ),
            // Wrong length
            format!("version {LFS_SPEC_V1}\noid sha256:abc\nsize 123\n"),
            // Unsupported algorithm
            format!(
                "version {LFS_SPEC_V1}\noid sha1:{}\nsize 123\n",
                "a".repeat(40)
            ),
            // Missing size
            format!("version {LFS_SPEC_V1}\noid sha256:{SAMPLE_OID}\n"),
            // Negative size
            format!("version {LFS_SPEC_V1}\noid sha256:{SAMPLE_OID}\nsize -5\n"),
            // Overflow size
            format!(
                "version {LFS_SPEC_V1}\noid sha256:{SAMPLE_OID}\nsize 99999999999999999999999\n"
            ),
            // Leading zero size
            format!("version {LFS_SPEC_V1}\noid sha256:{SAMPLE_OID}\nsize 012\n"),
            // Duplicate key
            format!(
                "version {LFS_SPEC_V1}\noid sha256:{SAMPLE_OID}\noid sha256:{SAMPLE_OID}\nsize 5\n"
            ),
            // Unknown key
            format!("version {LFS_SPEC_V1}\noid sha256:{SAMPLE_OID}\nsize 5\nfoo bar\n"),
            // Bare CR
            format!("version {LFS_SPEC_V1}\noid sha256:{SAMPLE_OID}\rsize 5\n"),
        ];
        for case in bad_cases {
            assert_eq!(
                parse_pointer_text(&case).status,
                LfsPointerStatus::CorruptOrNonStandard,
                "expected corrupt for: {case:?}"
            );
        }

        // Oversized text starting with version header + kv
        let huge = format!(
            "version {LFS_SPEC_V1}\noid sha256:{SAMPLE_OID}\nsize 10\n{}\n",
            "x".repeat(MAX_LFS_POINTER_BYTES + 20)
        );
        assert_eq!(
            parse_pointer_text(&huge).status,
            LfsPointerStatus::TooLargeToConfirm
        );
    }

    #[test]
    fn inspects_large_file_without_loading_contents_and_validates_cache_path() {
        let dir = tempfile::tempdir().unwrap();
        let big = dir.path().join("big.bin");
        fs::write(&big, vec![0x41u8; 256 * 1024]).unwrap();
        let (len, res) = inspect_pointer_file(&big).unwrap();
        assert_eq!(len, 256 * 1024);
        assert_eq!(res.status, LfsPointerStatus::NotAPointer);

        let ptr_file = dir.path().join("ptr.bin");
        fs::write(
            &ptr_file,
            format_canonical_pointer("sha256", SAMPLE_OID, 1024),
        )
        .unwrap();
        let (_, res) = inspect_pointer_file(&ptr_file).unwrap();
        assert_eq!(res.status, LfsPointerStatus::Valid);

        assert!(lfs_object_cache_path(dir.path(), "sha256", "../evil").is_none());
        assert!(lfs_object_cache_path(dir.path(), "md5", SAMPLE_OID).is_none());
        let cache = lfs_object_cache_path(dir.path(), "sha256", SAMPLE_OID).unwrap();
        assert!(cache.ends_with(format!("01/23/{SAMPLE_OID}")));
    }
}
