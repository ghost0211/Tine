use sha2::{Digest, Sha256};
use similar::{MergeResolution, TextMerge};

use crate::error::{GitError, Result};

pub use super::types::is_binary_bytes;
use super::types::{
    ConflictBlock, ConflictFile, ConflictSnapshot, ConflictStyleConfig, DocumentMapping, EolStyle,
    EolSummary, LineRange, MergeDocument, TextSide,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineEnding {
    Lf,
    CrLf,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawLine {
    pub content: String,
    pub eol: LineEnding,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NormalizedLine {
    pub content: String,
    pub has_newline: bool,
}

impl NormalizedLine {
    fn new(content: impl Into<String>, has_newline: bool) -> Self {
        Self {
            content: content.into(),
            has_newline,
        }
    }
}

/// Splits raw text into line tokens matching `similar`'s line tokenizer:
/// CRLF is one line ending, LF is one line ending, and a final unterminated
/// segment is a line. An empty input has zero lines.
pub fn split_raw_lines(input: &str) -> Vec<RawLine> {
    let bytes = input.as_bytes();
    let mut lines = Vec::new();
    let mut pos = 0;
    while pos < bytes.len() {
        if let Some(rel) = bytes[pos..].iter().position(|b| *b == b'\n') {
            let nl = pos + rel;
            if nl > pos && bytes[nl - 1] == b'\r' {
                lines.push(RawLine {
                    content: input[pos..nl - 1].to_string(),
                    eol: LineEnding::CrLf,
                });
            } else {
                lines.push(RawLine {
                    content: input[pos..nl].to_string(),
                    eol: LineEnding::Lf,
                });
            }
            pos = nl + 1;
        } else {
            lines.push(RawLine {
                content: input[pos..].to_string(),
                eol: LineEnding::None,
            });
            break;
        }
    }
    lines
}

pub fn split_normalized_lines(input: &str) -> Vec<NormalizedLine> {
    let bytes = input.as_bytes();
    let mut lines = Vec::new();
    let mut pos = 0;
    while pos < bytes.len() {
        if let Some(rel) = bytes[pos..].iter().position(|b| *b == b'\n') {
            let nl = pos + rel;
            lines.push(NormalizedLine::new(&input[pos..nl], true));
            pos = nl + 1;
        } else {
            lines.push(NormalizedLine::new(&input[pos..], false));
            break;
        }
    }
    lines
}

pub fn normalize_editor_text(input: &str) -> String {
    if input.contains("\r\n") {
        input.replace("\r\n", "\n")
    } else {
        input.to_string()
    }
}

pub fn normalize_stage_text(raw_without_bom: &str) -> (String, Vec<NormalizedLine>, EolSummary) {
    let raw_lines = split_raw_lines(raw_without_bom);
    let summary = summarize_eol(&raw_lines);
    let mut normalized = String::with_capacity(raw_without_bom.len());
    let mut lines = Vec::with_capacity(raw_lines.len());
    for line in &raw_lines {
        let has_newline = line.eol != LineEnding::None;
        normalized.push_str(&line.content);
        if has_newline {
            normalized.push('\n');
        }
        lines.push(NormalizedLine::new(line.content.clone(), has_newline));
    }
    (normalized, lines, summary)
}

pub fn summarize_eol(lines: &[RawLine]) -> EolSummary {
    let mut lf_count = 0;
    let mut crlf_count = 0;
    let mut no_newline_count = 0;
    for line in lines {
        match line.eol {
            LineEnding::Lf => lf_count += 1,
            LineEnding::CrLf => crlf_count += 1,
            LineEnding::None => no_newline_count += 1,
        }
    }
    let style = if lf_count > 0 && crlf_count > 0 {
        EolStyle::Mixed
    } else if crlf_count > 0 {
        EolStyle::CrLf
    } else if lf_count > 0 {
        EolStyle::Lf
    } else {
        EolStyle::None
    };
    let ends_with_newline = lines.last().map(|line| line.eol != LineEnding::None);
    EolSummary {
        style,
        lf_count,
        crlf_count,
        no_newline_count,
        ends_with_newline,
    }
}

pub fn render_normalized_lines(lines: &[NormalizedLine]) -> String {
    let mut out = String::new();
    for line in lines {
        out.push_str(&line.content);
        if line.has_newline {
            out.push('\n');
        }
    }
    out
}

pub fn make_text_side(raw_without_bom: &str, bom: bool) -> TextSide {
    let (text, lines, eol) = normalize_stage_text(raw_without_bom);
    TextSide {
        text,
        line_count: lines.len(),
        bytes: raw_without_bom.len() + usize::from(bom) * 3,
        eol,
        bom,
    }
}

fn extract_normalized(raw_lines: &[RawLine], range: std::ops::Range<usize>) -> Vec<NormalizedLine> {
    raw_lines[range]
        .iter()
        .map(|line| NormalizedLine::new(line.content.clone(), line.eol != LineEnding::None))
        .collect()
}

fn append_lines(out: &mut Vec<NormalizedLine>, lines: Vec<NormalizedLine>) {
    if lines.is_empty() {
        return;
    }
    if let Some(last) = out.last_mut()
        && !last.has_newline
    {
        last.has_newline = true;
    }
    out.extend(lines);
}

#[derive(Debug, Clone)]
pub struct ComputedBlock {
    pub block: ConflictBlock,
    pub ours_content: Vec<String>,
    pub theirs_content: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct MergeCore {
    pub generated_text: String,
    pub generated_line_count: usize,
    pub blocks: Vec<ComputedBlock>,
}

pub fn build_merge_core(
    base_raw: &str,
    ours_raw: &str,
    theirs_raw: &str,
    has_base_stage: bool,
    marker_size: usize,
) -> MergeCore {
    let base_lines = split_raw_lines(base_raw);
    let ours_lines = split_raw_lines(ours_raw);
    let theirs_lines = split_raw_lines(theirs_raw);
    let marker_size = marker_size.max(1);
    let merge = TextMerge::from_lines(base_raw, ours_raw, theirs_raw);

    let mut out: Vec<NormalizedLine> = Vec::new();
    let mut blocks: Vec<ComputedBlock> = Vec::new();
    let mut pending_blocks: Vec<(ConflictBlock, Vec<String>, Vec<String>)> = Vec::new();

    for region in merge.regions() {
        let resolution = region.resolution();
        let base_range = region.base_range();
        let ours_range = region.ours_range();
        let theirs_range = region.theirs_range();
        if resolution == MergeResolution::Conflict {
            let ours_norm = extract_normalized(&ours_lines, ours_range.clone());
            let theirs_norm = extract_normalized(&theirs_lines, theirs_range.clone());
            let base_norm = if has_base_stage {
                Some(extract_normalized(&base_lines, base_range.clone()))
            } else {
                None
            };
            let ours_content: Vec<String> =
                ours_norm.iter().map(|line| line.content.clone()).collect();
            let theirs_content: Vec<String> = theirs_norm
                .iter()
                .map(|line| line.content.clone())
                .collect();
            let ours_text = render_normalized_lines(&ours_norm);
            let theirs_text = render_normalized_lines(&theirs_norm);
            let base_text = base_norm
                .as_ref()
                .map(|lines| render_normalized_lines(lines));

            if let Some(last) = out.last_mut()
                && !last.has_newline
            {
                last.has_newline = true;
            }
            let start_line = out.len();
            out.push(NormalizedLine::new(
                format!("{} Ours (stage 2)", "<".repeat(marker_size)),
                true,
            ));
            for line in &ours_content {
                out.push(NormalizedLine::new(line.clone(), true));
            }
            out.push(NormalizedLine::new("=".repeat(marker_size), true));
            for line in &theirs_content {
                out.push(NormalizedLine::new(line.clone(), true));
            }
            out.push(NormalizedLine::new(
                format!("{} Theirs (stage 3)", ">".repeat(marker_size)),
                true,
            ));
            let end_line = out.len();
            let block = ConflictBlock {
                id: String::new(),
                index: blocks.len(),
                base_range: if has_base_stage {
                    Some(LineRange::new(base_range.start, base_range.end))
                } else {
                    None
                },
                ours_range: LineRange::new(ours_range.start, ours_range.end),
                theirs_range: LineRange::new(theirs_range.start, theirs_range.end),
                base_text,
                ours_text,
                theirs_text,
                result_range: Some(LineRange::new(start_line, end_line)),
                assumed_resolved: false,
            };
            pending_blocks.push((block, ours_content, theirs_content));
        } else {
            let chosen = match resolution {
                MergeResolution::Theirs => extract_normalized(&theirs_lines, theirs_range),
                _ => extract_normalized(&ours_lines, ours_range),
            };
            append_lines(&mut out, chosen);
        }
    }

    for (idx, (mut block, ours_content, theirs_content)) in pending_blocks.into_iter().enumerate() {
        let id = stable_block_id(idx, &block, &ours_content, &theirs_content);
        block.id = id;
        block.index = idx;
        blocks.push(ComputedBlock {
            block,
            ours_content,
            theirs_content,
        });
    }

    let generated_text = render_normalized_lines(&out);
    MergeCore {
        generated_text,
        generated_line_count: out.len(),
        blocks,
    }
}

fn stable_block_id(
    index: usize,
    block: &ConflictBlock,
    ours_content: &[String],
    theirs_content: &[String],
) -> String {
    let mut hasher = Sha256::new();
    hasher.update((index as u64).to_le_bytes());
    if let Some(range) = block.base_range {
        hasher.update(range.start.to_le_bytes());
        hasher.update(range.end.to_le_bytes());
    }
    hasher.update(block.ours_range.start.to_le_bytes());
    hasher.update(block.ours_range.end.to_le_bytes());
    hasher.update(block.theirs_range.start.to_le_bytes());
    hasher.update(block.theirs_range.end.to_le_bytes());
    for line in ours_content {
        hasher.update(line.as_bytes());
        hasher.update([0]);
    }
    hasher.update([1]);
    for line in theirs_content {
        hasher.update(line.as_bytes());
        hasher.update([0]);
    }
    if let Some(base) = &block.base_text {
        hasher.update([2]);
        hasher.update(base.as_bytes());
    }
    let digest = hasher.finalize();
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    format!("conflict-{:03}-{}", index + 1, &hex[..10])
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedMarkerBlock {
    pub start_line: usize,
    pub end_line: usize,
    pub ours_lines: Vec<String>,
    pub theirs_lines: Vec<String>,
    pub base_lines: Option<Vec<String>>,
}

fn marker_rest(line: &str, marker: char, marker_size: usize) -> Option<&str> {
    let bytes = line.as_bytes();
    let marker_byte = marker as u8;
    if bytes.len() < marker_size {
        return None;
    }
    if !bytes[..marker_size].iter().all(|b| *b == marker_byte) {
        return None;
    }
    let rest = &line[marker_size..];
    if rest.is_empty() || rest.starts_with(' ') || rest.starts_with('\t') {
        Some(rest)
    } else {
        None
    }
}

/// Detects Git-style conflict marker blocks in textual content. Used only for
/// mapping preserved working-tree edits and for unresolved-conflict safeguards;
/// authoritative merge blocks themselves are computed from stage blobs.
pub fn parse_conflict_markers(lines: &[String], marker_size: usize) -> Vec<ParsedMarkerBlock> {
    let marker_size = marker_size.max(1);
    let mut blocks = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        if marker_rest(&lines[i], '<', marker_size).is_none() {
            i += 1;
            continue;
        }
        let start = i;
        let mut k = i + 1;
        let mut base_idx: Option<usize> = None;
        let mut sep_idx: Option<usize> = None;
        let mut end_idx: Option<usize> = None;
        let mut invalid = false;
        while k < lines.len() {
            if marker_rest(&lines[k], '<', marker_size).is_some() {
                invalid = true;
                break;
            }
            if sep_idx.is_none()
                && base_idx.is_none()
                && marker_rest(&lines[k], '|', marker_size).is_some()
            {
                base_idx = Some(k);
            } else if sep_idx.is_none() && marker_rest(&lines[k], '=', marker_size).is_some() {
                sep_idx = Some(k);
            } else if sep_idx.is_some() && marker_rest(&lines[k], '>', marker_size).is_some() {
                end_idx = Some(k);
                break;
            } else if sep_idx.is_none() && marker_rest(&lines[k], '>', marker_size).is_some() {
                // An end marker without a separator is not a complete conflict block.
                break;
            }
            k += 1;
        }
        if !invalid && let (Some(sep), Some(end)) = (sep_idx, end_idx) {
            let ours_end = base_idx.unwrap_or(sep);
            blocks.push(ParsedMarkerBlock {
                start_line: start,
                end_line: end + 1,
                ours_lines: lines[start + 1..ours_end].to_vec(),
                base_lines: base_idx.map(|bi| lines[bi + 1..sep].to_vec()),
                theirs_lines: lines[sep + 1..end].to_vec(),
            });
            i = end + 1;
        } else {
            i += 1;
        }
    }
    blocks
}

pub fn count_conflict_marker_blocks(text: &str, marker_size: usize) -> usize {
    let normalized = normalize_editor_text(text);
    let lines: Vec<String> = split_normalized_lines(&normalized)
        .into_iter()
        .map(|line| line.content)
        .collect();
    parse_conflict_markers(&lines, marker_size).len()
}

/// Git writes conflict markers before the first line when a file starts with a
/// UTF-8 BOM, which moves the BOM into each conflict side section. Normalize
/// that presentation back to a single file-level BOM flag before mapping.
pub fn strip_git_split_bom(raw: &str, marker_size: usize, stages_have_bom: bool) -> (String, bool) {
    let mut lines = split_raw_lines(raw);
    let mut removed = false;
    if lines.is_empty() {
        return (String::new(), false);
    }
    if let Some(rest) = lines[0].content.strip_prefix('\u{feff}') {
        lines[0].content = rest.to_string();
        removed = true;
    }
    if stages_have_bom && marker_rest(&lines[0].content, '<', marker_size.max(1)).is_some() {
        let mut prev_marker: Option<char> = None;
        for line in lines.iter_mut() {
            let marker_char = ['<', '|', '=', '>']
                .into_iter()
                .find(|marker| marker_rest(&line.content, *marker, marker_size.max(1)).is_some());
            if let Some(marker) = marker_char {
                prev_marker = Some(marker);
                continue;
            }
            if matches!(prev_marker, Some('<' | '|' | '='))
                && let Some(rest) = line.content.strip_prefix('\u{feff}')
            {
                line.content = rest.to_string();
                removed = true;
            }
            prev_marker = None;
        }
    }
    let mut out = String::new();
    for line in lines {
        out.push_str(&line.content);
        match line.eol {
            LineEnding::Lf => out.push('\n'),
            LineEnding::CrLf => out.push_str("\r\n"),
            LineEnding::None => {}
        }
    }
    (out, removed)
}

#[derive(Debug, Clone)]
pub struct MergeRawInputs<'a> {
    pub base_raw: Option<&'a str>,
    pub ours_raw: &'a str,
    pub theirs_raw: &'a str,
    pub worktree_raw: Option<&'a str>,
    pub use_worktree: bool,
    pub base_bom: bool,
    pub ours_bom: bool,
    pub theirs_bom: bool,
    pub worktree_bom: bool,
    pub conflict_style: ConflictStyleConfig,
}

#[derive(Debug, Clone)]
enum MergeRenderPiece {
    Clean {
        lines: Vec<String>,
        unchanged: bool,
        base_len: usize,
    },
    Conflict {
        ours_lines: Vec<String>,
        theirs_lines: Vec<String>,
    },
}

fn normalized_raw_line_contents(
    raw_lines: &[RawLine],
    range: std::ops::Range<usize>,
) -> Vec<String> {
    raw_lines[range]
        .iter()
        .map(|line| line.content.clone())
        .collect()
}

/// Renders the merge result using Git's default `merge` conflict style, which
/// coalesces conflicts separated by up to three unchanged lines into one marker
/// block. Used only to recognize pristine Git-written conflict files so the
/// editor can switch them to semantic per-conflict blocks without losing edits.
fn render_git_merge_style_lines(
    base_raw: &str,
    ours_raw: &str,
    theirs_raw: &str,
    marker_size: usize,
) -> Vec<String> {
    let ours_lines = split_raw_lines(ours_raw);
    let theirs_lines = split_raw_lines(theirs_raw);
    let merge = TextMerge::from_lines(base_raw, ours_raw, theirs_raw);
    let marker_size = marker_size.max(1);
    let mut pieces: Vec<MergeRenderPiece> = Vec::new();
    for region in merge.regions() {
        let resolution = region.resolution();
        if resolution == MergeResolution::Conflict {
            pieces.push(MergeRenderPiece::Conflict {
                ours_lines: normalized_raw_line_contents(&ours_lines, region.ours_range()),
                theirs_lines: normalized_raw_line_contents(&theirs_lines, region.theirs_range()),
            });
        } else {
            let (side_lines, range) = match resolution {
                MergeResolution::Theirs => (&theirs_lines, region.theirs_range()),
                _ => (&ours_lines, region.ours_range()),
            };
            pieces.push(MergeRenderPiece::Clean {
                lines: normalized_raw_line_contents(side_lines, range),
                unchanged: resolution == MergeResolution::Unchanged,
                base_len: region.base_range().len(),
            });
        }
    }
    let mut coalesced: Vec<MergeRenderPiece> = Vec::new();
    let mut idx = 0usize;
    while idx < pieces.len() {
        if let MergeRenderPiece::Conflict {
            mut ours_lines,
            mut theirs_lines,
        } = pieces[idx].clone()
        {
            let mut cursor = idx + 1;
            loop {
                let mut gap_base_len = 0usize;
                let mut gap_lines: Vec<String> = Vec::new();
                let mut gap_ok = true;
                let mut look = cursor;
                while look < pieces.len() {
                    match &pieces[look] {
                        MergeRenderPiece::Clean {
                            lines,
                            unchanged,
                            base_len,
                        } => {
                            if !unchanged {
                                gap_ok = false;
                                break;
                            }
                            gap_base_len += *base_len;
                            gap_lines.extend(lines.iter().cloned());
                            look += 1;
                        }
                        MergeRenderPiece::Conflict { .. } => break,
                    }
                }
                if !gap_ok || gap_base_len > 3 || look >= pieces.len() {
                    break;
                }
                let MergeRenderPiece::Conflict {
                    ours_lines: next_ours,
                    theirs_lines: next_theirs,
                } = &pieces[look]
                else {
                    break;
                };
                ours_lines.extend(gap_lines.iter().cloned());
                theirs_lines.extend(gap_lines);
                ours_lines.extend(next_ours.iter().cloned());
                theirs_lines.extend(next_theirs.iter().cloned());
                cursor = look + 1;
            }
            coalesced.push(MergeRenderPiece::Conflict {
                ours_lines,
                theirs_lines,
            });
            idx = cursor;
        } else {
            coalesced.push(pieces[idx].clone());
            idx += 1;
        }
    }

    let mut out: Vec<String> = Vec::new();
    let append_clean = |out: &mut Vec<String>, lines: &[String]| {
        out.extend(lines.iter().cloned());
    };
    for piece in coalesced {
        match piece {
            MergeRenderPiece::Clean { lines, .. } => append_clean(&mut out, &lines),
            MergeRenderPiece::Conflict {
                ours_lines,
                theirs_lines,
            } => {
                out.push(format!("{} Ours (stage 2)", "<".repeat(marker_size)));
                out.extend(ours_lines);
                out.push("=".repeat(marker_size));
                out.extend(theirs_lines);
                out.push(format!("{} Theirs (stage 3)", ">".repeat(marker_size)));
            }
        }
    }
    out
}

fn normalize_marker_label_lines(lines: &[String], marker_size: usize) -> Vec<String> {
    lines
        .iter()
        .map(|line| {
            for marker in ['<', '|', '=', '>'] {
                if marker_rest(line, marker, marker_size).is_some() {
                    return marker.to_string().repeat(marker_size);
                }
            }
            line.clone()
        })
        .collect()
}

pub fn build_merge_document(
    file: ConflictFile,
    inputs: MergeRawInputs<'_>,
) -> Result<MergeDocument> {
    let base_raw = inputs.base_raw.unwrap_or("");
    let has_base_stage = inputs.base_raw.is_some();
    let core = build_merge_core(
        base_raw,
        inputs.ours_raw,
        inputs.theirs_raw,
        has_base_stage,
        file.marker_size,
    );
    let base_side = inputs
        .base_raw
        .map(|raw| make_text_side(raw, inputs.base_bom));
    let ours_side = make_text_side(inputs.ours_raw, inputs.ours_bom);
    let theirs_side = make_text_side(inputs.theirs_raw, inputs.theirs_bom);

    let mut notices: Vec<String> = Vec::new();
    let mapping: DocumentMapping;
    let mut blocks = core
        .blocks
        .iter()
        .map(|computed| computed.block.clone())
        .collect::<Vec<_>>();
    let mut result_text = core.generated_text.clone();
    let mut result_line_count = core.generated_line_count;
    let mut worktree_text = String::new();
    let mut worktree_eol = EolSummary::default();

    let worktree_prepared = inputs.worktree_raw.map(|raw| {
        let (normalized, lines, eol) = normalize_stage_text(raw);
        worktree_eol = eol;
        (normalized, lines)
    });
    if let Some((normalized, _)) = &worktree_prepared {
        worktree_text = normalized.clone();
    }

    if inputs.use_worktree {
        if let Some((normalized, lines)) = worktree_prepared {
            let line_contents: Vec<String> =
                lines.iter().map(|line| line.content.clone()).collect();
            let parsed = parse_conflict_markers(&line_contents, file.marker_size);
            if parsed.is_empty() {
                if core.blocks.is_empty() {
                    mapping = DocumentMapping::Worktree;
                    result_text = normalized;
                    result_line_count = lines.len();
                } else if normalized == core.generated_text {
                    mapping = DocumentMapping::Generated;
                    blocks = core
                        .blocks
                        .iter()
                        .map(|computed| computed.block.clone())
                        .collect();
                    result_text = core.generated_text.clone();
                    result_line_count = core.generated_line_count;
                } else {
                    mapping = DocumentMapping::Manual;
                    result_text = normalized;
                    result_line_count = lines.len();
                    for block in &mut blocks {
                        block.result_range = None;
                        block.assumed_resolved = false;
                    }
                    notices.push(
                        "Conflict markers in the working tree could not be matched to the merge stages. Your working tree content is preserved; edit it directly or reset to the generated merge."
                            .to_string(),
                    );
                }
            } else {
                let computed = &core.blocks;
                let matches = |ci: usize, marker: &ParsedMarkerBlock| {
                    computed[ci].ours_content == marker.ours_lines
                        && computed[ci].theirs_content == marker.theirs_lines
                };
                let mut ranges: Vec<Option<LineRange>> = vec![None; computed.len()];
                let mut cursor = 0;
                let mut exact_all = parsed.iter().all(|marker| {
                    let Some(ci) = (cursor..computed.len()).find(|&i| matches(i, marker)) else {
                        return false;
                    };
                    ranges[ci] = Some(LineRange::new(marker.start_line, marker.end_line));
                    cursor = ci + 1;
                    true
                });
                // Partial saves can leave identical Ours/Theirs blocks with different
                // bases. Only trust the mapping if both ordered scans agree.
                if exact_all && parsed.len() < computed.len() {
                    cursor = computed.len();
                    exact_all = parsed.iter().rev().all(|marker| {
                        let Some(ci) = (0..cursor).rev().find(|&i| matches(i, marker)) else {
                            return false;
                        };
                        cursor = ci;
                        ranges[ci] == Some(LineRange::new(marker.start_line, marker.end_line))
                    });
                }
                let pristine_coalesced =
                    !exact_all && inputs.conflict_style == ConflictStyleConfig::Merge && {
                        let expected_lines = render_git_merge_style_lines(
                            base_raw,
                            inputs.ours_raw,
                            inputs.theirs_raw,
                            file.marker_size,
                        );
                        let actual_lines: Vec<String> = line_contents.clone();
                        normalize_marker_label_lines(&actual_lines, file.marker_size)
                            == normalize_marker_label_lines(&expected_lines, file.marker_size)
                    };
                if exact_all {
                    mapping = DocumentMapping::Worktree;
                    result_text = normalized;
                    result_line_count = lines.len();
                    for (idx, block) in blocks.iter_mut().enumerate() {
                        block.result_range = ranges[idx];
                        block.assumed_resolved = ranges[idx].is_none();
                    }
                } else if pristine_coalesced {
                    mapping = DocumentMapping::Generated;
                    blocks = core
                        .blocks
                        .iter()
                        .map(|computed| computed.block.clone())
                        .collect();
                    result_text = core.generated_text.clone();
                    result_line_count = core.generated_line_count;
                } else {
                    mapping = DocumentMapping::Manual;
                    result_text = normalized;
                    result_line_count = lines.len();
                    for block in &mut blocks {
                        block.result_range = None;
                        block.assumed_resolved = false;
                    }
                    notices.push(
                        "Conflict markers in the working tree differ from the merge stages and could not be mapped reliably. Your working tree content is preserved; edit it directly or reset to the generated merge."
                            .to_string(),
                    );
                }
            }
        } else {
            mapping = DocumentMapping::Generated;
            notices.push(
                "The working tree file is missing. Showing a generated merge result; saving will recreate the file."
                    .to_string(),
            );
        }
    } else {
        mapping = DocumentMapping::Generated;
    }

    let eol = if inputs.worktree_raw.is_some() {
        worktree_eol
    } else {
        ours_side.eol.clone()
    };
    let bom = if inputs.worktree_raw.is_some() {
        inputs.worktree_bom
    } else {
        inputs.ours_bom || inputs.theirs_bom || inputs.base_bom
    };
    let mut file = file;
    file.worktree_eol = eol.clone();
    file.bom = bom;

    Ok(MergeDocument {
        file,
        base: base_side,
        ours: ours_side,
        theirs: theirs_side,
        result_text,
        result_line_count,
        worktree_text,
        mapping,
        blocks,
        eol,
        bom,
        notices,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlockChoice {
    Ours,
    Theirs,
    BothOursTheirs,
    BothTheirsOurs,
    Base,
}

pub fn join_replacement_texts(first: &str, second: &str) -> String {
    if first.is_empty() {
        return second.to_string();
    }
    if second.is_empty() {
        return first.to_string();
    }
    if first.ends_with('\n') {
        format!("{first}{second}")
    } else {
        format!("{first}\n{second}")
    }
}

pub fn choice_text(block: &ConflictBlock, choice: BlockChoice) -> Option<String> {
    match choice {
        BlockChoice::Ours => Some(block.ours_text.clone()),
        BlockChoice::Theirs => Some(block.theirs_text.clone()),
        BlockChoice::BothOursTheirs => {
            Some(join_replacement_texts(&block.ours_text, &block.theirs_text))
        }
        BlockChoice::BothTheirsOurs => {
            Some(join_replacement_texts(&block.theirs_text, &block.ours_text))
        }
        BlockChoice::Base => block.base_text.clone(),
    }
}

/// Replaces a line range in a normalized result document. Used by unit tests and
/// as the reference behavior for the CodeMirror editor's replacement helper.
pub fn replace_block_lines(
    result_text: &str,
    range: LineRange,
    replacement: &str,
) -> Result<String> {
    let mut lines = split_normalized_lines(result_text);
    if range.start > range.end || range.end > lines.len() {
        return Err(GitError::InvalidInput {
            message: "Conflict block range is out of bounds.".into(),
        });
    }
    let replacement = normalize_editor_text(replacement);
    let mut repl = split_normalized_lines(&replacement);
    if !repl.is_empty()
        && range.end < lines.len()
        && let Some(last) = repl.last_mut()
        && !last.has_newline
    {
        last.has_newline = true;
    }
    if range.start > 0
        && !lines[range.start - 1].has_newline
        && (!repl.is_empty() || range.end < lines.len())
    {
        lines[range.start - 1].has_newline = true;
    }
    lines.splice(range.start..range.end, repl);
    Ok(render_normalized_lines(&lines))
}

pub fn snapshot_matches(current: &ConflictSnapshot, provided: &str) -> bool {
    !provided.is_empty() && current.snapshot_id == provided
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::ConflictKind;

    fn dummy_file(marker_size: usize) -> ConflictFile {
        let snapshot = ConflictSnapshot {
            repo_identity: "repo".into(),
            path: "f.txt".into(),
            conflict_kind: ConflictKind::BothModified,
            base_oid: Some("a".into()),
            ours_oid: Some("b".into()),
            theirs_oid: Some("c".into()),
            base_mode: Some(0o100644),
            ours_mode: Some(0o100644),
            theirs_mode: Some(0o100644),
            worktree_exists: true,
            worktree_kind: super::super::types::WorktreeEntryKind::File,
            worktree_sha256: Some("d".into()),
            operation_context: "ctx".into(),
            snapshot_id: "snap".into(),
        };
        ConflictFile {
            path: "f.txt".into(),
            conflict_kind: ConflictKind::BothModified,
            content_kind: super::super::types::ConflictContentKind::Text,
            can_text_merge: true,
            editable: true,
            is_binary: false,
            is_large: false,
            size_limit: super::super::types::MAX_CONFLICT_MERGE_BYTES,
            line_limit: super::super::types::MAX_CONFLICT_MERGE_LINES,
            unsupported_reason: None,
            base: super::super::types::StageInfo::absent(),
            ours: super::super::types::StageInfo::absent(),
            theirs: super::super::types::StageInfo::absent(),
            worktree: super::super::types::WorktreeFileInfo::missing(),
            snapshot,
            sources: super::super::types::ConflictSourceLabels {
                operation_kind: None,
                operation_label: "Conflict".into(),
                interactive: false,
                progress_current: None,
                progress_total: None,
                ours: super::super::types::ConflictSideLabel {
                    stage: 2,
                    short: "Ours".into(),
                    title: "Ours".into(),
                    description: "Ours".into(),
                    present: true,
                },
                theirs: super::super::types::ConflictSideLabel {
                    stage: 3,
                    short: "Theirs".into(),
                    title: "Theirs".into(),
                    description: "Theirs".into(),
                    present: true,
                },
                note: String::new(),
            },
            marker_size,
            worktree_eol: EolSummary::default(),
            bom: false,
            lfs_meta: None,
        }
    }

    #[test]
    fn splits_crlf_lf_and_unterminated_lines() {
        let raw = split_raw_lines("a\r\nb\nc");
        assert_eq!(raw.len(), 3);
        assert_eq!(raw[0].content, "a");
        assert_eq!(raw[0].eol, LineEnding::CrLf);
        assert_eq!(raw[1].content, "b");
        assert_eq!(raw[1].eol, LineEnding::Lf);
        assert_eq!(raw[2].content, "c");
        assert_eq!(raw[2].eol, LineEnding::None);
        assert!(split_raw_lines("").is_empty());
        assert_eq!(split_raw_lines("a\n").len(), 1);
        assert_eq!(split_raw_lines("a\n\n").len(), 2);
        let (_, _, summary) = normalize_stage_text("a\r\nb\r\n");
        assert_eq!(summary.style, EolStyle::CrLf);
        assert_eq!(summary.crlf_count, 2);
        assert_eq!(summary.ends_with_newline, Some(true));
        let (_, _, mixed) = normalize_stage_text("a\r\nb\nc");
        assert_eq!(mixed.style, EolStyle::Mixed);
        assert_eq!(mixed.ends_with_newline, Some(false));
    }

    #[test]
    fn merges_non_overlapping_and_identical_changes_without_conflicts() {
        let core = build_merge_core(
            "one\ntwo\nthree\nfour\n",
            "ONE\ntwo\nthree\nfour\n",
            "one\ntwo\nthree\nFOUR\n",
            true,
            7,
        );
        assert!(core.blocks.is_empty());
        assert_eq!(core.generated_text, "ONE\ntwo\nthree\nFOUR\n");

        let same = build_merge_core("a\nb\nc\n", "a\nB\nc\n", "a\nB\nc\n", true, 7);
        assert!(same.blocks.is_empty());
        assert_eq!(same.generated_text, "a\nB\nc\n");
    }

    #[test]
    fn creates_structured_conflict_blocks_with_side_ranges() {
        let core = build_merge_core(
            "one\ntwo\nthree\n",
            "one\nours\nthree\n",
            "one\ntheirs\nthree\n",
            true,
            7,
        );
        assert_eq!(core.blocks.len(), 1);
        let block = &core.blocks[0].block;
        assert_eq!(block.base_range, Some(LineRange::new(1, 2)));
        assert_eq!(block.ours_range, LineRange::new(1, 2));
        assert_eq!(block.theirs_range, LineRange::new(1, 2));
        assert_eq!(block.base_text.as_deref(), Some("two\n"));
        assert_eq!(block.ours_text, "ours\n");
        assert_eq!(block.theirs_text, "theirs\n");
        assert!(block.id.starts_with("conflict-001-"));
        assert!(core.generated_text.contains("<<<<<<< Ours (stage 2)"));
        assert!(core.generated_text.contains("=======\n"));
        assert!(core.generated_text.contains(">>>>>>> Theirs (stage 3)"));
    }

    #[test]
    fn handles_both_added_without_base_stage() {
        let core = build_merge_core("", "alpha\n", "beta\n", false, 7);
        assert_eq!(core.blocks.len(), 1);
        let block = &core.blocks[0].block;
        assert_eq!(block.base_range, None);
        assert_eq!(block.base_text, None);
        assert_eq!(block.ours_text, "alpha\n");
        assert_eq!(block.theirs_text, "beta\n");
        let same = build_merge_core("", "same\n", "same\n", false, 7);
        assert!(same.blocks.is_empty());
        assert_eq!(same.generated_text, "same\n");
    }

    #[test]
    fn handles_start_end_and_consecutive_conflicts() {
        let core = build_merge_core(
            "a\nb\nc\nd\ne\n",
            "A\nb\nc\nd\nE\n",
            "X\nb\nc\nd\nY\n",
            true,
            7,
        );
        assert_eq!(core.blocks.len(), 2);
        assert_eq!(core.blocks[0].block.base_range, Some(LineRange::new(0, 1)));
        assert_eq!(core.blocks[1].block.base_range, Some(LineRange::new(4, 5)));
        assert_eq!(core.blocks[0].block.ours_range, LineRange::new(0, 1));
        assert_eq!(core.blocks[1].block.ours_range, LineRange::new(4, 5));
        let range0 = core.blocks[0].block.result_range.unwrap();
        let range1 = core.blocks[1].block.result_range.unwrap();
        assert_eq!(range0.start, 0);
        assert!(range1.start > range0.end);
        // Consecutive/adjacent changes at a base boundary conflict like Git xdiff.
        let consecutive = build_merge_core("a\nb\n", "A\nb\n", "a\nB\n", true, 7);
        assert_eq!(consecutive.blocks.len(), 1);
        assert_eq!(
            consecutive.blocks[0].block.base_range,
            Some(LineRange::new(0, 2))
        );
    }

    #[test]
    fn preserves_unterminated_final_line_and_eol_in_clean_regions() {
        let core = build_merge_core("a\nb", "A\nb", "a\nb", true, 7);
        assert!(core.blocks.is_empty());
        assert_eq!(core.generated_text, "A\nb");
        let crlf = build_merge_core("a\r\nb\r\n", "A\r\nb\r\n", "a\r\nb\r\n", true, 7);
        assert!(crlf.blocks.is_empty());
        assert_eq!(crlf.generated_text, "A\nb\n");
    }

    #[test]
    fn marker_detection_counts_well_formed_blocks_and_ignores_plain_lines() {
        let text = "code\n<<<<<<< Ours (stage 2)\na\n=======\nb\n>>>>>>> Theirs (stage 3)\nend\n";
        assert_eq!(count_conflict_marker_blocks(text, 7), 1);
        assert_eq!(count_conflict_marker_blocks("const x = '<<<<<<<';\n", 7), 0);
        let custom = "xxxxxxxx\nleft\n========\nright\nxxxxxxxx\n";
        // marker size 8 requires 8 marker chars, so this is not a valid block.
        assert_eq!(count_conflict_marker_blocks(custom, 8), 0);
        let custom = "<<<<<<<< O\nleft\n========\nright\n>>>>>>>> T\n";
        assert_eq!(count_conflict_marker_blocks(custom, 8), 1);
    }

    #[test]
    fn apply_choices_and_reset_block_reference_behavior() {
        let core = build_merge_core(
            "one\ntwo\nthree\n",
            "one\nours\nthree\n",
            "one\ntheirs\nthree\n",
            true,
            7,
        );
        let block = &core.blocks[0].block;
        let range = block.result_range.unwrap();
        let ours = replace_block_lines(
            &core.generated_text,
            range,
            &choice_text(block, BlockChoice::Ours).unwrap(),
        )
        .unwrap();
        assert_eq!(ours, "one\nours\nthree\n");
        let theirs = replace_block_lines(
            &core.generated_text,
            range,
            &choice_text(block, BlockChoice::Theirs).unwrap(),
        )
        .unwrap();
        assert_eq!(theirs, "one\ntheirs\nthree\n");
        let both = replace_block_lines(
            &core.generated_text,
            range,
            &choice_text(block, BlockChoice::BothOursTheirs).unwrap(),
        )
        .unwrap();
        assert_eq!(both, "one\nours\ntheirs\nthree\n");
        let both_rev = replace_block_lines(
            &core.generated_text,
            range,
            &choice_text(block, BlockChoice::BothTheirsOurs).unwrap(),
        )
        .unwrap();
        assert_eq!(both_rev, "one\ntheirs\nours\nthree\n");
        let base = replace_block_lines(
            &core.generated_text,
            range,
            &choice_text(block, BlockChoice::Base).unwrap(),
        )
        .unwrap();
        assert_eq!(base, "one\ntwo\nthree\n");
    }

    #[test]
    fn maps_preserved_worktree_content_and_keeps_manual_edits() {
        let file = dummy_file(7);
        let base = "one\ntwo\nthree\n";
        let ours = "one\nours\nthree\n";
        let theirs = "one\ntheirs\nthree\n";
        let worktree = "heading\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\ntail\n";
        let doc = build_merge_document(
            file,
            MergeRawInputs {
                base_raw: Some(base),
                ours_raw: ours,
                theirs_raw: theirs,
                worktree_raw: Some(worktree),
                use_worktree: true,
                base_bom: false,
                ours_bom: false,
                theirs_bom: false,
                worktree_bom: false,
                conflict_style: ConflictStyleConfig::Merge,
            },
        )
        .unwrap();
        assert_eq!(doc.mapping, DocumentMapping::Worktree);
        assert_eq!(doc.result_text, worktree);
        assert_eq!(doc.blocks.len(), 1);
        let range = doc.blocks[0].result_range.unwrap();
        assert_eq!(range, LineRange::new(1, 6));
        assert!(!doc.blocks[0].assumed_resolved);
        let lines = split_normalized_lines(&doc.result_text);
        let lines: Vec<String> = lines.into_iter().map(|l| l.content).collect();
        assert_eq!(
            parse_conflict_markers(&lines, 7)[0].ours_lines,
            vec!["ours".to_string()]
        );

        // After external resolution, mapping is manual and text is preserved.
        let resolved = "heading\nmanual resolution\ntail\n";
        let doc2 = build_merge_document(
            dummy_file(7),
            MergeRawInputs {
                base_raw: Some(base),
                ours_raw: ours,
                theirs_raw: theirs,
                worktree_raw: Some(resolved),
                use_worktree: true,
                base_bom: false,
                ours_bom: false,
                theirs_bom: false,
                worktree_bom: false,
                conflict_style: ConflictStyleConfig::Merge,
            },
        )
        .unwrap();
        assert_eq!(doc2.mapping, DocumentMapping::Manual);
        assert_eq!(doc2.result_text, resolved);
        assert!(doc2.blocks[0].result_range.is_none());
        assert!(!doc2.notices.is_empty());
    }

    #[test]
    fn partial_progress_with_repeated_sides_does_not_guess_the_base() {
        let worktree = "manual first\nb\nc\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> side\n";
        let doc = build_merge_document(
            dummy_file(7),
            MergeRawInputs {
                base_raw: Some("first\nb\nc\nlast\n"),
                ours_raw: "ours\nb\nc\nours\n",
                theirs_raw: "theirs\nb\nc\ntheirs\n",
                worktree_raw: Some(worktree),
                use_worktree: true,
                base_bom: false,
                ours_bom: false,
                theirs_bom: false,
                worktree_bom: false,
                conflict_style: ConflictStyleConfig::Merge,
            },
        )
        .unwrap();
        assert_eq!(doc.blocks.len(), 2);
        assert_eq!(doc.result_text, worktree);
        assert_eq!(doc.mapping, DocumentMapping::Manual);
        assert!(doc.blocks.iter().all(|block| block.result_range.is_none()));
    }

    #[test]
    fn maps_partial_progress_and_assumes_removed_blocks_resolved() {
        let generated =
            build_merge_core("a\nb\nc\n", "A\nb\nc\n", "X\nb\nc\n", true, 7).generated_text;
        assert!(generated.contains("<<<<<<<"));
        // Two conflicts: first removed/resolved, second remains.
        let core = build_merge_core("a\nb\nc\nd\n", "A\nb\nc\nD\n", "X\nb\nc\nY\n", true, 7);
        assert_eq!(core.blocks.len(), 2);
        let resolved_first = replace_block_lines(
            &core.generated_text,
            core.blocks[0].block.result_range.unwrap(),
            "manualA\n",
        )
        .unwrap();
        let doc = build_merge_document(
            dummy_file(7),
            MergeRawInputs {
                base_raw: Some("a\nb\nc\nd\n"),
                ours_raw: "A\nb\nc\nD\n",
                theirs_raw: "X\nb\nc\nY\n",
                worktree_raw: Some(&resolved_first),
                use_worktree: true,
                base_bom: false,
                ours_bom: false,
                theirs_bom: false,
                worktree_bom: false,
                conflict_style: ConflictStyleConfig::Merge,
            },
        )
        .unwrap();
        assert_eq!(doc.blocks.len(), 2);
        assert!(doc.blocks[0].assumed_resolved);
        assert!(!doc.blocks[1].assumed_resolved);
        assert!(doc.blocks[0].result_range.is_none());
        assert!(doc.blocks[1].result_range.is_some());
    }

    #[test]
    fn missing_worktree_uses_generated_mapping_and_reset_overrides_worktree() {
        let doc = build_merge_document(
            dummy_file(7),
            MergeRawInputs {
                base_raw: Some("a\n"),
                ours_raw: "o\n",
                theirs_raw: "t\n",
                worktree_raw: None,
                use_worktree: true,
                base_bom: false,
                ours_bom: false,
                theirs_bom: false,
                worktree_bom: false,
                conflict_style: ConflictStyleConfig::Merge,
            },
        )
        .unwrap();
        assert_eq!(doc.mapping, DocumentMapping::Generated);
        assert!(doc.blocks[0].result_range.is_some());
        assert!(!doc.notices.is_empty());

        let reset = build_merge_document(
            dummy_file(7),
            MergeRawInputs {
                base_raw: Some("a\n"),
                ours_raw: "o\n",
                theirs_raw: "t\n",
                worktree_raw: Some("manually resolved"),
                use_worktree: false,
                base_bom: false,
                ours_bom: false,
                theirs_bom: false,
                worktree_bom: false,
                conflict_style: ConflictStyleConfig::Merge,
            },
        )
        .unwrap();
        assert_eq!(reset.mapping, DocumentMapping::Generated);
        assert!(reset.result_text.contains("<<<<<<< Ours (stage 2)"));
        assert!(reset.blocks[0].result_range.is_some());
    }

    #[test]
    fn parses_diff3_zdiff3_and_custom_marker_sizes() {
        let diff3 = [
            "<<<<<<< HEAD",
            "ours",
            "||||||| base",
            "ancestor",
            "=======",
            "theirs",
            ">>>>>>> side",
        ];
        let parsed = parse_conflict_markers(
            &diff3
                .iter()
                .map(|line| line.to_string())
                .collect::<Vec<_>>(),
            7,
        );
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].ours_lines, vec!["ours".to_string()]);
        assert_eq!(parsed[0].theirs_lines, vec!["theirs".to_string()]);
        assert_eq!(parsed[0].base_lines, Some(vec!["ancestor".to_string()]));

        // zdiff3 uses the same three markers with a trimmed common ancestor.
        let zdiff3 = [
            "<<<<<<< ours",
            "common",
            "ours only",
            "||||||| base",
            "common",
            "=======",
            "common",
            "theirs only",
            ">>>>>>> theirs",
        ];
        let parsed_zdiff3 = parse_conflict_markers(
            &zdiff3
                .iter()
                .map(|line| line.to_string())
                .collect::<Vec<_>>(),
            7,
        );
        assert_eq!(parsed_zdiff3.len(), 1);
        assert_eq!(
            parsed_zdiff3[0].ours_lines,
            vec!["common".to_string(), "ours only".to_string()]
        );
        assert_eq!(
            parsed_zdiff3[0].theirs_lines,
            vec!["common".to_string(), "theirs only".to_string()]
        );

        let custom = [
            ">>>>>>>>>> theirs",
            "ours",
            "==========",
            "theirs",
            "<<<<<<<<<< ours",
        ];
        // Out-of-order markers are not a conflict block.
        let lines: Vec<String> = custom.iter().map(|s| s.to_string()).collect();
        assert!(parse_conflict_markers(&lines, 10).is_empty());
        let custom_ok = [
            "<<<<<<<<<< ours",
            "ours",
            "==========",
            "theirs",
            ">>>>>>>>>> theirs",
        ];
        let lines: Vec<String> = custom_ok.iter().map(|s| s.to_string()).collect();
        assert_eq!(parse_conflict_markers(&lines, 10).len(), 1);
        assert_eq!(parse_conflict_markers(&lines, 7).len(), 0);
    }

    #[test]
    fn diff3_worktree_markers_map_to_computed_blocks_and_custom_marker_size() {
        let base = "a\nb\nc\n";
        let ours = "A\nb\nC\n";
        let theirs = "X\nb\nY\n";
        let worktree = "<<<<<<< HEAD\nA\n||||||| base\na\n=======\nX\n>>>>>>> side\nb\n<<<<<<< HEAD\nC\n||||||| base\nc\n=======\nY\n>>>>>>> side\n";
        let doc = build_merge_document(
            dummy_file(7),
            MergeRawInputs {
                base_raw: Some(base),
                ours_raw: ours,
                theirs_raw: theirs,
                worktree_raw: Some(worktree),
                use_worktree: true,
                base_bom: false,
                ours_bom: false,
                theirs_bom: false,
                worktree_bom: false,
                conflict_style: ConflictStyleConfig::Diff3,
            },
        )
        .unwrap();
        assert_eq!(doc.mapping, DocumentMapping::Worktree);
        assert_eq!(doc.blocks.len(), 2);
        assert!(doc.blocks.iter().all(|block| block.result_range.is_some()));
        assert_eq!(doc.blocks[0].result_range, Some(LineRange::new(0, 7)));
        assert_eq!(doc.blocks[1].result_range, Some(LineRange::new(8, 15)));

        let custom_worktree = "<<<<<<<<<< OURS\nA\n==========\nX\n>>>>>>>>>> THEIRS\nb\n";
        let custom = build_merge_document(
            dummy_file(10),
            MergeRawInputs {
                base_raw: Some("a\nb\n"),
                ours_raw: "A\nb\n",
                theirs_raw: "X\nb\n",
                worktree_raw: Some(custom_worktree),
                use_worktree: true,
                base_bom: false,
                ours_bom: false,
                theirs_bom: false,
                worktree_bom: false,
                conflict_style: ConflictStyleConfig::Merge,
            },
        )
        .unwrap();
        assert_eq!(custom.mapping, DocumentMapping::Worktree);
        assert_eq!(custom.blocks[0].result_range, Some(LineRange::new(0, 5)));
    }

    #[test]
    fn marker_like_text_in_file_body_does_not_change_computed_blocks() {
        let base = "head\nnormal\n";
        let ours = "head\n<<<<<<< legit string\n=======\n>>>>>>> legit\n";
        let theirs = "head\nother\n";
        let core = build_merge_core(base, ours, theirs, true, 7);
        assert_eq!(core.blocks.len(), 1);
        assert_eq!(
            core.blocks[0].block.ours_text,
            "<<<<<<< legit string\n=======\n>>>>>>> legit\n"
        );
        assert_eq!(core.blocks[0].block.theirs_text, "other\n");
        // A full marker-like triple inside content may trigger the conservative
        // confirmation safeguard, but the computed merge block stays authoritative.
        assert!(count_conflict_marker_blocks(&core.generated_text, 7) >= 1);
    }

    #[test]
    fn replaces_block_at_eof_without_final_newline() {
        let text = "x\n<<<<<<< Ours (stage 2)\na\n=======\nb\n>>>>>>> Theirs (stage 3)";
        let range = LineRange::new(1, 6);
        let replaced = replace_block_lines(text, range, "only").unwrap();
        assert_eq!(replaced, "x\nonly");
        let empty = replace_block_lines(text, range, "").unwrap();
        assert_eq!(empty, "x\n");
    }
}
