import * as vscode from "vscode";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import {
  applyPalette,
  discoverThemeFiles,
  loadThemePalette,
  loadThemePalettes,
  mutatePalette,
  restoreCustomizations
} from "./themeMutation";

const output = vscode.window.createOutputChannel("Random Theme Rotator");
const legacyMutationSnapshotKey =
  "randomTheme.mutation.originalCustomizations";
const mutationSnapshotKey =
  "randomTheme.mutation.workspaceOriginalCustomizations.v2";
const legacyGlobalSnapshotBackupKey =
  "randomTheme.mutation.legacyGlobalCustomizations.backup";
interface CustomizationSnapshot {
  workbench: Record<string, unknown> | undefined;
  tokenColors: Record<string, unknown> | undefined;
  semanticColors: Record<string, unknown> | undefined;
}

let cleanupOnDeactivate: (() => Promise<void>) | undefined;

function getGlobalCustomization(
  section: string,
  setting: string
): Record<string, unknown> | undefined {
  const value = vscode.workspace
    .getConfiguration(section)
    .inspect<Record<string, unknown>>(setting)?.globalValue;
  return value ? { ...value } : undefined;
}

function getWorkspaceCustomization(
  section: string,
  setting: string
): Record<string, unknown> | undefined {
  const value = vscode.workspace
    .getConfiguration(section)
    .inspect<Record<string, unknown>>(setting)?.workspaceValue;
  return value ? { ...value } : undefined;
}

function readCustomizationSnapshot(): CustomizationSnapshot {
  return {
    workbench: getWorkspaceCustomization("workbench", "colorCustomizations"),
    tokenColors: getWorkspaceCustomization(
      "editor",
      "tokenColorCustomizations"
    ),
    semanticColors: getWorkspaceCustomization(
      "editor",
      "semanticTokenColorCustomizations"
    )
  };
}

function readGlobalCustomizationSnapshot(): CustomizationSnapshot {
  return {
    workbench: getGlobalCustomization("workbench", "colorCustomizations"),
    tokenColors: getGlobalCustomization("editor", "tokenColorCustomizations"),
    semanticColors: getGlobalCustomization(
      "editor",
      "semanticTokenColorCustomizations"
    )
  };
}

function isCustomizationSnapshot(value: unknown): value is CustomizationSnapshot {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  return ["workbench", "tokenColors", "semanticColors"].every((key) => {
    const customization = (value as Record<string, unknown>)[key];
    return (
      customization === undefined ||
      (typeof customization === "object" && customization !== null)
    );
  });
}

type ThemePalette = NonNullable<
  Awaited<ReturnType<typeof loadThemePalette>>
>;

function compactCustomization(
  customization: Record<string, unknown>
): Record<string, unknown> | undefined {
  return Object.keys(customization).length > 0 ? customization : undefined;
}

function isLegacyGeneratedPayload(snapshot: CustomizationSnapshot): boolean {
  const tokenRules = Array.isArray(snapshot.tokenColors?.textMateRules)
    ? snapshot.tokenColors.textMateRules
    : [];
  const semanticRules =
    typeof snapshot.semanticColors?.rules === "object" &&
    snapshot.semanticColors.rules !== null
      ? snapshot.semanticColors.rules
      : {};

  return (
    Object.keys(snapshot.workbench ?? {}).length >= 300 ||
    tokenRules.length >= 100 ||
    (Object.keys(snapshot.workbench ?? {}).length >= 100 &&
      tokenRules.length >= 20 &&
      Object.keys(semanticRules).length >= 20)
  );
}

function removeLegacyPalette(
  palettes: Array<ThemePalette & { label: string }>,
  snapshot: CustomizationSnapshot
): CustomizationSnapshot | undefined {
  const snapshotWorkbenchKeys = Object.keys(snapshot.workbench ?? {});
  const generatedTokenRules = Array.isArray(
    snapshot.tokenColors?.textMateRules
  )
    ? snapshot.tokenColors.textMateRules
    : [];
  const generatedSemanticRules =
    typeof snapshot.semanticColors?.rules === "object" &&
    snapshot.semanticColors.rules !== null
      ? (snapshot.semanticColors.rules as Record<string, unknown>)
      : {};
  const palette = palettes
    .map((candidate) => {
      const workbenchKeys = Object.keys(candidate.workbench);
      const semanticKeys = Object.keys(candidate.semantic);
      const looksGenerated =
        workbenchKeys.length >= 50 &&
        snapshotWorkbenchKeys.length > 0 &&
        workbenchKeys.length / snapshotWorkbenchKeys.length >= 0.75 &&
        workbenchKeys.every((key) => key in (snapshot.workbench ?? {})) &&
        candidate.tokenRules.length > 0 &&
        generatedTokenRules.length >= candidate.tokenRules.length &&
        semanticKeys.every((key) => key in generatedSemanticRules);

      return {
        candidate,
        looksGenerated,
        score:
          workbenchKeys.length +
          semanticKeys.length +
          candidate.tokenRules.length
      };
    })
    .filter((match) => match.looksGenerated)
    .sort((left, right) => right.score - left.score)[0]?.candidate;

  if (!palette) {
    return isLegacyGeneratedPayload(snapshot)
      ? {
          workbench: undefined,
          tokenColors: undefined,
          semanticColors: undefined
        }
      : undefined;
  }

  const workbenchKeys = Object.keys(palette.workbench);
  const semanticKeys = Object.keys(palette.semantic);
  const workbench = Object.fromEntries(
    Object.entries(snapshot.workbench ?? {}).filter(
      ([key]) => !workbenchKeys.includes(key)
    )
  );
  const remainingTokenRules = generatedTokenRules.slice(
    palette.tokenRules.length
  );
  const tokenColors = { ...snapshot.tokenColors };
  if (remainingTokenRules.length > 0) {
    tokenColors.textMateRules = remainingTokenRules;
  } else {
    delete tokenColors.textMateRules;
  }

  const semanticRules = Object.fromEntries(
    Object.entries(generatedSemanticRules).filter(
      ([key]) => !semanticKeys.includes(key)
    )
  );
  const semanticColors = { ...snapshot.semanticColors };
  if (Object.keys(semanticRules).length > 0) {
    semanticColors.rules = semanticRules;
  } else {
    delete semanticColors.rules;
  }

  return {
    workbench: compactCustomization(workbench),
    tokenColors: compactCustomization(tokenColors),
    semanticColors: compactCustomization(semanticColors)
  };
}

const builtInThemes = [
  "Default Dark+",
  "Default Dark Modern",
  "Default Light+",
  "Default Light Modern",
  "Visual Studio Dark",
  "Visual Studio Light",
  "Monokai",
  "Monokai Dimmed",
  "Quiet Light",
  "Red",
  "Solarized Dark",
  "Solarized Light",
  "Tomorrow Night Blue",
  "Abyss",
  "Kimbie Dark"
];

function addThemeLabels(value: unknown, themes: Set<string>): void {
  if (!Array.isArray(value)) {
    return;
  }

  for (const theme of value) {
    if (
      typeof theme === "object" &&
      theme !== null &&
      "label" in theme &&
      typeof theme.label === "string"
    ) {
      themes.add(theme.label);
    }
  }
}

async function getInstalledThemeLabels(): Promise<string[]> {
  const configuredThemes = vscode.workspace
    .getConfiguration("randomTheme")
    .get<string[]>("themes", [])
    .map((theme) => theme.trim())
    .filter((theme) => theme.length > 0);

  if (configuredThemes.length > 0) {
    return Array.from(new Set(configuredThemes)).sort((left, right) =>
      left.localeCompare(right)
    );
  }

  const seen = new Set<string>(builtInThemes);

  for (const theme of await discoverThemeFiles()) {
    seen.add(theme.label);
  }

  for (const extension of vscode.extensions.all) {
    const themes = extension.packageJSON?.contributes?.themes;
    addThemeLabels(themes, seen);
  }

  const extensionDirectories = [
    path.join(homedir(), ".vscode", "extensions"),
    path.join(homedir(), ".vscode-server", "extensions"),
    path.join(homedir(), ".vscode-remote", "extensions")
  ];

  for (const extensionDirectory of extensionDirectories) {
    let entries: Array<{ name: string; isDirectory(): boolean }>;

    try {
      entries = await fs.readdir(extensionDirectory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        output.appendLine(
          `Could not inspect ${extensionDirectory}: ${String(error)}`
        );
      }

      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }

      const manifestPath = path.join(
        extensionDirectory,
        entry.name,
        "package.json"
      );

      try {
        const manifest = JSON.parse(
          await fs.readFile(manifestPath, "utf8")
        ) as { contributes?: { themes?: unknown } };
        addThemeLabels(manifest.contributes?.themes, seen);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          output.appendLine(`Could not read ${manifestPath}: ${String(error)}`);
        }
      }
    }
  }

  return Array.from(seen).sort((left, right) => left.localeCompare(right));
}

function getRotationIntervalMs(): number {
  const minutes = vscode.workspace
    .getConfiguration("randomTheme")
    .get<number>("intervalMinutes", 15);

  return Math.max(1, minutes) * 60 * 1000;
}

function getCurrentTheme(): string {
  return (
    vscode.workspace
      .getConfiguration("workbench")
      .get<string>("colorTheme") ?? "Unknown"
  );
}

async function rotateToRandomTheme(): Promise<string | undefined> {
  const themes = await getInstalledThemeLabels();

  if (themes.length === 0) {
    const extensionIds = vscode.extensions.all.map((extension) => extension.id);
    output.appendLine(
      `No themes found across ${extensionIds.length} visible extensions.`
    );
    output.appendLine(`Visible extension IDs: ${extensionIds.join(", ")}`);

    void vscode.window
      .showWarningMessage(
        "No color themes are visible to this extension host. See the Random Theme Rotator output for details.",
        "Show Output"
      )
      .then((selection) => {
        if (selection === "Show Output") {
          output.show(true);
        }
      });
    return undefined;
  }

  const currentTheme = getCurrentTheme();

  const candidates =
    currentTheme && themes.length > 1
      ? themes.filter((theme) => theme !== currentTheme)
      : themes;

  const randomTheme = candidates[Math.floor(Math.random() * candidates.length)];

  await vscode.workspace
    .getConfiguration("workbench")
    .update(
      "colorTheme",
      randomTheme,
      vscode.workspace.workspaceFolders
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global
    );

  vscode.window.setStatusBarMessage(`Theme changed to ${randomTheme}`, 4000);
  return randomTheme;
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  context.subscriptions.push(output);
  output.appendLine("Random Theme Rotator activated.");

  const themeStatus = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    101
  );
  const countdownStatus = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100
  );
  themeStatus.command = "random-theme.rotate-now";
  countdownStatus.command = "random-theme.rotate-now";
  themeStatus.tooltip = "Current theme. Click to rotate now and reset the timer.";
  countdownStatus.tooltip = "Time until next theme. Click to rotate now and reset the timer.";

  context.subscriptions.push(themeStatus, countdownStatus);

  let rotationTimer: NodeJS.Timeout | undefined;
  let countdownTimer: NodeJS.Timeout | undefined;
  let nextRotationAt = Date.now() + getRotationIntervalMs();
  let rotating = false;
  let mutating = false;
  let mutationTimer: NodeJS.Timeout | undefined;
  let basePalette:
    | Awaited<ReturnType<typeof loadThemePalette>>
    | undefined;
  let paletteGeneration = 0;
  let repairingCustomizations = false;

  const mutationEnabled = (): boolean =>
    vscode.workspace
      .getConfiguration("randomTheme")
      .get<boolean>("mutation.enabled", false);

  const getMutationIntervalMs = (): number =>
    Math.max(
      1,
      vscode.workspace
        .getConfiguration("randomTheme")
        .get<number>("mutation.intervalSeconds", 5)
    ) * 1000;

  const getMutationDelta = (): number =>
    Math.max(
      1,
      Math.min(
        10,
        vscode.workspace
          .getConfiguration("randomTheme")
          .get<number>("mutation.maxColorDelta", 5)
      )
    );

  let originalCustomizations = readCustomizationSnapshot();
  let hasMutationSnapshot = false;
  const savedSnapshot = context.globalState.get<unknown>(mutationSnapshotKey);
  const legacySavedSnapshot = context.globalState.get<unknown>(
    legacyMutationSnapshotKey
  );

  if (isCustomizationSnapshot(legacySavedSnapshot)) {
    if (isLegacyGeneratedPayload(legacySavedSnapshot)) {
      await context.globalState.update(
        legacyGlobalSnapshotBackupKey,
        legacySavedSnapshot
      );
      output.appendLine(
        "Discarded a generated color payload saved by an older extension version."
      );
    } else {
      try {
        await restoreCustomizations(
          legacySavedSnapshot.workbench,
          legacySavedSnapshot.tokenColors,
          legacySavedSnapshot.semanticColors,
          vscode.ConfigurationTarget.Global
        );
        output.appendLine(
          "Restored global color settings left by an older extension version."
        );
      } catch (error) {
        output.appendLine(
          `Could not restore older global color settings while user settings are unavailable: ${String(error)}`
        );
      }
    }
    await context.globalState.update(legacyMutationSnapshotKey, undefined);
  }

  if (isCustomizationSnapshot(savedSnapshot)) {
    if (isLegacyGeneratedPayload(savedSnapshot)) {
      await context.globalState.update(
        legacyGlobalSnapshotBackupKey,
        savedSnapshot
      );
      await context.globalState.update(mutationSnapshotKey, undefined);
      output.appendLine(
        "Discarded a generated workspace snapshot that would have masked themes."
      );
    } else {
      originalCustomizations = savedSnapshot;
      hasMutationSnapshot = true;
    }
  } else if (savedSnapshot !== undefined) {
    output.appendLine(
      "Ignoring an invalid saved color customization snapshot; current settings will be preserved."
    );
  }

  const globalCustomizations = readGlobalCustomizationSnapshot();
  const recoveredSnapshot = removeLegacyPalette(
    await loadThemePalettes(),
    globalCustomizations
  );

  if (recoveredSnapshot) {
    try {
      await context.globalState.update(
        legacyGlobalSnapshotBackupKey,
        globalCustomizations
      );
      await restoreCustomizations(
        recoveredSnapshot.workbench,
        recoveredSnapshot.tokenColors,
        recoveredSnapshot.semanticColors,
        vscode.ConfigurationTarget.Global
      );
      output.appendLine(
        "Removed color overrides left by an older mutation implementation."
      );
    } catch (error) {
      output.appendLine(
        `Could not remove older global color overrides while user settings are unavailable: ${String(error)}`
      );
    }
  }

  const restoreOriginalCustomizations = async (): Promise<void> => {
    basePalette = undefined;
    paletteGeneration++;
    while (mutating) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (!isLegacyGeneratedPayload(originalCustomizations)) {
      await restoreCustomizations(
        originalCustomizations.workbench,
        originalCustomizations.tokenColors,
        originalCustomizations.semanticColors,
        vscode.ConfigurationTarget.Workspace
      );
    }
    await context.globalState.update(mutationSnapshotKey, undefined);
    hasMutationSnapshot = false;
  };

  const preserveOriginalCustomizations = async (): Promise<void> => {
    if (hasMutationSnapshot) {
      return;
    }

    originalCustomizations = readCustomizationSnapshot();
    await context.globalState.update(
      mutationSnapshotKey,
      originalCustomizations
    );
    hasMutationSnapshot = true;
  };

  const scheduleMutation = (): void => {
    if (mutationTimer) {
      clearInterval(mutationTimer);
      mutationTimer = undefined;
    }

    if (!mutationEnabled() || !basePalette) {
      return;
    }

    mutationTimer = setInterval(() => {
      void mutateOnce();
    }, getMutationIntervalMs());
  };

  const mutateOnce = async (): Promise<void> => {
    if (!mutationEnabled() || !basePalette || mutating) {
      return;
    }

    mutating = true;
    try {
      await applyPalette(
        mutatePalette(basePalette, getMutationDelta()),
        originalCustomizations.workbench,
        originalCustomizations.tokenColors,
        originalCustomizations.semanticColors
      );
    } catch (error) {
      output.appendLine(`Color mutation failed: ${String(error)}`);
    } finally {
      mutating = false;
    }
  };

  const resetMutationPalette = async (): Promise<void> => {
    if (!mutationEnabled()) {
      basePalette = undefined;
      paletteGeneration++;
      scheduleMutation();
      return;
    }

    await preserveOriginalCustomizations();
    basePalette = undefined;
    const generation = ++paletteGeneration;
    const palette = await loadThemePalette(getCurrentTheme());

    if (generation !== paletteGeneration) {
      return;
    }

    basePalette = palette;
    if (!basePalette) {
      await restoreOriginalCustomizations();
      output.appendLine(
        `Cannot mutate "${getCurrentTheme()}" because its theme file is not visible to this extension host.`
      );
      scheduleMutation();
      return;
    }

    while (mutating) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (generation !== paletteGeneration) {
      return;
    }

    output.appendLine(
      `Loaded ${Object.keys(basePalette.workbench).length} workbench colors and ${basePalette.tokenRules.length} token rules from "${getCurrentTheme()}".`
    );
    await applyPalette(
      basePalette,
      originalCustomizations.workbench,
      originalCustomizations.tokenColors,
      originalCustomizations.semanticColors
    );
    scheduleMutation();
  };

  const repairCustomizationScope = async (
    snapshot: CustomizationSnapshot,
    target: vscode.ConfigurationTarget
  ): Promise<boolean> => {
    if (!isLegacyGeneratedPayload(snapshot)) {
      return false;
    }

    repairingCustomizations = true;
    try {
      await context.globalState.update(
        `${legacyGlobalSnapshotBackupKey}.${target}`,
        snapshot
      );
      await restoreCustomizations(
        undefined,
        undefined,
        undefined,
        target
      );
      output.appendLine(
        `Removed a recurring generated color payload from the ${target === vscode.ConfigurationTarget.Global ? "global" : "workspace"} scope.`
      );
      return true;
    } finally {
      repairingCustomizations = false;
    }
  };

  const updateThemeStatus = (): void => {
    const theme = getCurrentTheme();
    themeStatus.text = `$(symbol-color) ${theme}`;
    themeStatus.show();
  };

  const updateCountdownStatus = (): void => {
    const remainingSeconds = Math.max(
      0,
      Math.ceil((nextRotationAt - Date.now()) / 1000)
    );
    const minutes = Math.floor(remainingSeconds / 60);
    const seconds = remainingSeconds % 60;
    countdownStatus.text = `$(clock) ${minutes}:${seconds
      .toString()
      .padStart(2, "0")}`;
    countdownStatus.show();
  };

  let scheduleRotation: () => void;

  const rotateAndReset = async (): Promise<void> => {
    if (rotating) {
      return;
    }

    rotating = true;
    try {
      if (!mutationEnabled()) {
        await repairCustomizationScope(
          readGlobalCustomizationSnapshot(),
          vscode.ConfigurationTarget.Global
        );
        await repairCustomizationScope(
          readCustomizationSnapshot(),
          vscode.ConfigurationTarget.Workspace
        );
      }
      const selectedTheme = await rotateToRandomTheme();
      if (selectedTheme && getCurrentTheme() !== selectedTheme) {
        throw new Error(
          `VS Code did not apply the selected theme "${selectedTheme}".`
        );
      }
      updateThemeStatus();
      if (!mutationEnabled()) {
        await repairCustomizationScope(
          readGlobalCustomizationSnapshot(),
          vscode.ConfigurationTarget.Global
        );
        await repairCustomizationScope(
          readCustomizationSnapshot(),
          vscode.ConfigurationTarget.Workspace
        );
      }
      await resetMutationPalette();
    } catch (error) {
      output.appendLine(`Theme rotation failed: ${String(error)}`);
      void vscode.window.showErrorMessage(
        `Could not rotate the VS Code theme: ${String(error)}`
      );
    } finally {
      rotating = false;
      scheduleRotation();
    }
  };

  scheduleRotation = (): void => {
    if (rotationTimer) {
      clearTimeout(rotationTimer);
    }

    nextRotationAt = Date.now() + getRotationIntervalMs();
    updateCountdownStatus();
    rotationTimer = setTimeout(() => {
      void rotateAndReset();
    }, getRotationIntervalMs());
  };

  const commands = [
    vscode.commands.registerCommand("random-theme.rotate-now", rotateAndReset),
    vscode.commands.registerCommand(
      "random-theme.repair-legacy-colors",
      async () => {
        const customizations = readGlobalCustomizationSnapshot();
        const recovered = removeLegacyPalette(
          await loadThemePalettes(),
          customizations
        );

        if (!recovered) {
          void vscode.window.showInformationMessage(
            "No legacy Random Theme Rotator color payload was found."
          );
          return;
        }

        await context.globalState.update(
          legacyGlobalSnapshotBackupKey,
          customizations
        );
        await restoreCustomizations(
          recovered.workbench,
          recovered.tokenColors,
          recovered.semanticColors,
          vscode.ConfigurationTarget.Global
        );
        void vscode.window.showInformationMessage(
          "Legacy Random Theme Rotator colors were removed. Change themes to confirm their original palettes are restored."
        );
      }
    ),
    vscode.commands.registerCommand(
      "random-theme.toggle-mutation",
      async () => {
        const enabled = mutationEnabled();
        await vscode.workspace
          .getConfiguration("randomTheme")
          .update(
            "mutation.enabled",
            !enabled,
            vscode.workspace.workspaceFolders
              ? vscode.ConfigurationTarget.Workspace
              : vscode.ConfigurationTarget.Global
          );
      }
    ),
    vscode.commands.registerCommand(
      "random-theme.copy-installed-themes",
      async () => {
        const themes = await getInstalledThemeLabels();
        output.appendLine(`Discovered ${themes.length} theme(s):`);
        output.appendLine(themes.length > 0 ? themes.join("\n") : "(none)");
        output.show(true);
        void vscode.window.showInformationMessage(
          `Discovered ${themes.length} installed theme(s).`
        );
      }
    )
  ];

  context.subscriptions.push(...commands);

  updateThemeStatus();
  scheduleRotation();
  countdownTimer = setInterval(updateCountdownStatus, 1000);

  const configListener = vscode.workspace.onDidChangeConfiguration((event) => {
    if (
      !mutationEnabled() &&
      !repairingCustomizations &&
      (event.affectsConfiguration("workbench.colorCustomizations") ||
        event.affectsConfiguration("editor.tokenColorCustomizations") ||
        event.affectsConfiguration("editor.semanticTokenColorCustomizations"))
    ) {
      void (async () => {
        await repairCustomizationScope(
          readGlobalCustomizationSnapshot(),
          vscode.ConfigurationTarget.Global
        );
        await repairCustomizationScope(
          readCustomizationSnapshot(),
          vscode.ConfigurationTarget.Workspace
        );
      })();
    }

    if (event.affectsConfiguration("randomTheme.intervalMinutes")) {
      scheduleRotation();
    }

    if (event.affectsConfiguration("workbench.colorTheme")) {
      updateThemeStatus();
      if (!mutationEnabled()) {
        void (async () => {
          await repairCustomizationScope(
            readGlobalCustomizationSnapshot(),
            vscode.ConfigurationTarget.Global
          );
          await repairCustomizationScope(
            readCustomizationSnapshot(),
            vscode.ConfigurationTarget.Workspace
          );
        })();
      }
      void resetMutationPalette();
    }

    if (event.affectsConfiguration("randomTheme.mutation")) {
      if (!mutationEnabled()) {
        if (mutationTimer) {
          clearInterval(mutationTimer);
          mutationTimer = undefined;
        }
        void restoreOriginalCustomizations();
      } else {
        void resetMutationPalette();
      }
    }
  });

  context.subscriptions.push(configListener);

  context.subscriptions.push(
    new vscode.Disposable(() => {
      if (rotationTimer) {
        clearTimeout(rotationTimer);
      }

      if (countdownTimer) {
        clearInterval(countdownTimer);
      }

      if (mutationTimer) {
        clearInterval(mutationTimer);
      }
    })
  );

  cleanupOnDeactivate = async () => {
    if (!hasMutationSnapshot) {
      return;
    }
    await restoreOriginalCustomizations();
  };

  if (mutationEnabled()) {
    await preserveOriginalCustomizations();
    await resetMutationPalette();
  } else if (hasMutationSnapshot) {
    await restoreOriginalCustomizations();
  }
}

export async function deactivate(): Promise<void> {
  await cleanupOnDeactivate?.();
  cleanupOnDeactivate = undefined;
}
