# Random Theme Rotator

A VS Code extension that selects a random installed color theme every 15
minutes.

## Run locally

1. Install dependencies with `npm install`.
2. Compile with `npm run compile`.
3. Open this folder in VS Code.
4. Select **Run and Debug** in the Activity Bar.
5. Choose **Run Extension**, then press `F5`.

Do not select **Node.js** in the debugger picker. This project is a VS Code
extension and must run in an Extension Development Host.

Run **Random Theme: Copy Installed Themes** and inspect the **Random Theme
Rotator** output channel to view the discovered theme names. In Remote
windows, installed theme extension manifests are discovered from the standard
VS Code extension directories because they may not be visible through
`vscode.extensions.all` in the development host.

The rotator always includes VS Code's built-in themes. If a theme extension is
installed on the local/client side of a Remote connection and cannot be
detected, copy its exact display name into the `randomTheme.themes` setting:

```json
"randomTheme.themes": [
  "My Local Theme",
  "My Other Local Theme"
]
```

To avoid a malformed extension theme, the dynamically generated **Random Color
Theme 1** and **Random Color Theme 2** entries can simply be excluded by using a
non-empty `randomTheme.themes` list.

Run **Random Theme: Rotate Now** from the Command Palette to switch themes
immediately.

The interval defaults to 15 minutes and can be changed with the
`randomTheme.intervalMinutes` setting.

The status bar shows the current theme and a countdown to the next rotation.
Click either status-bar control to rotate immediately and start a fresh
countdown. Automatic rotations also start a fresh countdown.

## Color mutation

Color mutation is opt-in and disabled by default. When enabled, the extension
mutates colors exposed by the active theme every five seconds. Syntax,
semantic, and other foreground text colors move away from the theme's
background: lighter in dark themes and darker in light themes. Backgrounds
move in the opposite direction. Mutation changes only lightness, preserving
hue and saturation, and is always recalculated from the original palette.

The configured delta is hard-capped at ten lightness points so repeated
rotation cannot accumulate toward white or black. Core foreground/background
pairs retain at least their original contrast ratio, including the editor,
sidebar, tabs, inputs, notifications, terminal, syntax, and semantic tokens.
Structural chrome is never written as a customization: tab strips, title bars,
command centers, sidebars, panels, status bars, borders, shadows, icon
palettes, charts, and other accents remain owned by VS Code's active theme.
Only foreground colors and a small allowlist of editor/input/widget
backgrounds can receive mutation.
Changes are applied live through VS Code's color customization settings; no
theme file needs to be copied and VS Code does not need to reload.

Theme changes and temporary mutation customizations are stored at workspace
scope, so they do not rewrite the user's global settings and are not uploaded
by VS Code Settings Sync. The extension's stable configuration settings, such
as its interval, continue to synchronize normally.

On upgrade, the extension also removes complete palettes left in global
settings by older versions. It matches those overrides against all installed
theme files and recognizes the unusually large generated payload even when a
client-side theme is not visible to a Remote extension host. The previous
settings are backed up before cleanup. Run **Random Theme: Repair Legacy Color
Customizations** if cleanup needs to be repeated manually.

Generated legacy snapshots are discarded rather than restored, and while
mutation is disabled the extension watches for Settings Sync reintroducing the
old color payload and removes it automatically. Rotations also clear stale
generated payloads before and after the theme setting changes, including
partial payloads restored by Settings Sync.

Configure this with:

- `randomTheme.mutation.enabled`
- `randomTheme.mutation.intervalSeconds`
- `randomTheme.mutation.maxColorDelta`

Run **Random Theme: Toggle Color Mutation** from the Command Palette to pause
or resume it. Pausing restores the color customization settings that existed
before mutation began. The extension also restores those settings when it is
deactivated and recovers them after an interrupted session before applying a
new palette. Explicit user workbench color customizations take precedence over
the generated theme colors.

VS Code does not expose the resolved color palette through its public
extension API. The extension therefore reads the active theme contribution
from its file, mutates its workbench, syntax, and semantic colors, and applies
the result as live customization settings. A theme file that is not visible to
the extension host cannot be mutated.
