import { describe, expect, it } from "vitest";
import { defaultTarget, syncAction } from "./syncOptions";

describe("repository synchronization", () => {
  const remotes = ["team", "team/fork", "origin"].map((name) => ({
    name,
    fetchUrl: "",
    pushUrls: [],
  }));
  it("chooses a configured upstream and preserves nested branch names", () => {
    expect(defaultTarget(remotes, "team/fork/feat/two", "local")).toEqual({
      remote: "team/fork",
      branch: "feat/two",
    });
    expect(defaultTarget(remotes, null, "topic")).toEqual({ remote: "origin", branch: "topic" });
  });
  it("sets an upstream only when selected and never sends stale push options for pull or fetch", () => {
    const form = new FormData();
    form.set("remote", "origin");
    form.set("branch", " feature/docs ");
    expect(syncAction("push", "main", form)).toMatchObject({ setUpstream: false });
    form.set("track", "on");
    expect(syncAction("push", "main", form)).toEqual({
      kind: "push",
      remote: "origin",
      local: "main",
      branch: "feature/docs",
      setUpstream: true,
    });
    expect(syncAction("pull", "main", form)).toEqual({
      kind: "pull",
      remote: "origin",
      local: "main",
      branch: "feature/docs",
    });
    expect(syncAction("fetch", "main", form)).toEqual({ kind: "fetch", remote: "origin" });
  });
});
