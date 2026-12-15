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

By default, the extension mutates every color exposed by the active theme
every five seconds. Syntax, semantic, and other foreground text colors only
move darker, while workbench UI and background colors only move lighter. Each
red, green, and blue channel changes independently by one to five points.
Changes are applied live through VS Code's color customization settings; no
theme file needs to be copied and VS Code does not need to reload.

The extension adds the live theme and color customization settings to
`settingsSync.ignoredSettings` before starting rotation or mutation. This
prevents frequent local visual changes from being uploaded by VS Code Settings
Sync while preserving any entries already ignored by the user. The extension's
stable configuration settings, such as its interval, continue to synchronize
normally.

Configure this with:

- `randomTheme.mutation.enabled`
- `randomTheme.mutation.intervalSeconds`
- `randomTheme.mutation.maxColorDelta`

Run **Random Theme: Toggle Color Mutation** from the Command Palette to pause
or resume it. Pausing restores the color customization settings that existed
before the extension started.

VS Code does not expose the resolved color palette through its public
extension API. The extension therefore reads the active theme contribution
from its file, mutates its workbench, syntax, and semantic colors, and applies
the result as live customization settings. A theme file that is not visible to
the extension host cannot be mutated.
