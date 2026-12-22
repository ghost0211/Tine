import { invoke, isTauri } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type {
  AppError,
  CommandLogEntry,
  GitEnvironment,
  GraphPage,
  GraphQuery,
  OpenedRepo,
  StatusSummary,
} from "./types";

export function normalizeAppError(err: unknown): AppError {
  if (typeof err === "object" && err !== null && "code" in err && "message" in err) {
    return err as AppError;
  }
  return {
    code: "internalError",
    message: err instanceof Error ? err.message : String(err),
    command: null,
    exitCode: null,
    stderr: null,
    retryable: false,
  };
}

function ensureTauriRuntime(): void {
  if (!isTauri()) {
    const err: AppError = {
      code: "internalError",
      message: "Tine backend is only available inside the Tauri desktop window (`pnpm tauri dev`).",
      command: null,
      exitCode: null,
      stderr: null,
      retryable: false,
    };
    throw err;
  }
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  ensureTauriRuntime();
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw normalizeAppError(err);
  }
}

export const ipc = {
  isDesktop: (): boolean => isTauri(),

  pickDirectory: async (): Promise<string | null> => {
    ensureTauriRuntime();
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: "Open Git Repository",
    });
    return typeof selected === "string" ? selected : null;
  },

  detectGitEnv: (customPath?: string): Promise<GitEnvironment> =>
    call<GitEnvironment>("detect_git_env", { customPath: customPath ?? null }),

  openRepo: (path: string): Promise<OpenedRepo> =>
    call<OpenedRepo>("open_repo", { path }),

  closeRepo: (repoId: string): Promise<void> =>
    call<void>("close_repo", { repoId }),

  getRepoOverview: (repoId: string): Promise<OpenedRepo> =>
    call<OpenedRepo>("get_repo_overview", { repoId }),

  getStatus: (repoId: string): Promise<StatusSummary> =>
    call<StatusSummary>("get_status", { repoId }),

  startGraphSession: (
    repoId: string,
    query: GraphQuery,
    pageSize = 200,
  ): Promise<GraphPage> =>
    call<GraphPage>("start_graph_session", { repoId, query, pageSize }),

  getGraphNextPage: (sessionId: string, pageSize = 200): Promise<GraphPage> =>
    call<GraphPage>("get_graph_next_page", { sessionId, pageSize }),

  getCommandLog: (): Promise<CommandLogEntry[]> =>
    call<CommandLogEntry[]>("get_command_log"),

  clearCommandLog: (): Promise<void> =>
    call<void>("clear_command_log"),
};
