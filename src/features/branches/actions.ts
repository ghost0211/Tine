import type { RefAction, RemoteInfo } from "@/lib/types";

export const titles: Record<RefAction["kind"], string> = {
  createBranch: "Create branch",
  switchBranch: "Switch branch",
  trackBranch: "Track remote branch",
  renameBranch: "Rename branch",
  deleteBranch: "Delete branch",
  createTag: "Create tag",
  renameTag: "Rename tag",
  deleteTag: "Delete tag",
  addRemote: "Add remote",
  renameRemote: "Rename remote",
  setRemoteUrl: "Change remote URL",
  removeRemote: "Remove remote",
};

export function trackingName(upstream: string, remotes: RemoteInfo[]): string {
  const prefix = remotes
    .map((remote) => remote.name + "/")
    .filter((name) => upstream.startsWith(name))
    .sort((a, b) => b.length - a.length)[0];
  return upstream.slice(prefix?.length ?? upstream.indexOf("/") + 1);
}

export function actionFromForm(action: RefAction, form: FormData): RefAction {
  const field = (key: string) => String(form.get(key) ?? "").trim();
  const name = field("name");
  switch (action.kind) {
    case "createBranch":
      return { ...action, name, target: field("target"), switch: form.has("switch") };
    case "createTag":
      return { ...action, name, target: field("target"), message: field("message") };
    case "trackBranch":
      return { ...action, name };
    case "renameBranch":
    case "renameTag":
    case "renameRemote":
      return { ...action, newName: name };
    case "addRemote":
      return { ...action, name, url: field("url") };
    case "setRemoteUrl":
      return { ...action, url: field("url") };
    default:
      return action;
  }
}
