use crate::types::{CommitSummary, GraphRow, LaneSegment, SegmentKind};

pub const PALETTE_SIZE: u8 = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
struct ActiveLane {
    expected_oid: String,
    color: u8,
}

/// Stateful incremental lane allocator for commit graphs.
///
/// Guarantees identical output whether commits are fed all at once or
/// incrementally across paginated graph requests.
#[derive(Debug, Clone, Default)]
pub struct LaneAllocator {
    lanes: Vec<Option<ActiveLane>>,
    next_color: u8,
    next_index: usize,
    max_columns: usize,
}

impl LaneAllocator {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn max_columns(&self) -> usize {
        self.max_columns
    }

    pub fn next_index(&self) -> usize {
        self.next_index
    }

    fn allocate_free_column(&mut self) -> usize {
        if let Some(pos) = self.lanes.iter().position(Option::is_none) {
            pos
        } else {
            self.lanes.push(None);
            self.lanes.len() - 1
        }
    }

    fn pick_color(&mut self, col: usize) -> u8 {
        let left_color = col
            .checked_sub(1)
            .and_then(|i| self.lanes.get(i))
            .and_then(|s| s.as_ref())
            .map(|l| l.color);
        let right_color = self
            .lanes
            .get(col + 1)
            .and_then(|s| s.as_ref())
            .map(|l| l.color);

        for _ in 0..PALETTE_SIZE {
            let candidate = self.next_color % PALETTE_SIZE;
            self.next_color = (self.next_color + 1) % PALETTE_SIZE;
            if Some(candidate) != left_color && Some(candidate) != right_color {
                return candidate;
            }
        }
        let fallback = self.next_color % PALETTE_SIZE;
        self.next_color = (self.next_color + 1) % PALETTE_SIZE;
        fallback
    }

    pub fn push_commit(&mut self, commit: CommitSummary) -> GraphRow {
        let matched_cols: Vec<usize> = self
            .lanes
            .iter()
            .enumerate()
            .filter_map(|(col, slot)| {
                slot.as_ref()
                    .filter(|lane| lane.expected_oid == commit.oid)
                    .map(|_| col)
            })
            .collect();

        let (node_column, node_color) = if let Some(&first_col) = matched_cols.first() {
            let color = self.lanes[first_col]
                .as_ref()
                .expect("matched lane exists")
                .color;
            (first_col, color)
        } else {
            let col = self.allocate_free_column();
            let color = self.pick_color(col);
            (col, color)
        };

        // Top half: segments from y = 0 to y = H / 2
        let mut incoming_lanes = Vec::with_capacity(self.lanes.len());
        for (col, slot) in self.lanes.iter().enumerate() {
            if let Some(lane) = slot {
                if lane.expected_oid == commit.oid {
                    let kind = if col == node_column {
                        SegmentKind::Straight
                    } else {
                        SegmentKind::MergeIn
                    };
                    incoming_lanes.push(LaneSegment {
                        from_col: col,
                        to_col: node_column,
                        color: lane.color,
                        kind,
                    });
                } else {
                    incoming_lanes.push(LaneSegment {
                        from_col: col,
                        to_col: col,
                        color: lane.color,
                        kind: SegmentKind::Straight,
                    });
                }
            }
        }

        // Release all lanes consumed by this commit
        for col in matched_cols {
            self.lanes[col] = None;
        }
        if node_column >= self.lanes.len() {
            self.lanes.resize(node_column + 1, None);
        }

        // Bottom half: start with surviving pass-through lanes
        let mut outgoing_lanes = Vec::with_capacity(self.lanes.len() + commit.parents.len());
        for (col, slot) in self.lanes.iter().enumerate() {
            if let Some(lane) = slot {
                outgoing_lanes.push(LaneSegment {
                    from_col: col,
                    to_col: col,
                    color: lane.color,
                    kind: SegmentKind::Straight,
                });
            }
        }

        // Deduplicate parent OIDs while preserving order
        let mut unique_parents: Vec<&str> = Vec::with_capacity(commit.parents.len());
        for p in &commit.parents {
            if !unique_parents.contains(&p.as_str()) {
                unique_parents.push(p.as_str());
            }
        }

        for (p_idx, parent_oid) in unique_parents.into_iter().enumerate() {
            if let Some(existing_col) = self.lanes.iter().position(|slot| {
                slot.as_ref()
                    .is_some_and(|lane| lane.expected_oid == parent_oid)
            }) {
                let seg_color = if p_idx == 0 {
                    node_color
                } else {
                    self.lanes[existing_col]
                        .as_ref()
                        .expect("existing lane")
                        .color
                };
                let kind = if existing_col == node_column {
                    SegmentKind::Straight
                } else {
                    SegmentKind::BranchOut
                };
                outgoing_lanes.push(LaneSegment {
                    from_col: node_column,
                    to_col: existing_col,
                    color: seg_color,
                    kind,
                });
            } else if p_idx == 0 && self.lanes[node_column].is_none() {
                self.lanes[node_column] = Some(ActiveLane {
                    expected_oid: parent_oid.to_string(),
                    color: node_color,
                });
                outgoing_lanes.push(LaneSegment {
                    from_col: node_column,
                    to_col: node_column,
                    color: node_color,
                    kind: SegmentKind::Straight,
                });
            } else {
                let new_col = self.allocate_free_column();
                let new_color = self.pick_color(new_col);
                self.lanes[new_col] = Some(ActiveLane {
                    expected_oid: parent_oid.to_string(),
                    color: new_color,
                });
                outgoing_lanes.push(LaneSegment {
                    from_col: node_column,
                    to_col: new_col,
                    color: new_color,
                    kind: SegmentKind::BranchOut,
                });
            }
        }

        while self.lanes.last().is_some_and(Option::is_none) {
            self.lanes.pop();
        }

        let mut row_max_col = node_column;
        for seg in incoming_lanes.iter().chain(outgoing_lanes.iter()) {
            row_max_col = row_max_col.max(seg.from_col).max(seg.to_col);
        }
        let row_width = row_max_col + 1;
        self.max_columns = self.max_columns.max(row_width);

        let index = self.next_index;
        self.next_index += 1;
        let is_merge = commit.parents.len() > 1;

        GraphRow {
            index,
            commit,
            node_column,
            node_color,
            is_merge,
            incoming_lanes,
            outgoing_lanes,
            max_columns: self.max_columns,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_commit(oid: &str, parents: &[&str]) -> CommitSummary {
        CommitSummary {
            oid: oid.to_string(),
            short_oid: oid.chars().take(7).collect(),
            parents: parents.iter().map(|s| (*s).to_string()).collect(),
            author_name: "Tester".to_string(),
            author_email: "test@example.com".to_string(),
            commit_time: 1_700_000_000,
            subject: format!("commit {oid}"),
            refs: Vec::new(),
        }
    }

    #[test]
    fn linear_history_stays_on_column_zero_with_constant_color() {
        let mut alloc = LaneAllocator::new();
        let commits = vec![
            mk_commit("c3", &["c2"]),
            mk_commit("c2", &["c1"]),
            mk_commit("c1", &[]),
        ];
        let rows: Vec<GraphRow> = commits.into_iter().map(|c| alloc.push_commit(c)).collect();

        assert_eq!(rows[0].node_column, 0);
        assert_eq!(rows[1].node_column, 0);
        assert_eq!(rows[2].node_column, 0);
        assert_eq!(rows[0].node_color, rows[1].node_color);
        assert_eq!(rows[1].node_color, rows[2].node_color);
        assert!(rows[0].incoming_lanes.is_empty());
        assert!(rows[2].outgoing_lanes.is_empty());
        assert_eq!(alloc.max_columns(), 1);
    }

    #[test]
    fn merge_and_convergence_keep_first_parent_straight_and_continuous() {
        // History (newest first):
        // m1 (parents: b2, f2)
        // f2 (parents: f1)
        // b2 (parents: b1)
        // f1 (parents: b1)
        // b1 (parents: [])
        let commits = vec![
            mk_commit("m1", &["b2", "f2"]),
            mk_commit("f2", &["f1"]),
            mk_commit("b2", &["b1"]),
            mk_commit("f1", &["b1"]),
            mk_commit("b1", &[]),
        ];
        let mut alloc = LaneAllocator::new();
        let rows: Vec<GraphRow> = commits.into_iter().map(|c| alloc.push_commit(c)).collect();

        // Mainline first-parent stays in col 0
        assert_eq!(rows[0].node_column, 0);
        assert!(rows[0].is_merge);
        assert_eq!(rows[1].node_column, 1); // f2
        assert_eq!(rows[2].node_column, 0); // b2
        assert_eq!(rows[3].node_column, 1); // f1
        assert_eq!(rows[4].node_column, 0); // b1

        // Verify strict visual continuity between every consecutive row boundary
        for pair in rows.windows(2) {
            let bottom_cols: std::collections::BTreeSet<usize> =
                pair[0].outgoing_lanes.iter().map(|s| s.to_col).collect();
            let top_cols: std::collections::BTreeSet<usize> =
                pair[1].incoming_lanes.iter().map(|s| s.from_col).collect();
            assert_eq!(
                bottom_cols, top_cols,
                "discontinuity between row {} and {}",
                pair[0].index, pair[1].index
            );
        }
    }

    #[test]
    fn paginated_allocation_matches_single_pass_bit_for_bit() {
        // Complex DAG with multiple branches, merges, and octopus merge
        let commits = vec![
            mk_commit("tip_a", &["octo"]),
            mk_commit("tip_b", &["b1"]),
            mk_commit("octo", &["a2", "b1", "c1"]),
            mk_commit("c1", &["base"]),
            mk_commit("b1", &["base"]),
            mk_commit("a2", &["a1"]),
            mk_commit("a1", &["base"]),
            mk_commit("orphan", &[]),
            mk_commit("base", &[]),
        ];

        let mut single = LaneAllocator::new();
        let single_rows: Vec<GraphRow> = commits
            .iter()
            .cloned()
            .map(|c| single.push_commit(c))
            .collect();

        let mut paged = LaneAllocator::new();
        let mut paged_rows = Vec::new();
        for chunk in commits.chunks(3) {
            for c in chunk {
                paged_rows.push(paged.push_commit(c.clone()));
            }
        }

        assert_eq!(single_rows, paged_rows);
    }
}
