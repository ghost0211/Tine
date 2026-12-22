import type { Range } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { conflictStateField } from "./conflictRanges";

export const conflictDecorations = EditorView.decorations.compute(
  [conflictStateField],
  (state) => {
    const editor = state.field(conflictStateField);
    const ranges: Range<Decoration>[] = [];
    for (const block of editor.blocks) {
      if (block.to <= block.from) continue;
      const classes = [
        "cm-conflict-block",
        block.status === "resolved"
          ? "cm-conflict-resolved"
          : "cm-conflict-unresolved",
      ];
      if (block.id === editor.activeBlockId) {
        classes.push("cm-conflict-active");
      }
      ranges.push(
        Decoration.mark({ class: classes.join(" ") }).range(
          block.from,
          block.to,
        ),
      );
    }
    ranges.sort((a, b) => a.from - b.from || a.to - b.to);
    return Decoration.set(ranges, true);
  },
);
