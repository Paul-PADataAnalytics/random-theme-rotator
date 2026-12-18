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

export async function loadThemePalettes(): Promise<
  Array<ThemePalette & { label: string }>
> {
  const themes = await discoverThemeFiles();
  return Promise.all(
    themes.map(async (theme) => ({
      label: theme.label,
      ...(await loadThemeFile(theme.filePath))
    }))
  );
}

type MutationDirection = "darken" | "lighten";

function parseHexColor(
  value: string
): { rgb: [number, number, number]; alpha: string } | undefined {
  const match = value.match(
    /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
  );
  if (!match) {
    return undefined;
  }

  let hex = match[1];
  if (hex.length === 3 || hex.length === 4) {
    hex = Array.from(hex)
      .map((character) => character + character)
      .join("");
  }

  return {
    rgb: [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16)
    ],
    alpha: hex.slice(6)
  };
}

function rgbToHsl(
  [red, green, blue]: [number, number, number]
): [number, number, number] {
  const channels = [red / 255, green / 255, blue / 255];
  const [r, g, b] = channels;
  const maximum = Math.max(...channels);
  const minimum = Math.min(...channels);
  const lightness = (maximum + minimum) / 2;

  if (maximum === minimum) {
    return [0, 0, lightness];
  }

  const delta = maximum - minimum;
  const saturation =
    lightness > 0.5
      ? delta / (2 - maximum - minimum)
      : delta / (maximum + minimum);
  let hue: number;

  if (maximum === r) {
    hue = (g - b) / delta + (g < b ? 6 : 0);
  } else if (maximum === g) {
    hue = (b - r) / delta + 2;
  } else {
    hue = (r - g) / delta + 4;
  }

  return [hue / 6, saturation, lightness];
}

function hslToRgb(
  [hue, saturation, lightness]: [number, number, number]
): [number, number, number] {
  if (saturation === 0) {
    const channel = Math.round(lightness * 255);
    return [channel, channel, channel];
  }

  const hueToRgb = (p: number, q: number, t: number): number => {
    let adjusted = t;
    if (adjusted < 0) {
      adjusted++;
    }
    if (adjusted > 1) {
      adjusted--;
    }
    if (adjusted < 1 / 6) {
      return p + (q - p) * 6 * adjusted;
    }
    if (adjusted < 1 / 2) {
      return q;
    }
    if (adjusted < 2 / 3) {
      return p + (q - p) * (2 / 3 - adjusted) * 6;
    }
    return p;
  };

  const q =
    lightness < 0.5
      ? lightness * (1 + saturation)
      : lightness + saturation - lightness * saturation;
  const p = 2 * lightness - q;

  return [
    Math.round(hueToRgb(p, q, hue + 1 / 3) * 255),
    Math.round(hueToRgb(p, q, hue) * 255),
    Math.round(hueToRgb(p, q, hue - 1 / 3) * 255)
  ];
}

function mutateHexColor(
  value: string,
  maximumDelta: number,
  direction: MutationDirection
): string {
  const parsed = parseHexColor(value);
  if (!parsed) {
    return value;
  }

  const [hue, saturation, lightness] = rgbToHsl(parsed.rgb);
  const magnitude =
    (1 + Math.floor(Math.random() * maximumDelta)) / 255;
  const delta = direction === "darken" ? -magnitude : magnitude;
  const mutated = hslToRgb([
    hue,
    saturation,
    Math.max(0, Math.min(1, lightness + delta))
  ]);

  return `#${mutated
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("")}${parsed.alpha}`;
}

function mutateColorRecord(
  colors: Record<string, string>,
  maximumDelta: number,
  getDirection: (key: string) => MutationDirection | undefined
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(colors).map(([key, value]) => {
      const direction = getDirection(key);
      return [
        key,
        direction
          ? mutateHexColor(value, maximumDelta, direction)
          : value
      ];
    })
  );
}

function relativeLuminance(value: string | undefined): number {
  const parsed = value ? parseHexColor(value) : undefined;
  if (!parsed) {
    return 0;
  }

  const linear = parsed.rgb.map((channel) => {
    const component = channel / 255;
    return component <= 0.04045
      ? component / 12.92
      : ((component + 0.055) / 1.055) ** 2.4;
  });

  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}

function contrastRatio(
  first: string | undefined,
  second: string | undefined
): number {
  if (!first || !second || !parseHexColor(first) || !parseHexColor(second)) {
    return 0;
  }

  const firstLuminance = relativeLuminance(first);
  const secondLuminance = relativeLuminance(second);
  return (
    (Math.max(firstLuminance, secondLuminance) + 0.05) /
    (Math.min(firstLuminance, secondLuminance) + 0.05)
  );
}

function preserveContrast(
  originalForeground: string,
  originalBackground: string,
  mutatedForeground: string,
  mutatedBackground = originalBackground
): string {
  return contrastRatio(mutatedForeground, mutatedBackground) <
    contrastRatio(originalForeground, originalBackground)
    ? originalForeground
    : mutatedForeground;
}

function preserveWorkbenchContrast(
  original: Record<string, string>,
  mutated: Record<string, string>
): void {
  const pairs = [
    ["editor.foreground", "editor.background"],
    ["sideBar.foreground", "sideBar.background"],
    ["activityBar.foreground", "activityBar.background"],
    ["tab.activeForeground", "tab.activeBackground"],
    ["tab.inactiveForeground", "tab.inactiveBackground"],
    ["panelTitle.activeForeground", "panel.background"],
    ["statusBar.foreground", "statusBar.background"],
    ["titleBar.activeForeground", "titleBar.activeBackground"],
    ["button.foreground", "button.background"],
    ["input.foreground", "input.background"],
    ["dropdown.foreground", "dropdown.background"],
    ["editorWidget.foreground", "editorWidget.background"],
    ["editorSuggestWidget.foreground", "editorSuggestWidget.background"],
    ["notifications.foreground", "notifications.background"],
    ["terminal.foreground", "terminal.background"]
  ];

  for (const [foregroundKey, backgroundKey] of pairs) {
    const originalForeground = original[foregroundKey];
    const originalBackground = original[backgroundKey];
    const mutatedForeground = mutated[foregroundKey];
    const mutatedBackground = mutated[backgroundKey];
    if (
      !originalForeground ||
      !originalBackground ||
      !mutatedForeground ||
      !mutatedBackground
    ) {
      continue;
    }

    mutated[foregroundKey] = preserveContrast(
      originalForeground,
      originalBackground,
      mutatedForeground,
      mutatedBackground
    );
  }
}

const safeMutableBackgrounds = new Set([
  "editor.background",
  "editorWidget.background",
  "editorSuggestWidget.background",
  "editorHoverWidget.background",
  "input.background",
  "dropdown.background",
  "notifications.background",
  "peekViewEditor.background",
  "peekViewResult.background",
  "terminal.background"
]);

function shouldMutateWorkbenchColor(
  key: string,
  value: string,
  isDarkTheme: boolean
): MutationDirection | undefined {
  const normalizedKey = key.toLowerCase();
  const luminance = relativeLuminance(value);
  if (normalizedKey.includes("foreground")) {
    return isDarkTheme ? "lighten" : "darken";
  }

  if (!safeMutableBackgrounds.has(key)) {
    return undefined;
  }

  if (
    (isDarkTheme && luminance > 0.35) ||
    (!isDarkTheme && luminance < 0.65)
  ) {
    return undefined;
  }

  return isDarkTheme ? "darken" : "lighten";
}

function mutateContrastingColor(
  original: string,
  maximumDelta: number,
  direction: MutationDirection,
  background: string | undefined
): string {
  const mutated = mutateHexColor(original, maximumDelta, direction);
  return background
    ? preserveContrast(original, background, mutated)
    : mutated;
}

export function mutatePalette(
  palette: ThemePalette,
  maximumDelta: number
): ThemePalette {
  const isDarkTheme =
    relativeLuminance(palette.workbench["editor.background"]) > 0.42
      ? false
      : true;
  const foregroundDirection: MutationDirection = isDarkTheme
    ? "lighten"
    : "darken";
  const backgroundDirection: MutationDirection = isDarkTheme
    ? "darken"
    : "lighten";
  const boundedDelta = Math.max(1, Math.min(10, Math.round(maximumDelta)));
  const workbench = mutateColorRecord(
    palette.workbench,
    boundedDelta,
    (key) => shouldMutateWorkbenchColor(key, palette.workbench[key], isDarkTheme)
  );
  for (const key of Object.keys(workbench)) {
    if (
      !shouldMutateWorkbenchColor(key, palette.workbench[key], isDarkTheme)
    ) {
      delete workbench[key];
    }
  }
  const editorBackground =
    palette.workbench["editor.background"] ?? workbench["editor.background"];

  preserveWorkbenchContrast(palette.workbench, workbench);

  return {
    workbench,
    tokenRules: palette.tokenRules.map((rule) => ({
      ...rule,
      settings: Object.fromEntries(
        Object.entries(rule.settings).map(([key, value]) => [
          key,
          typeof value === "string"
            ? key.toLowerCase() === "background"
              ? mutateHexColor(
                  value,
                  boundedDelta,
                  backgroundDirection
                )
              : mutateContrastingColor(
                value,
                boundedDelta,
                foregroundDirection,
                editorBackground
              )
            : value
        ])
      )
    })),
    semantic: Object.fromEntries(
      Object.entries(palette.semantic).map(([key, value]) => [
        key,
        mutateContrastingColor(
          value,
          boundedDelta,
          foregroundDirection,
          editorBackground
        )
      ])
    )
  };
}

export async function applyPalette(
  palette: ThemePalette,
  userWorkbench: Record<string, unknown> | undefined,
  userTokenColors: Record<string, unknown> | undefined,
  userSemanticColors: Record<string, unknown> | undefined,
  target = vscode.ConfigurationTarget.Workspace
): Promise<void> {
  const originalRules = Array.isArray(userTokenColors?.textMateRules)
    ? userTokenColors.textMateRules
    : [];
  const originalSemanticRules =
    typeof userSemanticColors?.rules === "object" &&
    userSemanticColors.rules !== null
      ? (userSemanticColors.rules as Record<string, unknown>)
      : {};

  await vscode.workspace
    .getConfiguration("workbench")
    .update(
      "colorCustomizations",
      { ...palette.workbench, ...userWorkbench },
      target
    );

  await vscode.workspace
    .getConfiguration("editor")
    .update(
      "tokenColorCustomizations",
      {
        ...userTokenColors,
        textMateRules: [...palette.tokenRules, ...originalRules]
      },
      target
    );

  await vscode.workspace
    .getConfiguration("editor")
    .update(
      "semanticTokenColorCustomizations",
      {
        ...userSemanticColors,
        rules: { ...palette.semantic, ...originalSemanticRules }
      },
      target
    );
}

export async function restoreCustomizations(
  userWorkbench: Record<string, unknown> | undefined,
  userTokenColors: Record<string, unknown> | undefined,
  userSemanticColors: Record<string, unknown> | undefined,
  target = vscode.ConfigurationTarget.Workspace
): Promise<void> {
  await vscode.workspace
    .getConfiguration("workbench")
    .update(
      "colorCustomizations",
      userWorkbench,
      target
    );
  await vscode.workspace
    .getConfiguration("editor")
    .update(
      "tokenColorCustomizations",
      userTokenColors,
      target
    );
  await vscode.workspace
    .getConfiguration("editor")
    .update(
      "semanticTokenColorCustomizations",
      userSemanticColors,
      target
    );
}
