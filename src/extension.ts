import * as vscode from "vscode";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import {
  applyPalette,
  discoverThemeFiles,
  loadThemePalette,
  mutatePalette,
  restoreCustomizations
} from "./themeMutation";

const output = vscode.window.createOutputChannel("Random Theme Rotator");
const liveThemeSettings = [
  "workbench.colorTheme",
  "workbench.colorCustomizations",
  "editor.tokenColorCustomizations",
  "editor.semanticTokenColorCustomizations"
];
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

async function ignoreLiveThemeSettingsInSync(): Promise<void> {
  const syncConfiguration =
    vscode.workspace.getConfiguration("settingsSync");
  const ignoredSettings = syncConfiguration.get<unknown>(
    "ignoredSettings",
    []
  );

  if (!Array.isArray(ignoredSettings)) {
    throw new Error("settingsSync.ignoredSettings must be an array");
  }

  const mergedSettings = Array.from(
    new Set([
      ...ignoredSettings.filter(
        (setting): setting is string => typeof setting === "string"
      ),
      ...liveThemeSettings
    ])
  );

  if (
    mergedSettings.length === ignoredSettings.length &&
    mergedSettings.every((setting, index) => setting === ignoredSettings[index])
  ) {
    return;
  }

  await syncConfiguration.update(
    "ignoredSettings",
    mergedSettings,
    vscode.ConfigurationTarget.Global
  );
  output.appendLine(
    "Excluded live theme and color settings from VS Code Settings Sync."
  );
}

async function rotateToRandomTheme(): Promise<void> {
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
    return;
  }

  const currentTheme = getCurrentTheme();

  const candidates =
    currentTheme && themes.length > 1
      ? themes.filter((theme) => theme !== currentTheme)
      : themes;

  const randomTheme = candidates[Math.floor(Math.random() * candidates.length)];

  await vscode.workspace
    .getConfiguration("workbench")
    .update("colorTheme", randomTheme, vscode.ConfigurationTarget.Global);

  vscode.window.setStatusBarMessage(`Theme changed to ${randomTheme}`, 4000);
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  context.subscriptions.push(output);
  output.appendLine("Random Theme Rotator activated.");

  try {
    await ignoreLiveThemeSettingsInSync();
  } catch (error) {
    output.appendLine(
      `Could not exclude live theme settings from Settings Sync: ${String(
        error
      )}`
    );
    throw error;
  }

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
  let activePalette:
    | Awaited<ReturnType<typeof loadThemePalette>>
    | undefined;

  const originalWorkbenchCustomizations = {
    ...(vscode.workspace
      .getConfiguration("workbench")
      .get<Record<string, unknown>>("colorCustomizations", {}) ?? {})
  };
  const originalTokenCustomizations = {
    ...(vscode.workspace
      .getConfiguration("editor")
      .get<Record<string, unknown>>("tokenColorCustomizations", {}) ?? {})
  };
  const originalSemanticCustomizations = {
    ...(vscode.workspace
      .getConfiguration("editor")
      .get<Record<string, unknown>>(
        "semanticTokenColorCustomizations",
        {}
      ) ?? {})
  };

  const mutationEnabled = (): boolean =>
    vscode.workspace
      .getConfiguration("randomTheme")
      .get<boolean>("mutation.enabled", true);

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
        255,
        vscode.workspace
          .getConfiguration("randomTheme")
          .get<number>("mutation.maxColorDelta", 5)
      )
    );

  const scheduleMutation = (): void => {
    if (mutationTimer) {
      clearInterval(mutationTimer);
      mutationTimer = undefined;
    }

    if (!mutationEnabled() || !activePalette) {
      return;
    }

    mutationTimer = setInterval(() => {
      void mutateOnce();
    }, getMutationIntervalMs());
  };

  const mutateOnce = async (): Promise<void> => {
    if (!mutationEnabled() || !activePalette || mutating) {
      return;
    }

    mutating = true;
    try {
      activePalette = mutatePalette(activePalette, getMutationDelta());
      await applyPalette(
        activePalette,
        originalWorkbenchCustomizations,
        originalTokenCustomizations,
        originalSemanticCustomizations
      );
    } catch (error) {
      output.appendLine(`Color mutation failed: ${String(error)}`);
    } finally {
      mutating = false;
    }
  };

  const resetMutationPalette = async (): Promise<void> => {
    activePalette = await loadThemePalette(getCurrentTheme());

    if (!activePalette) {
      output.appendLine(
        `Cannot mutate "${getCurrentTheme()}" because its theme file is not visible to this extension host.`
      );
      scheduleMutation();
      return;
    }

    output.appendLine(
      `Loaded ${Object.keys(activePalette.workbench).length} workbench colors and ${activePalette.tokenRules.length} token rules from "${getCurrentTheme()}".`
    );
    await applyPalette(
      activePalette,
      originalWorkbenchCustomizations,
      originalTokenCustomizations,
      originalSemanticCustomizations
    );
    scheduleMutation();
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
      await rotateToRandomTheme();
      updateThemeStatus();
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
      "random-theme.toggle-mutation",
      async () => {
        const enabled = mutationEnabled();
        await vscode.workspace
          .getConfiguration("randomTheme")
          .update(
            "mutation.enabled",
            !enabled,
            vscode.ConfigurationTarget.Global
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
  void resetMutationPalette();

  const configListener = vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("randomTheme.intervalMinutes")) {
      scheduleRotation();
    }

    if (event.affectsConfiguration("workbench.colorTheme")) {
      updateThemeStatus();
      void resetMutationPalette();
    }

    if (event.affectsConfiguration("randomTheme.mutation")) {
      if (!mutationEnabled()) {
        if (mutationTimer) {
          clearInterval(mutationTimer);
          mutationTimer = undefined;
        }
        void restoreCustomizations(
          originalWorkbenchCustomizations,
          originalTokenCustomizations,
          originalSemanticCustomizations
        );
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
}

export function deactivate(): void {}
