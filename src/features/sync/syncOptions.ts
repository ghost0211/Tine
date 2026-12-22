import type { RemoteInfo, SyncAction } from "@/lib/types";

export function defaultTarget(remotes: RemoteInfo[], upstream: string | null, local: string) {
  const names = remotes.map((r) => r.name);
  const tracked = names
    .filter((name) => upstream?.startsWith(name + "/"))
    .sort((a, b) => b.length - a.length)[0];
  return {
    remote: tracked ?? (names.includes("origin") ? "origin" : (names[0] ?? "")),
    branch: tracked && upstream ? upstream.slice(tracked.length + 1) : local,
  };
}

export function syncAction(kind: SyncAction["kind"], local: string, form: FormData): SyncAction {
  const remote = String(form.get("remote") ?? "");
  const branch = String(form.get("branch") ?? "").trim();
  if (kind === "fetch") return { kind, remote };
  if (kind === "pull") return { kind, remote, local, branch };
  return { kind, remote, local, branch, setUpstream: form.has("track") };
}
