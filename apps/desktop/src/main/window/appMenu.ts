import { homedir } from "node:os"
import { delimiter, join } from "node:path"
import { app, BrowserWindow, dialog, Menu, type MenuItemConstructorOptions } from "electron"
import { WINDOW_BASE_SCALE } from "../../shared/windowZoom"
import { nativeText } from "../i18n/nativeLanguage"
import { channelFromAppName } from "../identity/channel"
import { installCommand } from "../quickEdit/installCommand"
import { showWhatsNew } from "../updates/whatsNew"
import { showDesktopError } from "./desktopError"

interface ReadyUpdateMenuItem {
  version: string
  restart: () => void
}

let readyUpdate: ReadyUpdateMenuItem | null = null
let userQuitAction: () => void = () => app.quit()
let stopServerAction: () => void = () => undefined
// Cmd+W never hides the app; until main installs the close-tab action it does nothing.
let closeTabAction: () => void = () => {}
let checkForUpdatesAction: () => void = () => {}

/** Use the same update check as Settings and the command palette. */
export function setCheckForUpdatesAction(action: () => void): void {
  checkForUpdatesAction = action
}

/** Confirm the optional Terminal setup before changing the user's bin directory. */
async function setUpTerminalCommand(): Promise<void> {
  const confirmed = await dialog.showMessageBox({
    type: "info",
    message: "Set up the pilab Terminal command?",
    detail:
      "The PI Lab app is already installed. This adds an optional command that opens files in PI Lab from Terminal, for example: pilab /path/to/file.py",
    buttons: ["Install Terminal Command", "Cancel"],
    defaultId: 0,
    cancelId: 1,
  })
  if (confirmed.response !== 0) return

  const home = homedir()
  const bin = join(home, ".local", "bin")
  const script = join(process.resourcesPath, "bin", "pilab")
  await installCommand(home, script).then((path) => {
    const onPath = (process.env.PATH ?? "").split(delimiter).includes(bin)
    const message = onPath
      ? `Installed ${path}. Run: pilab /path/to/file.py`
      : `Installed ${path}. Add this line to your shell setup, then open a new terminal:\n\nexport PATH="$HOME/.local/bin:$PATH"`
    return dialog.showMessageBox({ type: "info", message })
  })
}

/** Keep explicit quit behavior when the native menu is rebuilt for updates or language. */
export function setUserQuitAction(action: () => void): void {
  userQuitAction = action
}

/** "Stop Server and Agents…" in the app menu (see window/userQuit.ts). */
export function setStopServerAction(action: () => void): void {
  stopServerAction = action
}

/** Route Cmd+W to the active tab of the focused panel; it never hides or closes the app. */
export function setCloseTabAction(action: () => void): void {
  closeTabAction = action
}

/** Refresh the native menu when a public update becomes ready or is cleared. */
export function setReadyUpdateMenuItem(item: ReadyUpdateMenuItem | null): void {
  readyUpdate = item
  installAppMenu()
}

/** Install native app actions, including Cmd+W to close the active tab (never the window). */
export function installAppMenu(): void {
  const isMac = process.platform === "darwin"
  const appName = app.getName()
  const stable = channelFromAppName(appName) === "stable"

  const item = (
    role: NonNullable<MenuItemConstructorOptions["role"]>,
    label: Parameters<typeof nativeText>[0],
  ): MenuItemConstructorOptions => ({ role, label: nativeText(label) })

  const quitItem: MenuItemConstructorOptions = {
    id: "user-quit",
    label: stable ? nativeText("Quit PI Lab") : `Quit ${appName}`,
    accelerator: "CommandOrControl+Q",
    click: () => userQuitAction(),
  }
  const stopServerItem: MenuItemConstructorOptions = {
    id: "stop-server",
    label: "Stop Server and Agents…",
    click: () => stopServerAction(),
  }
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: appName,
            submenu: [
              stable ? item("about", "About PI Lab") : { role: "about", label: `About ${appName}` },
              {
                id: "check-for-updates",
                label: nativeText("Check for Updates…"),
                click: () => checkForUpdatesAction(),
              },
              {
                id: "whats-new",
                label: nativeText("What’s New…"),
                click: () => {
                  void showWhatsNew(app.getVersion()).catch((error: unknown) => {
                    showDesktopError(nativeText("What’s New"), String(error))
                  })
                },
              },
              ...(app.isPackaged && stable
                ? [
                    {
                      label: nativeText("Set Up 'pilab' for Terminal…"),
                      click: () =>
                        setUpTerminalCommand().catch((error: unknown) =>
                          showDesktopError(
                            nativeText("Could not install the pilab command"),
                            String(error),
                          ),
                        ),
                    },
                  ]
                : []),
              ...(readyUpdate
                ? ([
                    { label: `Ready to update to ${readyUpdate.version}`, enabled: false },
                    { label: "Restart to Update", click: readyUpdate.restart },
                  ] satisfies MenuItemConstructorOptions[])
                : []),
              { type: "separator" },
              stable ? item("hide", "Hide PI Lab") : { role: "hide", label: `Hide ${appName}` },
              item("hideOthers", "Hide Others"),
              item("unhide", "Show All"),
              { type: "separator" },
              stopServerItem,
              quitItem,
            ],
          } satisfies MenuItemConstructorOptions,
        ]
      : [
          {
            label: nativeText("File"),
            submenu: [stopServerItem, quitItem],
          } satisfies MenuItemConstructorOptions,
        ]),
    {
      label: nativeText("Edit"),
      submenu: [
        item("undo", "Undo"),
        item("redo", "Redo"),
        { type: "separator" },
        item("cut", "Cut"),
        item("copy", "Copy"),
        item("paste", "Paste"),
        item("pasteAndMatchStyle", "Paste and Match Style"),
        item("delete", "Delete"),
        item("selectAll", "Select All"),
      ],
    },
    {
      label: nativeText("View"),
      submenu: [
        item("reload", "Reload"),
        item("forceReload", "Force Reload"),
        item("toggleDevTools", "Toggle Developer Tools"),
        { type: "separator" },
        {
          id: "resetzoom",
          label: nativeText("Actual Size"),
          accelerator: "CmdOrCtrl+0",
          click: (_, window) => {
            if (window instanceof BrowserWindow) window.webContents.setZoomFactor(WINDOW_BASE_SCALE)
          },
        },
        item("zoomIn", "Zoom In"),
        item("zoomOut", "Zoom Out"),
        { type: "separator" },
        item("togglefullscreen", "Toggle Full Screen"),
      ],
    },
    {
      label: nativeText("Window"),
      submenu: isMac
        ? [
            { label: "Close", accelerator: "Command+W", click: () => closeTabAction() },
            item("minimize", "Minimize"),
            item("zoom", "Zoom"),
            { type: "separator" },
            item("front", "Bring All to Front"),
          ]
        : [item("minimize", "Minimize"), item("zoom", "Zoom")],
    },
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
