import { describe, expect, it } from "vitest";
import {
  contextsCanOverlap,
  detectAllBindingConflicts,
  findConflictsForCandidate,
  validateShortcutForCommand,
} from "./commandContext";
import {
  COMMAND_DEFINITION_MAP,
  COMMAND_DEFINITIONS,
} from "./commandDefinitions";
import {
  computeEffectiveShortcuts,
  defaultShortcutSettings,
} from "@/lib/settingsModel";
import { filterShortcutRows } from "@/features/settings/keyboardShortcutsModel";

describe("context-aware shortcut conflict detection and validation", () => {
  it("recognizes mutually exclusive vs overlapping contexts accurately", () => {
    // Mutually exclusive views
    expect(contextsCanOverlap(["commitGraph"], ["conflictEditor"])).toBe(false);
    expect(contextsCanOverlap(["stagedList"], ["unstagedList"])).toBe(false);
    expect(contextsCanOverlap(["welcome"], ["repository"])).toBe(false);
    expect(contextsCanOverlap(["commitMessage"], ["changesFileList"])).toBe(false);
    expect(contextsCanOverlap(["fileHistory"], ["localChanges"])).toBe(false);

    // Overlapping scopes
    expect(contextsCanOverlap(["global"], ["conflictEditor"])).toBe(true);
    expect(contextsCanOverlap(["global"], ["commitGraph"])).toBe(true);
    expect(contextsCanOverlap(["repository"], ["localChanges"])).toBe(true);
    expect(contextsCanOverlap(["repository"], ["conflictEditor"])).toBe(true);
    expect(contextsCanOverlap(["localChanges"], ["stagedList"])).toBe(true);
    expect(contextsCanOverlap(["localChanges"], ["diff"])).toBe(true);
  });

  it("allows mutually exclusive commands to share the same key without conflict", () => {
    const effective = computeEffectiveShortcuts(defaultShortcutSettings());
    // graph.focusSearch (commitGraph) and conflict.find (conflictEditor) both use Mod+F
    expect(effective["graph.focusSearch"]).toBe("Mod+F");
    expect(effective["conflict.find"]).toBe("Mod+F");
    // changes.stageSelected (unstagedList) and changes.unstageSelected (stagedList) both use Space
    expect(effective["changes.stageSelected"]).toBe("Space");
    expect(effective["changes.unstageSelected"]).toBe("Space");

    const conflictsWin = detectAllBindingConflicts(COMMAND_DEFINITIONS, effective, false);
    const conflictsMac = detectAllBindingConflicts(COMMAND_DEFINITIONS, effective, true);
    expect(conflictsWin.size).toBe(0);
    expect(conflictsMac.size).toBe(0);
  });

  it("detects exact, modifier-order, case, alias, and platform-equivalent conflicts", () => {
    const openSettings = COMMAND_DEFINITION_MAP.get("app.openSettings")!;
    const refresh = COMMAND_DEFINITION_MAP.get("repository.refresh")!;
    const effective = computeEffectiveShortcuts(defaultShortcutSettings());

    // Exact match against another global command (Mod+Shift+P = Command Palette)
    expect(
      findConflictsForCandidate(openSettings, "Shift+Mod+p", COMMAND_DEFINITIONS, effective, false).map(
        (c) => c.id,
      ),
    ).toEqual(["app.openCommandPalette"]);

    // Alias equivalence (Mod+, == Mod+Comma)
    expect(
      findConflictsForCandidate(refresh, "Mod+,", COMMAND_DEFINITIONS, effective, false).map(
        (c) => c.id,
      ),
    ).toEqual(["app.openSettings"]);

    // Global command colliding with local conflictEditor command (Mod+S)
    expect(
      findConflictsForCandidate(openSettings, "Mod+S", COMMAND_DEFINITIONS, effective, false).map(
        (c) => c.id,
      ),
    ).toEqual(["conflict.save"]);

    // Platform migration: on macOS Ctrl+K and Mod+K are distinct; on Windows/Linux they conflict!
    const crossPlatform = computeEffectiveShortcuts({
      bindings: { "view.commandLog": "Ctrl+K" },
    });
    expect(
      detectAllBindingConflicts(COMMAND_DEFINITIONS, crossPlatform, true).has("view.commandLog"),
    ).toBe(false);
    expect(
      detectAllBindingConflicts(COMMAND_DEFINITIONS, crossPlatform, false).get("view.commandLog"),
    ).toContain("repository.quickSwitch");
  });

  it("detects conflicts introduced by restoring a command back to its default shortcut", () => {
    // User moved repository.refresh to Mod+R and assigned F5 to view.commandLog.
    // Now restoring repository.refresh to default (F5) conflicts with view.commandLog!
    const effective = computeEffectiveShortcuts({
      bindings: {
        "repository.refresh": "Mod+R",
        "view.commandLog": "F5",
      },
    });
    const refreshDef = COMMAND_DEFINITION_MAP.get("repository.refresh")!;
    const restoreConflicts = findConflictsForCandidate(
      refreshDef,
      refreshDef.defaultShortcut,
      COMMAND_DEFINITIONS,
      effective,
      false,
    );
    expect(restoreConflicts.map((c) => c.id)).toEqual(["view.commandLog"]);
  });

  it("validates reserved, single-printable, editable-context, and broad-scope warning shortcuts", () => {
    const globalCmd = COMMAND_DEFINITION_MAP.get("app.openSettings")!;
    const commitCmd = COMMAND_DEFINITION_MAP.get("changes.commit")!;
    const stageCmd = COMMAND_DEFINITION_MAP.get("changes.stageSelected")!;

    // Blocked reserved keys
    expect(validateShortcutForCommand("Escape", globalCmd, false).status).toBe("error");
    expect(validateShortcutForCommand("Tab", globalCmd, false).status).toBe("error");
    expect(validateShortcutForCommand("Shift+Tab", globalCmd, false).status).toBe("error");
    expect(validateShortcutForCommand("Alt+F4", globalCmd, false).status).toBe("error");
    expect(validateShortcutForCommand("Mod+Q", globalCmd, true).status).toBe("error");
    expect(validateShortcutForCommand("A", globalCmd, false).status).toBe("error");
    expect(validateShortcutForCommand("Shift+A", globalCmd, false).status).toBe("error");

    // Editable context requires modifier or function key; blocks standard copy/paste/undo
    expect(validateShortcutForCommand("Space", commitCmd, false).status).toBe("error");
    expect(validateShortcutForCommand("Enter", commitCmd, false).status).toBe("error");
    expect(validateShortcutForCommand("Mod+C", commitCmd, false).status).toBe("error");
    expect(validateShortcutForCommand("Mod+Enter", commitCmd, false).status).toBe("ok");
    expect(validateShortcutForCommand("F7", commitCmd, false).status).toBe("ok");

    // Space is allowed cleanly in unstagedList, warned in global scope
    expect(validateShortcutForCommand("Space", stageCmd, false).status).toBe("ok");
    expect(validateShortcutForCommand("Space", globalCmd, false).status).toBe("warning");
    expect(validateShortcutForCommand("Mod+C", globalCmd, false).status).toBe("warning");
  });

  it("filters and searches shortcut rows by name, ID, shortcut, customized, unbound, and conflicts", () => {
    const effective = computeEffectiveShortcuts({
      bindings: {
        "repository.refresh": "Mod+R",
        "changes.stageSelected": null,
        "view.commandLog": "Ctrl+K",
      },
    });

    const all = filterShortcutRows(COMMAND_DEFINITIONS, effective, "", "all", false);
    expect(all.counts.customized).toBe(3);
    expect(all.counts.conflicts).toBe(2); // view.commandLog & repository.quickSwitch
    expect(all.counts.unbound).toBeGreaterThan(0);

    const searchRefresh = filterShortcutRows(
      COMMAND_DEFINITIONS,
      effective,
      "Ctrl+R",
      "all",
      false,
    );
    expect(searchRefresh.rows.map((r) => r.definition.id)).toContain(
      "repository.refresh",
    );

    const customizedOnly = filterShortcutRows(
      COMMAND_DEFINITIONS,
      effective,
      "",
      "customized",
      false,
    );
    expect(customizedOnly.rows.map((r) => r.definition.id).sort()).toEqual([
      "changes.stageSelected",
      "repository.refresh",
      "view.commandLog",
    ]);

    const conflictsOnly = filterShortcutRows(
      COMMAND_DEFINITIONS,
      effective,
      "",
      "conflicts",
      false,
    );
    expect(conflictsOnly.rows.map((r) => r.definition.id).sort()).toEqual([
      "repository.quickSwitch",
      "view.commandLog",
    ]);
  });
});
