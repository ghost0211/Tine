import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  FolderOpen,
  GitBranch,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  Terminal,
  User,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useI18n, type SettingsTranslationKey } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { validateCustomGitPath } from "@/lib/settingsModel";
import type { GitExecutableSource, GitPathValidation } from "@/lib/types";
import { useSettingsStore } from "@/stores/settingsStore";

interface GitPanelProps {
  disabled: boolean;
}

const SOURCE_LABEL_KEYS: Record<GitExecutableSource, SettingsTranslationKey> = {
  custom: "settings.git.source.custom",
  path: "settings.git.source.path",
  windowsDefault: "settings.git.source.windowsDefault",
};

export function GitPanel({ disabled }: GitPanelProps) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const isDesktop = ipc.isDesktop();

  const git = useSettingsStore((s) => s.git);
  const persistedGitPath = useSettingsStore((s) => s.persistedGit.customGitPath);
  const setCustomGitPath = useSettingsStore((s) => s.setCustomGitPath);
  const resetGit = useSettingsStore((s) => s.resetGit);

  const [draftPath, setDraftPath] = useState(git.customGitPath ?? "");
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] =
    useState<GitPathValidation | null>(null);
  const [pathNotice, setPathNotice] = useState<string | null>(null);
  const [pathError, setPathError] = useState<string | null>(null);
  const [savingPath, setSavingPath] = useState(false);

  // Sync draft input when persisted customGitPath changes externally (e.g. Reset Git Defaults).
  useEffect(() => {
    setDraftPath(git.customGitPath ?? "");
    setValidationResult(null);
    setPathError(null);
  }, [git.customGitPath]);

  const {
    data: gitEnv,
    error: gitEnvError,
    isFetching: gitEnvFetching,
    refetch: refetchGitEnv,
  } = useQuery({
    queryKey: ["gitEnv", persistedGitPath ?? ""],
    queryFn: () => ipc.detectGitEnv(persistedGitPath ?? undefined),
    enabled: isDesktop,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });

  const {
    data: identity,
    error: identityError,
    isLoading: identityLoading,
    refetch: refetchIdentity,
  } = useQuery({
    queryKey: ["globalGitIdentity", gitEnv?.executable ?? ""],
    queryFn: () => ipc.getGlobalGitIdentity(),
    enabled: isDesktop && Boolean(gitEnv?.supported),
    staleTime: 15_000,
    retry: false,
  });

  const [identityBase, setIdentityBase] = useState(identity);
  const [userName, setUserName] = useState("");
  const [userEmail, setUserEmail] = useState("");
  const [identityDirty, setIdentityDirty] = useState(false);
  const [savingIdentity, setSavingIdentity] = useState(false);
  const [identitySaved, setIdentitySaved] = useState(false);
  const [identitySaveError, setIdentitySaveError] = useState<string | null>(
    null,
  );

  useEffect(() => {
    if (!identity || identityDirty) return;
    setIdentityBase(identity);
    setUserName(identity.name ?? "");
    setUserEmail(identity.email ?? "");
    setIdentityDirty(false);
  }, [identity, identityDirty]);

  const handleBrowseExecutable = async () => {
    if (!isDesktop || disabled) return;
    setPathError(null);
    setPathNotice(null);
    try {
      const picked = await ipc.pickFile({
        title: t("settings.git.pickerTitle"),
        defaultPath: draftPath.trim() || gitEnv?.executable || undefined,
      });
      if (picked) {
        setDraftPath(picked);
        setValidationResult(null);
      }
    } catch (err) {
      setPathError(normalizeAppError(err).message);
    }
  };

  const handleValidatePath = async () => {
    if (!isDesktop) return;
    const trimmed = draftPath.trim();
    const checked = validateCustomGitPath(trimmed);
    if (!checked.valid || !checked.value) {
      setPathError(checked.error ?? t("settings.git.status.customError"));
      setValidationResult(null);
      return;
    }
    setValidating(true);
    setPathError(null);
    setPathNotice(null);
    try {
      const result = await ipc.validateGitPath(checked.value);
      setValidationResult(result);
    } catch (err) {
      setValidationResult(null);
      setPathError(normalizeAppError(err).message);
    } finally {
      setValidating(false);
    }
  };

  const handleSaveCustomPath = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    setPathError(null);
    setPathNotice(null);

    const trimmed = draftPath.trim();
    if (!trimmed) {
      await handleClearCustomPath();
      return;
    }

    const checked = validateCustomGitPath(trimmed);
    if (!checked.valid || !checked.value) {
      setPathError(checked.error ?? t("settings.git.status.customError"));
      return;
    }

    setSavingPath(true);
    try {
      await setCustomGitPath(checked.value);
      const { gitSaveStatus, gitSaveError } = useSettingsStore.getState();
      if (gitSaveStatus === "error") {
        setPathError(gitSaveError ?? t("settings.saveFailed"));
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ["gitEnv"] });
      await queryClient.invalidateQueries({ queryKey: ["globalGitIdentity"] });
      await queryClient.invalidateQueries({ queryKey: ["diagnosticsInfo"] });
      setPathNotice(t("settings.git.pathApplied"));
    } catch (err) {
      setPathError(normalizeAppError(err).message);
    } finally {
      setSavingPath(false);
    }
  };

  const handleClearCustomPath = async () => {
    if (disabled) return;
    setSavingPath(true);
    setPathError(null);
    setPathNotice(null);
    setValidationResult(null);
    try {
      await resetGit();
      const { gitSaveStatus, gitSaveError } = useSettingsStore.getState();
      if (gitSaveStatus === "error") {
        setPathError(gitSaveError ?? t("settings.saveFailed"));
        return;
      }
      setDraftPath("");
      await queryClient.invalidateQueries({ queryKey: ["gitEnv"] });
      await queryClient.invalidateQueries({ queryKey: ["globalGitIdentity"] });
      await queryClient.invalidateQueries({ queryKey: ["diagnosticsInfo"] });
      setPathNotice(t("settings.git.autoDetectActive"));
    } catch (err) {
      setPathError(normalizeAppError(err).message);
    } finally {
      setSavingPath(false);
    }
  };

  const handleSaveIdentity = async (event: FormEvent) => {
    event.preventDefault();
    if (!isDesktop || savingIdentity || !identityBase) return;
    setSavingIdentity(true);
    setIdentitySaveError(null);
    setIdentitySaved(false);
    try {
      const updated = await ipc.setGlobalGitIdentity(identityBase, userName, userEmail);
      queryClient.setQueryData(
        ["globalGitIdentity", gitEnv?.executable ?? ""],
        updated,
      );
      setUserName(updated.name ?? "");
      setUserEmail(updated.email ?? "");
      setIdentityDirty(false);
      setIdentitySaved(true);
      void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
    } catch (err) {
      const error = normalizeAppError(err);
      setIdentitySaveError(error.message);
      if (error.code === "staleSnapshot") {
        await refetchIdentity();
        setIdentityDirty(false);
      }
    } finally {
      setSavingIdentity(false);
    }
  };

  const gitSource: GitExecutableSource = gitEnv?.source ?? "path";
  const hasCustomPathDiff = draftPath.trim() !== (git.customGitPath ?? "");

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-sm font-semibold text-text-strong">
          {t("settings.git.title")}
        </h3>
        <p className="mt-0.5 text-caption text-text-muted">
          {t("settings.git.description")}
        </p>
      </div>

      {/* Section 1: Git Executable Status & Custom Path */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="flex items-center gap-1.5 text-xs font-semibold text-text-strong">
              <Terminal className="h-3.5 w-3.5 text-accent-icon" />
              {t("settings.git.executableSection")}
            </h4>
            <p className="mt-0.5 text-caption text-text-muted">
              {t("settings.git.executableDesc")}
            </p>
          </div>
          {isDesktop && (
            <button
              type="button"
              disabled={gitEnvFetching}
              onClick={() => {
                void refetchGitEnv();
                void refetchIdentity();
              }}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border-strong bg-control-bg px-2.5 py-1 text-caption font-medium text-text-secondary transition hover:bg-control-hover hover:text-text-strong disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3 w-3 ${gitEnvFetching ? "animate-spin text-accent-icon" : ""}`}
              />
              {t("settings.git.redetect")}
            </button>
          )}
        </div>

        {/* Active Git Environment Summary Card */}
        {!isDesktop ? (
          <div className="rounded-lg border border-border bg-surface p-3 text-caption text-text-muted">
            {t("common.error.desktopOnly")}
          </div>
        ) : (
          <div className="space-y-2.5 rounded-lg border border-border bg-surface p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitBranch className="h-4 w-4 text-accent-icon" />
                {gitEnv ? (
                  <span
                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-micro font-semibold ${
                      gitEnv.customPathError
                        ? "border-warning-border bg-warning-soft text-warning-text"
                        : gitEnv.supported
                          ? "border-success-border bg-success-soft text-success-text"
                          : "border-danger-border bg-danger-soft text-danger-text"
                    }`}
                  >
                    {gitEnv.customPathError
                      ? t("settings.git.status.customError")
                      : gitEnv.supported
                        ? t("settings.git.status.ready", {
                            minVersion: gitEnv.minSupported,
                          })
                        : t("settings.git.status.outdated", {
                            minVersion: gitEnv.minSupported,
                          })}
                  </span>
                ) : gitEnvFetching ? (
                  <span className="inline-flex items-center gap-1 text-caption text-text-muted">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-icon" />
                    {t("common.checking")}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded border border-danger-border bg-danger-soft px-1.5 py-0.5 text-micro font-semibold text-danger-text">
                    {t("settings.git.status.missing")}
                  </span>
                )}
              </div>

              {gitEnv && (
                <span className="rounded border border-border bg-surface-subtle px-2 py-0.5 text-micro font-medium text-text-secondary">
                  {t("settings.git.sourceLabel")}:{" "}
                  {t(SOURCE_LABEL_KEYS[gitSource])}
                </span>
              )}
            </div>

            {gitEnv && (
              <dl className="grid grid-cols-1 gap-2 border-t border-border-subtle pt-2.5 sm:grid-cols-2">
                <div className="min-w-0">
                  <dt className="text-micro text-text-faint">
                    {t("settings.git.detectedVersion")}
                  </dt>
                  <dd className="mt-0.5 truncate font-mono text-caption text-text-strong">
                    {gitEnv.versionRaw}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-micro text-text-faint">
                    {t("settings.git.resolvedPath")}
                  </dt>
                  <dd
                    className="mt-0.5 truncate font-mono text-caption text-text"
                    title={gitEnv.executable}
                  >
                    {gitEnv.executable}
                  </dd>
                </div>
              </dl>
            )}

            {gitEnv?.customPathError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-warning-border bg-warning-soft px-2.5 py-2 text-caption text-warning-text"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
                <span className="min-w-0 break-words">
                  {gitEnv.customPathError}
                </span>
              </div>
            )}

            {gitEnvError && !gitEnv && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-2.5 py-2 text-caption text-danger-text"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
                <span className="min-w-0 break-words">
                  {normalizeAppError(gitEnvError).message}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Custom Git Path Form */}
        <form onSubmit={(e) => void handleSaveCustomPath(e)} className="space-y-2.5">
          <div className="space-y-1.5">
            <label
              htmlFor="settings-custom-git-path"
              className="block text-caption font-medium text-text-secondary"
            >
              {t("settings.git.customPathLabel")}
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="settings-custom-git-path"
                type="text"
                disabled={disabled || savingPath}
                value={draftPath}
                onChange={(event) => {
                  setDraftPath(event.target.value);
                  setValidationResult(null);
                  setPathError(null);
                  setPathNotice(null);
                }}
                placeholder={t("settings.git.customPathPlaceholder")}
                data-testid="settings-custom-git-path-input"
                className="min-w-[200px] flex-1 rounded-md border border-input-border bg-input-bg px-2.5 py-1.5 font-mono text-xs text-text placeholder:text-text-faint outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50"
              />
              <button
                type="button"
                disabled={!isDesktop || disabled || savingPath}
                onClick={() => void handleBrowseExecutable()}
                className="inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption font-medium text-text-secondary transition hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-45"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {t("settings.git.browseExecutable")}
              </button>
              <button
                type="button"
                disabled={!isDesktop || !draftPath.trim() || validating}
                onClick={() => void handleValidatePath()}
                data-testid="settings-validate-git-path"
                className="inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption font-medium text-text-secondary transition hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-45"
              >
                {validating && (
                  <Loader2 className="h-3 w-3 animate-spin text-accent-icon" />
                )}
                {t("settings.git.validatePath")}
              </button>
            </div>
            <p className="text-micro text-text-faint">
              {t("settings.git.customPathHint")}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={disabled || savingPath || !hasCustomPathDiff}
              data-testid="settings-save-git-path"
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-caption font-semibold text-accent-fg transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
            >
              {savingPath ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              {t("settings.git.savePath")}
            </button>
            {(git.customGitPath !== null || draftPath.trim().length > 0) && (
              <button
                type="button"
                disabled={disabled || savingPath}
                onClick={() => void handleClearCustomPath()}
                data-testid="settings-clear-git-path"
                className="inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption font-medium text-text-secondary transition hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-45"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t("settings.git.clearCustomPath")}
              </button>
            )}
          </div>

          {validationResult &&
            (() => {
              const isValidSupported =
                validationResult.valid && validationResult.supported;
              const isOutdated =
                !validationResult.supported &&
                Boolean(validationResult.versionRaw);
              return (
                <div
                  role="status"
                  className={`flex items-start gap-2 rounded-md border px-3 py-2 text-caption ${
                    isValidSupported
                      ? "border-success-border bg-success-soft text-success-text"
                      : isOutdated
                        ? "border-warning-border bg-warning-soft text-warning-text"
                        : "border-danger-border bg-danger-soft text-danger-text"
                  }`}
                >
                  {isValidSupported ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success-icon" />
                  ) : isOutdated ? (
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
                  ) : (
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
                  )}
                  <span className="min-w-0 break-words">
                    {isValidSupported
                      ? t("settings.git.validationSuccess", {
                          version: validationResult.versionRaw ?? "",
                          path:
                            validationResult.resolvedPath ??
                            validationResult.inputPath,
                        })
                      : isOutdated
                        ? t("settings.git.validationOutdated", {
                            version: validationResult.versionRaw ?? "",
                            minVersion: validationResult.minSupported,
                          })
                        : t("settings.git.validationFailed", {
                            error:
                              validationResult.error ??
                              t("settings.git.status.customError"),
                          })}
                  </span>
                </div>
              );
            })()}

          {pathError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-caption text-danger-text"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
              <span className="min-w-0 break-words">{pathError}</span>
            </div>
          )}

          {pathNotice && !pathError && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-md border border-success-border bg-success-soft px-3 py-1.5 text-caption text-success-text"
            >
              <Check className="h-3.5 w-3.5 shrink-0 text-success-icon" />
              <span>{pathNotice}</span>
            </div>
          )}
        </form>
      </section>

      {/* Section 2: Global Git Identity */}
      <section className="space-y-3 border-t border-border pt-5">
        <div>
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-text-strong">
            <User className="h-3.5 w-3.5 text-accent-icon" />
            {t("settings.git.identitySection")}
          </h4>
          <p className="mt-0.5 text-caption text-text-muted">
            {t("settings.git.identityDesc")}
          </p>
        </div>

        <div className="rounded-md border border-info-border bg-info-soft px-3 py-2 text-caption text-info-text">
          {t("settings.git.identityRepoOverrideNote")}
        </div>

        {!isDesktop ? (
          <p className="text-caption text-text-faint">
            {t("common.error.desktopOnly")}
          </p>
        ) : identityLoading ? (
          <div className="flex items-center gap-2 py-2 text-caption text-text-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-icon" />
            {t("common.loading")}
          </div>
        ) : identityError ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-caption text-danger-text"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
            <span className="min-w-0 break-words">
              {t("settings.git.identityLoadFailed", {
                error: normalizeAppError(identityError).message,
              })}
            </span>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSaveIdentity(e)} className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label
                  htmlFor="settings-git-user-name"
                  className="block text-caption font-medium text-text-secondary"
                >
                  {t("settings.git.userNameLabel")}
                </label>
                <input
                  id="settings-git-user-name"
                  type="text"
                  value={userName}
                  disabled={!gitEnv?.supported || savingIdentity}
                  onChange={(event) => {
                    setUserName(event.target.value);
                    setIdentityDirty(true);
                    setIdentitySaved(false);
                    setIdentitySaveError(null);
                  }}
                  placeholder={t("settings.git.userNamePlaceholder")}
                  className="w-full rounded-md border border-input-border bg-input-bg px-2.5 py-1.5 text-xs text-text placeholder:text-text-faint outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring disabled:opacity-50"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="settings-git-user-email"
                  className="block text-caption font-medium text-text-secondary"
                >
                  {t("settings.git.userEmailLabel")}
                </label>
                <input
                  id="settings-git-user-email"
                  type="email"
                  value={userEmail}
                  disabled={!gitEnv?.supported || savingIdentity}
                  onChange={(event) => {
                    setUserEmail(event.target.value);
                    setIdentityDirty(true);
                    setIdentitySaved(false);
                    setIdentitySaveError(null);
                  }}
                  placeholder={t("settings.git.userEmailPlaceholder")}
                  className="w-full rounded-md border border-input-border bg-input-bg px-2.5 py-1.5 text-xs text-text placeholder:text-text-faint outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring disabled:opacity-50"
                />
              </div>
            </div>

            {identity && !identity.name && !identity.email && !identityDirty && (
              <p className="text-micro text-text-faint">
                {t("settings.git.identityNotSet")}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="submit"
                disabled={
                  !gitEnv?.supported || savingIdentity || !identityDirty
                }
                data-testid="settings-save-git-identity"
                className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-caption font-semibold text-accent-fg transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {savingIdentity ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                {savingIdentity
                  ? t("settings.git.savingIdentity")
                  : t("settings.git.saveIdentity")}
              </button>

              {identitySaved && (
                <span className="inline-flex items-center gap-1 text-caption text-success-text">
                  <Check className="h-3.5 w-3.5 text-success-icon" />
                  {t("settings.git.identitySaved")}
                </span>
              )}
            </div>

            {identitySaveError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-caption text-danger-text"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
                <span className="min-w-0 break-words">
                  {t("settings.git.identitySaveFailed", {
                    error: identitySaveError,
                  })}
                </span>
              </div>
            )}
          </form>
        )}
      </section>
    </div>
  );
}
