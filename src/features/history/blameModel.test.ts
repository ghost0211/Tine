import { describe, expect, it } from "vitest";
import {
  blameCommitColor,
  blameRowPalette,
  blameTargetKey,
  formatBlameAuthor,
  formatBlameCommitLabel,
  formatBlameDate,
  formatBlameDateTime,
  formatBlameAuthor as authorFormat,
  formatBytes,
  formatRevisionLabel,
  isUncommittedRow,
  sameBlameCommit,
} from "./historyModel";

describe("blame presentation helpers", () => {
  it("formats dates and authors deterministically", () => {
    expect(formatBlameDate(0)).toBe("");
    expect(formatBlameDate(1700000000)).toBe("2023-11-14");
    expect(formatBlameDateTime(1700000000)).toBe("2023-11-14 22:13:20 UTC");
    const commit = {
      oid: "a".repeat(40),
      shortOid: "aaaaaaa",
      authorName: "Alice",
      authorEmail: "alice@example.com",
      authorTime: 1700000000,
      authorTz: "+0000",
      committerName: "Alice",
      committerEmail: "alice@example.com",
      commitTime: 1700000000,
      committerTz: "+0000",
      summary: "subject",
    };
    expect(formatBlameAuthor(commit)).toBe("Alice");
    expect(authorFormat({ ...commit, authorName: "" })).toBe("(unknown author)");
    expect(formatBlameAuthor(null)).toBe("");
    expect(formatBlameCommitLabel(commit)).toBe("aaaaaaa");
    expect(formatBlameCommitLabel({ ...commit, shortOid: "" })).toBe("aaaaaaa");
    expect(formatBlameCommitLabel(null)).toBe("uncommitted");
  });

  it("maps commits to stable muted palettes and never colors uncommitted as a commit", () => {
    expect(blameCommitColor("uncommitted")).toBe(-1);
    const a = blameCommitColor("a".repeat(40));
    expect(blameCommitColor("a".repeat(40))).toBe(a);
    expect(blameRowPalette("uncommitted").background).not.toBe(
      blameRowPalette("a".repeat(40)).background,
    );
    expect(sameBlameCommit("a".repeat(40), "a".repeat(40))).toBe(true);
    expect(sameBlameCommit("a".repeat(40), "b".repeat(40))).toBe(false);
    expect(sameBlameCommit(null, "a".repeat(40))).toBe(false);
    expect(isUncommittedRow({ uncommitted: true })).toBe(true);
    expect(isUncommittedRow({ uncommitted: false })).toBe(false);
    expect(blameTargetKey(null)).toBe("none");
    expect(blameTargetKey({ mode: "worktree", path: "a.ts" })).toBe("worktree:a.ts");
    expect(blameTargetKey({ mode: "commit", oid: "abc", path: "a.ts" })).toBe("commit:abc:a.ts");
  });

  it("formats sizes and fallback labels", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(2048)).toBe("2.0 KiB");
    expect(formatBytes(2 * 1024 * 1024)).toBe("2.00 MiB");
    expect(formatBytes(null)).toBe("unknown size");
    expect(
      formatRevisionLabel({
        oid: "a".repeat(40),
        shortOid: "aaaaaaa",
        path: "src/a.ts",
        label: "HEAD",
      }),
    ).toBe("HEAD aaaaaaa (src/a.ts)");
    expect(formatRevisionLabel(null)).toBe("");
  });
});
