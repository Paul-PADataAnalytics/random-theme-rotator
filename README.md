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
