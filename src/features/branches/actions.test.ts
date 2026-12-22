import { describe, expect, it } from "vitest";
import { actionFromForm, trackingName } from "./actions";

describe("reference forms", () => {
  it("uses the chosen commit and respects the switch checkbox", () => {
    const action = { kind: "createBranch", name: "", target: "HEAD", switch: true } as const;
    const form = new FormData();
    form.set("name", " topic/one ");
    form.set("target", "a".repeat(40));
    expect(actionFromForm(action, form)).toEqual({
      kind: "createBranch",
      name: "topic/one",
      target: "a".repeat(40),
      switch: false,
    });
    form.set("switch", "on");
    expect(actionFromForm(action, form)).toMatchObject({ switch: true });
  });

  it("keeps the original name when renaming and deleting", () => {
    const form = new FormData();
    form.set("name", "next");
    expect(actionFromForm({ kind: "renameTag", name: "prev", newName: "" }, form)).toEqual({
      kind: "renameTag",
      name: "prev",
      newName: "next",
    });
    const deleteAction = { kind: "deleteTag", name: "prev" } as const;
    expect(actionFromForm(deleteAction, form)).toEqual(deleteAction);
  });

  it("preserves nested branch names when remotes share a prefix", () => {
    const remotes = ["team", "team/fork"].map((name) => ({ name, fetchUrl: "", pushUrls: [] }));
    expect(trackingName("team/fork/topic/one", remotes)).toBe("topic/one");
    expect(trackingName("upstream/feature/foo", [])).toBe("feature/foo");
    const form = new FormData();
    form.set("name", "mine");
    expect(
      actionFromForm({ kind: "trackBranch", name: "foo", upstream: "upstream/foo" }, form),
    ).toEqual({ kind: "trackBranch", name: "mine", upstream: "upstream/foo" });
  });
});
