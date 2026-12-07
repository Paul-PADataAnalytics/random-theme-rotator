import * as vscode from "vscode";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";

const output = vscode.window.createOutputChannel("Random Theme Rotator");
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

  const currentTheme = vscode.workspace
    .getConfiguration("workbench")
    .get<string>("colorTheme");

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

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(output);
  output.appendLine("Random Theme Rotator activated.");

  const commands = [
    vscode.commands.registerCommand("random-theme.rotate-now", rotateToRandomTheme),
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

  let timer: NodeJS.Timeout | undefined;

  const scheduleRotation = (): void => {
    if (timer) {
      clearInterval(timer);
    }

    timer = setInterval(() => {
      void rotateToRandomTheme();
    }, getRotationIntervalMs());
  };

  scheduleRotation();

  const configListener = vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("randomTheme.intervalMinutes")) {
      scheduleRotation();
    }
  });

  context.subscriptions.push(configListener);

  context.subscriptions.push(
    new vscode.Disposable(() => {
      if (timer) {
        clearInterval(timer);
      }
    })
  );
}

export function deactivate(): void {}
