import * as vscode from "vscode";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { parse, type ParseError } from "jsonc-parser";

export interface DiscoveredTheme {
  label: string;
  filePath: string;
}

interface ThemeFile {
  include?: string;
  colors?: Record<string, unknown>;
  tokenColors?: unknown;
  semanticTokenColors?: Record<string, unknown>;
}

interface ThemePalette {
  workbench: Record<string, string>;
  tokenRules: Array<{
    scope?: string | string[];
    settings: Record<string, unknown>;
  }>;
  semantic: Record<string, string>;
}

function addThemesFromManifest(
  manifestPath: string,
  manifest: unknown,
  themes: Map<string, DiscoveredTheme>,
  localization: Record<string, unknown> = {}
): void {
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    !("contributes" in manifest) ||
    typeof manifest.contributes !== "object" ||
    manifest.contributes === null ||
    !("themes" in manifest.contributes) ||
    !Array.isArray(manifest.contributes.themes)
  ) {
    return;
  }

  for (const theme of manifest.contributes.themes) {
    if (
      typeof theme === "object" &&
      theme !== null &&
      "label" in theme &&
      typeof theme.label === "string" &&
      "path" in theme &&
      typeof theme.path === "string"
    ) {
      const localizedLabel = theme.label.replace(
        /^%(.+)%$/,
        (_match: string, key: string) =>
          typeof localization[key] === "string"
            ? (localization[key] as string)
            : theme.label
      );
      themes.set(localizedLabel, {
        label: localizedLabel,
        filePath: path.resolve(path.dirname(manifestPath), theme.path)
      });
    }
  }
}

async function readJsonc(filePath: string): Promise<unknown | undefined> {
  let content: string;
  try {
    content = await fs.readFile(filePath, "utf8");
  } catch {
    return undefined;
  }

  const errors: ParseError[] = [];
  const value = parse(content, errors, {
    allowTrailingComma: true,
    disallowComments: false
  });
  return errors.length === 0 ? value : undefined;
}

async function scanExtensionRoot(
  root: string,
  themes: Map<string, DiscoveredTheme>
): Promise<void> {
  let entries: Array<{ name: string; isDirectory(): boolean }>;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const manifestPath = path.join(root, entry.name, "package.json");
    const manifest = await readJsonc(manifestPath);
    const localization = await readJsonc(
      path.join(root, entry.name, "package.nls.json")
    );
    addThemesFromManifest(
      manifestPath,
      manifest,
      themes,
      typeof localization === "object" && localization !== null
        ? (localization as Record<string, unknown>)
        : {}
    );
  }
}

export async function discoverThemeFiles(): Promise<DiscoveredTheme[]> {
  const themes = new Map<string, DiscoveredTheme>();

  for (const extension of vscode.extensions.all) {
    const localization = await readJsonc(
      path.join(extension.extensionPath, "package.nls.json")
    );
    addThemesFromManifest(
      path.join(extension.extensionPath, "package.json"),
      extension.packageJSON,
      themes,
      typeof localization === "object" && localization !== null
        ? (localization as Record<string, unknown>)
        : {}
    );
  }

  const roots = [
    path.join(vscode.env.appRoot, "extensions"),
    path.join(homedir(), ".vscode", "extensions"),
    path.join(homedir(), ".vscode-server", "extensions"),
    path.join(homedir(), ".vscode-remote", "extensions")
  ];

  for (const root of new Set(roots)) {
    await scanExtensionRoot(root, themes);
  }

  return Array.from(themes.values());
}

function copyStringColors(
  source: Record<string, unknown> | undefined
): Record<string, string> {
  if (!source) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(source).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  );
}

function mergeTokenColors(
  source: unknown
): ThemePalette["tokenRules"] {
  if (!Array.isArray(source)) {
    return [];
  }

  return source.flatMap((rule) => {
    if (
      typeof rule !== "object" ||
      rule === null ||
      !("settings" in rule) ||
      typeof rule.settings !== "object" ||
      rule.settings === null
    ) {
      return [];
    }

    const scope =
      "scope" in rule &&
      (typeof rule.scope === "string" || Array.isArray(rule.scope))
        ? (rule.scope as string | string[])
        : undefined;

    return [
      {
        scope,
        settings: { ...(rule.settings as Record<string, unknown>) }
      }
    ];
  });
}

async function loadThemeFile(
  filePath: string,
  visited = new Set<string>()
): Promise<ThemePalette> {
  const normalizedPath = path.resolve(filePath);
  if (visited.has(normalizedPath)) {
    return { workbench: {}, tokenRules: [], semantic: {} };
  }
  visited.add(normalizedPath);

  const parsed = await readJsonc(normalizedPath);
  if (typeof parsed !== "object" || parsed === null) {
    return { workbench: {}, tokenRules: [], semantic: {} };
  }

  const theme = parsed as ThemeFile;
  const inherited = theme.include
    ? await loadThemeFile(path.resolve(path.dirname(normalizedPath), theme.include), visited)
    : { workbench: {}, tokenRules: [], semantic: {} };

  return {
    workbench: {
      ...inherited.workbench,
      ...copyStringColors(theme.colors)
    },
    tokenRules: [...inherited.tokenRules, ...mergeTokenColors(theme.tokenColors)],
    semantic: {
      ...inherited.semantic,
      ...copyStringColors(theme.semanticTokenColors)
    }
  };
}

export async function loadThemePalette(
  label: string
): Promise<ThemePalette | undefined> {
  const theme = (await discoverThemeFiles()).find(
    (candidate) => candidate.label === label
  );
  return theme ? loadThemeFile(theme.filePath) : undefined;
}

type MutationDirection = "darken" | "lighten";

function mutateHexColor(
  value: string,
  maximumDelta: number,
  direction: MutationDirection
): string {
  const match = value.match(
    /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
  );
  if (!match) {
    return value;
  }

  let hex = match[1];
  if (hex.length === 3 || hex.length === 4) {
    hex = Array.from(hex)
      .map((character) => character + character)
      .join("");
  }

  const channels = [0, 2, 4].map((offset) =>
    Number.parseInt(hex.slice(offset, offset + 2), 16)
  );
  const alpha = hex.slice(6);
  const mutated = channels.map((channel) => {
    const magnitude = 1 + Math.floor(Math.random() * maximumDelta);
    const delta = direction === "darken" ? -magnitude : magnitude;
    return Math.max(0, Math.min(255, channel + delta))
      .toString(16)
      .padStart(2, "0");
  });

  return `#${mutated.join("")}${alpha}`;
}

function mutateColorRecord(
  colors: Record<string, string>,
  maximumDelta: number,
  getDirection: (key: string) => MutationDirection
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(colors).map(([key, value]) => [
      key,
      mutateHexColor(value, maximumDelta, getDirection(key))
    ])
  );
}

export function mutatePalette(
  palette: ThemePalette,
  maximumDelta: number
): ThemePalette {
  return {
    workbench: mutateColorRecord(
      palette.workbench,
      maximumDelta,
      (key) => key.toLowerCase().includes("foreground") ? "darken" : "lighten"
    ),
    tokenRules: palette.tokenRules.map((rule) => ({
      ...rule,
      settings: Object.fromEntries(
        Object.entries(rule.settings).map(([key, value]) => [
          key,
          typeof value === "string"
            ? mutateHexColor(
                value,
                maximumDelta,
                key.toLowerCase() === "background" ? "lighten" : "darken"
              )
            : value
        ])
      )
    })),
    semantic: mutateColorRecord(
      palette.semantic,
      maximumDelta,
      () => "darken"
    )
  };
}

export async function applyPalette(
  palette: ThemePalette,
  userWorkbench: Record<string, unknown>,
  userTokenColors: Record<string, unknown>,
  userSemanticColors: Record<string, unknown>
): Promise<void> {
  const originalRules = Array.isArray(userTokenColors.textMateRules)
    ? userTokenColors.textMateRules
    : [];
  const originalSemanticRules =
    typeof userSemanticColors.rules === "object" &&
    userSemanticColors.rules !== null
      ? (userSemanticColors.rules as Record<string, unknown>)
      : {};

  await vscode.workspace
    .getConfiguration("workbench")
    .update(
      "colorCustomizations",
      { ...userWorkbench, ...palette.workbench },
      vscode.ConfigurationTarget.Global
    );

  await vscode.workspace
    .getConfiguration("editor")
    .update(
      "tokenColorCustomizations",
      {
        ...userTokenColors,
        textMateRules: [...palette.tokenRules, ...originalRules]
      },
      vscode.ConfigurationTarget.Global
    );

  await vscode.workspace
    .getConfiguration("editor")
    .update(
      "semanticTokenColorCustomizations",
      {
        ...userSemanticColors,
        rules: { ...palette.semantic, ...originalSemanticRules }
      },
      vscode.ConfigurationTarget.Global
    );
}

export async function restoreCustomizations(
  userWorkbench: Record<string, unknown>,
  userTokenColors: Record<string, unknown>,
  userSemanticColors: Record<string, unknown>
): Promise<void> {
  await vscode.workspace
    .getConfiguration("workbench")
    .update(
      "colorCustomizations",
      userWorkbench,
      vscode.ConfigurationTarget.Global
    );
  await vscode.workspace
    .getConfiguration("editor")
    .update(
      "tokenColorCustomizations",
      userTokenColors,
      vscode.ConfigurationTarget.Global
    );
  await vscode.workspace
    .getConfiguration("editor")
    .update(
      "semanticTokenColorCustomizations",
      userSemanticColors,
      vscode.ConfigurationTarget.Global
    );
}
