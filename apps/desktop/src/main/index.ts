import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, statSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { basename, join, resolve } from "node:path"
import { resolveDataDir } from "@pi-lab/local-db/paths"
import { app, BrowserWindow, dialog, ipcMain, nativeImage, powerMonitor, screen } from "electron"
import {
  APP_ICON_BADGE_CHANNEL,
  APP_ICON_GET_CHANNEL,
  APP_ICON_IDENTITY_CHANNEL,
  APP_ICON_PREVIEW_CHANNEL,
  APP_ICON_SET_CHANNEL,
  isAppIconSelection,
} from "../shared/appIcon"
import {
  BACKGROUND_TRAY_OPEN_DASHBOARD_CHANNEL,
  BACKGROUND_TRAY_OPEN_FILE_CHANNEL,
  BACKGROUND_TRAY_OPEN_PROJECT_CHANNEL,
  BACKGROUND_TRAY_RESTART_TO_UPDATE_CHANNEL,
  BACKGROUND_TRAY_SNAPSHOT_CHANNEL,
  type BackgroundTraySnapshot,
} from "../shared/backgroundTray"
import { LOCAL_SERVER_OFF_CHANNEL } from "../shared/localServer"
import {
  QUICK_EDIT_CLOSE_CHANNEL,
  QUICK_EDIT_CURRENT_CHANNEL,
  QUICK_EDIT_EDITOR_VIM_CHANNEL,
  QUICK_EDIT_OPEN_CHANNEL,
  QUICK_EDIT_PYTHON_KILL_CHANNEL,
  QUICK_EDIT_PYTHON_OPTIONS_CHANNEL,
  QUICK_EDIT_PYTHON_RUN_CHANNEL,
  QUICK_EDIT_PYTHON_SELECT_CHANNEL,
  QUICK_EDIT_READ_CHANNEL,
  QUICK_EDIT_READY_CHANNEL,
  QUICK_EDIT_RESOLVE_ROUTE_CHANNEL,
  QUICK_EDIT_ROUTE_CHANNEL,
  QUICK_EDIT_ROUTES_READY_CHANNEL,
  QUICK_EDIT_SAVE_CHANNEL,
  QUICK_EDIT_SAVE_UNTITLED_CHANNEL,
  QUICK_EDIT_SHOW_FULL_CHANNEL,
  QUICK_EDIT_SHOW_SETTINGS_CHANNEL,
  QUICK_EDIT_STAT_CHANNEL,
  type QuickEditTarget,
} from "../shared/quickEdit"
import { RESET_APP_CHANNEL } from "../shared/shutdown"
import type { ArtifactWindow } from "../shared/threadArtifacts"
import { UPDATE_CHECK_CHANNEL, UPDATE_SNAPSHOT_CHANNEL } from "../shared/updates"
import type { BackgroundTray } from "./background/tray"
import {
  AlphaBuildResetFailure,
  prepareAlphaBuildData,
  readAlphaBuildId,
} from "./db/alphaBuildReset"
import { applyReset, approveReset, resetBackups } from "./db/resetApp"
import type { DesktopRuntime } from "./desktopRuntime"
import { loadNativeLanguage, nativeText } from "./i18n/nativeLanguage"
import { applyMacDockIcon, applyOptionalIcon } from "./identity/appIcon"
import {
  alphaIconNeedsRecolor,
  loadAppIconSelection,
  resolveSelectedAppIconPath,
  resolveStartupAppIcon,
  saveAppIconSelection,
} from "./identity/appIconSelection"
import { createAlphaDockIcon } from "./identity/betaDockIcon"
import { channelDataDir, channelIdentity, resolveAppChannel } from "./identity/channel"
import { localServerAtStart } from "./machines/machineStore"
import { FullBootScheduler } from "./quickEdit/fullBootScheduler"
import { firstFileArgument } from "./quickEdit/launchArgs"
import { QuickEditFiles } from "./quickEdit/service"
import { isTestMode, testNativeDialogs } from "./runtime/env"
import { installTestDialogResponder } from "./runtime/testDialogs"
import { localServerPid, stopServerSync } from "./server/launcher"
import { assertAlphaResetDaemonIdleSync } from "./terminal/alphaResetProbe"
import {
  daemonSocketCandidates,
  resolveDaemonEntry,
  resolveDaemonSockets,
} from "./terminal/socketPath"
import { registerAnalysisReportScheme } from "./trpc/science/analysis/reportScheme"
import { checkForUpdates, publishUpdateMessage, updateSnapshot } from "./updates/feedback"
import { publicReleaseFromPackage } from "./updates/release"
import {
  installAppMenu,
  setCheckForUpdatesAction,
  setCloseTabAction,
  setStopServerAction,
  setUserQuitAction,
} from "./window/appMenu"
import { installCloseTabAction } from "./window/closeTabAction"
import { showDesktopError } from "./window/desktopError"
import { createMainWindow, loadWindowPage } from "./window/mainWindow"
import { installShutdownGuard } from "./window/shutdownGuard"
import { liveStartAtLoginService } from "./window/startAtLogin"
import {
  readTasksWindowBounds,
  saveTasksWindowBounds,
  visibleTasksWindowBounds,
} from "./window/tasksWindowBounds"
import {
  createStopServerAction,
  createUserQuitAction,
  hasRunningWork,
  logoutWorkDialog,
  QUIT_DIALOG_BUTTONS,
  QUIT_DIALOG_CANCEL,
  quitChoiceFromButton,
  quitDialogDetail,
  quitDialogNotebooks,
  stopWorkDialog,
} from "./window/userQuit"

/**
 * The small entry starts a file in quick edit before importing fullRuntime.
 * Full services start after the caret is ready or immediately for a full-app
 * request.
 */

// Test mode never shows a native message dialog: install the responder before
// any startup path can raise one (see runtime/testDialogs.ts). Only
// PI_LAB_TEST_NATIVE_DIALOGS=1 keeps the real dialogs for Accessibility tests.
if (isTestMode && !testNativeDialogs)
  installTestDialogResponder(dialog, (line) => console.log(line))

// Test mode never reads the login keychain: safeStorage uses Chromium's fixed mock
// key instead. Each Alpha build has a new ad-hoc signature, so macOS may ask again
// for keychain access, and a refused or failed request leaves safeStorage
// unavailable until the app restarts.
if (isTestMode) app.commandLine.appendSwitch("use-mock-keychain")

// Set the channel before reading userData or opening the database. The packaged
// metadata is injected by electron-builder; source runs use Alpha.
const channel = resolveAppChannel(app.isPackaged, app.getAppPath())
const publicRelease = publicReleaseFromPackage(app.isPackaged, app.getAppPath())
const iconChannel = publicRelease?.channel ?? channel
const identity = channelIdentity(channel)
app.setName(identity.name)
registerAnalysisReportScheme()

// Step 1 — redirect on-disk state before Electron (or the DB) touches the
// default userData path. The local DB and terminal socket follow this same root.
const dataDirOverride = channelDataDir(channel, process.env.PI_LAB_DATA_DIR)
if (dataDirOverride) {
  mkdirSync(dataDirOverride, { recursive: true })
  process.env.PI_LAB_DATA_DIR = dataDirOverride
  app.setPath("userData", dataDirOverride)
}

/** Check all daemon generations, including idle-looking shells and background jobs. */
function requireIdleDaemons(): void {
  const sockets = resolveDaemonSockets()
  for (const path of daemonSocketCandidates(sockets.folder, sockets.pinned, null)) {
    assertAlphaResetDaemonIdleSync(resolveDaemonEntry(), path)
  }
}

let didReset = false

/** A manual reset runs after the old app exits and before Chromium opens its profile. */
function prepareFreshStart(): boolean {
  const data = resolveDataDir()
  const profile = app.getPath("userData")
  try {
    didReset = applyReset(data, profile, process.argv, () => {
      requireIdleDaemons()
      stopServerSync(
        data,
        isTestMode || !app.isPackaged || process.platform !== "darwin"
          ? null
          : `${identity.autostartName}.server`,
      )
      requireIdleDaemons()
    })
    return true
  } catch (cause) {
    dialog.showErrorBox(
      "PI Lab could not reset",
      `${String(cause)}\n\n${resetBackups(data, profile).join("\n")}`,
    )
    return false
  }
}

/**
 * Step 3 — a new packaged Alpha build starts from an empty data dir, like a
 * fresh install. Runs after the instance lock and before Electron is ready, so
 * Chromium has not opened its storage there yet; Chromium's lock entries and the
 * daemon socket stay in place. A failure is shown, the app quits, and the build
 * marker is not written, so the next launch retries.
 */
function prepareAlphaBuild(): boolean {
  if (!app.isPackaged || channel !== "alpha" || !dataDirOverride) return true
  const dataDir = dataDirOverride
  const sockets = resolveDaemonSockets()
  // Every daemon socket, of this build's daemon and of older ones that still drain.
  const socketPaths = daemonSocketCandidates(sockets.folder, sockets.pinned, null)
  try {
    prepareAlphaBuildData({
      channel,
      isPackaged: true,
      buildId: readAlphaBuildId(true, app.getAppPath()),
      dataDir,
      keepEntries: [
        "SingletonLock",
        "SingletonSocket",
        "SingletonCookie",
        ...(sockets.folder === dataDir
          ? socketPaths.map((socketPath) => basename(socketPath))
          : []),
      ],
      beforeReset: () => {
        for (const socketPath of socketPaths) {
          assertAlphaResetDaemonIdleSync(resolveDaemonEntry(), socketPath)
        }
        // The previous build's server outlives its app; stop it before its database moves.
        // Test runs never touch the user's real launchd job.
        stopServerSync(
          resolveDataDir(),
          isTestMode ? null : `${channelIdentity(channel).autostartName}.server`,
        )
      },
    })
    return true
  } catch (error) {
    const failure = new AlphaBuildResetFailure(dataDir, error)
    console.error("[pi-lab] fatal during startup:", failure)
    dialog.showErrorBox(nativeText("PI Lab database could not be opened"), failure.message)
    return false
  }
}

// Step 2 — one instance per data dir in normal use; the smoke harness launches
// many parallel instances against throwaway data dirs, so test mode opts out.
// Both steps run before anything reads the data dir (such as the icon choice).
const ownsInstance =
  (isTestMode || app.requestSingleInstanceLock()) && prepareFreshStart() && prepareAlphaBuild()
if (!ownsInstance) {
  app.quit()
}

const appIconContext = {
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  appPath: app.isPackaged ? app.getAppPath() : resolve(__dirname, "../.."),
  channel: iconChannel,
}
const trayTemplatePath = app.isPackaged
  ? join(process.resourcesPath, "trayTemplate.png")
  : resolve(appIconContext.appPath, "assets/icons/trayTemplate.png")
const startupIcon = resolveStartupAppIcon(
  loadAppIconSelection(
    app.getPath("userData"),
    {
      warn: (message) => console.warn(message),
    },
    iconChannel,
  ),
  appIconContext,
  { exists: existsSync },
  { warn: (message) => console.warn(message) },
)
let appIconSelection = startupIcon.selection
let appIconPath = startupIcon.path

/** Apply Alpha's selected palette without changing Finder artwork. */
function currentDockIcon() {
  if (process.platform !== "darwin" || iconChannel !== "alpha") return appIconPath
  if (!alphaIconNeedsRecolor(appIconSelection)) return appIconPath
  const palettePath = app.isPackaged
    ? join(process.resourcesPath, "app-icon-palettes.json")
    : resolve(appIconContext.appPath, "assets/icons/matplotlib-colormaps-3.11.2.json")
  try {
    return createAlphaDockIcon(appIconPath, appIconSelection, palettePath, nativeImage)
  } catch (error) {
    console.warn(`[pi-lab] Selected Dock icon unavailable; using built-in icon: ${String(error)}`)
    return appIconPath
  }
}

/** Apply the selected channel color after the first editor is ready. */
function applySelectedDockIcon(): void {
  if (iconChannel !== "alpha") return
  const dock = app.dock
  applyMacDockIcon(
    currentDockIcon(),
    process.platform,
    dock ? { setIcon: (image) => dock.setIcon(image) } : null,
    { warn: (message) => console.warn(message) },
  )
}

const quickFiles = new QuickEditFiles()
let pendingFilePath: string | null = null
let appReady = false
let quickWindow = false
let fullBootComplete = false
let userWindow: BrowserWindow | null = null
let fullRendererReady = false
let pendingFullRoute: string | null = null
let tray: BackgroundTray | null = null
let unsubscribeTray: (() => void) | null = null
let quitting = false
let hiddenStartup = false
let readyUpdateVersion: string | null = null
let restartToUpdate: (() => void) | null = null

/** Include a staged update in the tray's first snapshot and later changes. */
function traySnapshot(): BackgroundTraySnapshot {
  return {
    ...(fullRuntime?.traySnapshot() ?? { projects: [] }),
    updateVersion: readyUpdateVersion,
  }
}

/** Dispose the app-lifetime menu-bar icon during quit. */
function closeTray(): void {
  unsubscribeTray?.()
  unsubscribeTray = null
  tray?.dispose()
  tray = null
}

/** Register a user window separately from the tray popover. */
function attachUserWindow(window: BrowserWindow): BrowserWindow {
  userWindow = window
  fullRendererReady = false
  pendingFullRoute = null
  window.webContents.on("did-start-loading", () => {
    fullRendererReady = false
  })
  tray?.hide()
  shutdownGuard.attachWindow(window)
  window.on("closed", () => {
    if (userWindow !== window) return
    userWindow = null
    // Closing the window ends its inbox polling, unlike hiding the app.
    setActionBadge(0)
    if (!quitting)
      void enterBackground().catch((error: unknown) => {
        console.error("[pi-lab] could not enter background:", error)
        app.quit()
      })
  })
  fullRuntime?.boot(window)
  return window
}

/** Stay resident only when the persisted setting permits it. */
async function enterBackground(): Promise<void> {
  if (!fullBootComplete) await fullBootScheduler.startNow()
  if (userWindow || quitting) return
  const runtime = fullRuntime
  if (!runtime) throw new Error("Full app did not start")
  if (!hiddenStartup && !runtime.keepRunningAfterClose()) {
    app.quit()
    return
  }
  await ensureTray()
  hiddenStartup = false
  if (isTestMode && process.env.PI_LAB_TEST_SHOW_TRAY === "1") tray?.showForTest()
}

/** Keep one menu-bar icon alive while any PI Lab window is open or hidden. */
async function ensureTray(): Promise<void> {
  if (tray || quitting) return
  const runtime = fullRuntime
  if (!runtime) throw new Error("Full app did not start")
  if (!appIconPath) throw new Error("PI Lab tray icon is missing")
  const { BackgroundTray } = await import("./background/tray")
  if (tray || quitting) return
  const created = new BackgroundTray(
    appIconPath,
    identity.name,
    trayTemplatePath,
    {
      openApp: () => openFull(null),
      newProject: () => openFull("/?newProject=1"),
      restartToUpdate: () => restartToUpdate?.(),
      quit: () => void requestUserQuit(),
      stopServer: () => void requestStopServer(),
    },
    // The tray reads this when it opens and every second while open: ask the server for
    // fresh data (it arrives through subscribeTray) and show the last data meanwhile.
    () => {
      void runtime.refreshTray().catch((error: unknown) => {
        console.warn(`[pi-lab] tray refresh failed: ${String(error)}`)
      })
      return traySnapshot()
    },
  )
  tray = created
  unsubscribeTray = runtime.subscribeTray((snapshot) =>
    created.publish({ ...snapshot, updateVersion: readyUpdateVersion }),
  )
}

function acceptFile(path: string): void {
  if (!existsSync(path) || !statSync(path).isFile()) return
  const target = quickFiles.register(path)
  if (!appReady) {
    pendingFilePath = target.path
    return
  }
  const window = userWindow
  if (!window) {
    quickWindow = true
    createQuickWindow(target.id)
    return
  }
  const runtime = fullRuntime
  if (!quickWindow && runtime) {
    void runtime
      .routeForFile(target)
      .then((route) => openAcceptedFile(window, target, route))
      .catch((error: unknown) => console.error("[pi-lab] could not route the file:", error))
    return
  }
  openAcceptedFile(window, target, null)
}

/** Show an accepted file in its project editor, or in the quick-file view. */
function openAcceptedFile(
  window: BrowserWindow,
  target: QuickEditTarget,
  route: string | null,
): void {
  if (route?.startsWith("/projects/")) {
    if (fullRendererReady) window.webContents.send(QUICK_EDIT_ROUTE_CHANNEL, route)
    else pendingFullRoute = route
    showUserWindow(window)
    return
  }
  if (window.webContents.isLoadingMainFrame()) {
    window.webContents.once("did-finish-load", () => {
      if (!window.isDestroyed()) window.webContents.send(QUICK_EDIT_OPEN_CHANNEL, target)
    })
  } else {
    window.webContents.send(QUICK_EDIT_OPEN_CHANNEL, target)
  }
  showUserWindow(window)
}

/** Show a window without taking desktop focus during quiet local GUI tests. */
function showUserWindow(window: BrowserWindow): void {
  if (isTestMode && process.env.PI_LAB_TEST_HIDE_WINDOWS === "1") {
    window.showInactive()
    return
  }
  window.show()
  window.focus()
}

if (ownsInstance) {
  app.on("open-file", (event, path) => {
    event.preventDefault()
    acceptFile(path)
  })
  app.on("second-instance", (_event, argv, cwd) => {
    const path = firstFileArgument(argv, cwd, __filename)
    if (path) acceptFile(path)
    else if (userWindow) {
      showUserWindow(userWindow)
    } else {
      void app
        .whenReady()
        .then(() => openFull(null))
        .catch((error: unknown) => {
          console.error("[pi-lab] could not open full app:", error)
        })
    }
  })
}

// In test mode there is no auto-update or telemetry to disable yet; the seam is
// reserved here so future wiring stays gated behind one flag.

/** How long a logout or shutdown waits for the server to report running work. */
const LOGOUT_WORK_TIMEOUT_MS = 3_000

const shutdownGuard = installShutdownGuard({
  app,
  ipcMain,
  createRequestId: randomUUID,
  // A quit PI Lab did not start (macOS logout, restart, shutdown) also ends the
  // user's launchd server and its agents, so ask first while work is running.
  prepareQuit: async (mode) => {
    const runtime = fullRuntime
    if (mode !== "confirm-end" || !runtime) return true
    // Bounded: a server that does not answer must never hold a logout or shutdown.
    const work = await Promise.race([
      runtime.quitWork(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), LOGOUT_WORK_TIMEOUT_MS)),
    ]).catch((error: unknown) => {
      console.error("[pi-lab] running work could not be checked:", error)
      return null
    })
    if (work === null) {
      console.warn("[pi-lab] running work could not be checked in time; quitting without asking")
      return true
    }
    if (!hasRunningWork(work)) return true
    const result = await dialog.showMessageBox({
      type: "warning",
      title: "Work is still running",
      ...logoutWorkDialog(work),
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    })
    return result.response === 0
  },
  // With "Keep running after window closes" off, closing the window is a Quit:
  // run the Cmd+Q flow; Cancel leaves the window open. Before full boot the
  // window closes and the later automatic quit asks only if work is running.
  interceptClose: () => {
    if (!fullRuntime || fullRuntime.keepRunningAfterClose()) return false
    void requestUserQuit()
    return true
  },
})
let fullRuntime: DesktopRuntime | null = null

// Logout, restart or shutdown (as Orca does): the server keeps agents that
// the system stops now as resume candidates for after the reboot.
void app.whenReady().then(() => {
  powerMonitor.on("shutdown", () => {
    void fullRuntime?.systemShutdown().catch((error: unknown) => {
      console.warn(`[pi-lab] could not tell the server about the shutdown: ${String(error)}`)
    })
  })
})

if (isTestMode) {
  // E2E seam: public updates are off in test mode, so tests run Restart to
  // Update's quit path directly; the stand-in installer only quits.
  ;(globalThis as { piLabTestRestartToUpdate?: () => void }).piLabTestRestartToUpdate = () =>
    shutdownGuard.requestUpdateInstall(() => app.quit())
}

const requestUserQuit = createUserQuitAction({
  pending: () => shutdownGuard.isQuitPending(),
  remembered: () => (fullRuntime ? fullRuntime.quitChoice() : "ask"),
  choose: async () => {
    // Before the server is connected no notebook can be open. The count is
    // bounded so Cmd+Q never waits on a server that does not answer.
    const runtime = fullRuntime
    const notebooks =
      runtime && fullBootComplete
        ? await quitDialogNotebooks(() => runtime.notebookCount(), 1_500, console.warn)
        : 0
    const result = await dialog.showMessageBox({
      type: "question",
      title: `Quit ${app.getName()}?`,
      message: `Quit ${app.getName()}?`,
      detail: quitDialogDetail(notebooks, runtime?.stopsServerOnQuit() === true),
      buttons: [...QUIT_DIALOG_BUTTONS],
      checkboxLabel: "Remember option",
      checkboxChecked: false,
      defaultId: QUIT_DIALOG_BUTTONS.indexOf("Quit"),
      cancelId: QUIT_DIALOG_CANCEL,
      noLink: true,
    })
    return { choice: quitChoiceFromButton(result.response), remember: result.checkboxChecked }
  },
  remember: (choice) => {
    if (!fullRuntime) throw new Error("Cannot remember the quit choice before PI Lab has started")
    void fullRuntime.rememberQuitChoice(choice).catch((error: unknown) => {
      console.error("[pi-lab] could not save the quit choice:", error)
    })
  },
  // "Local server" not Always: Quit also stops this Mac's server and agents.
  quit: () => {
    if (fullRuntime?.stopsServerOnQuit()) void requestQuitAndStopServer()
    else shutdownGuard.requestExplicitQuit()
  },
  background: () => {
    if (process.platform === "darwin") app.hide()
    else userWindow?.hide()
  },
  error: (error) =>
    showDesktopError(
      nativeText("Could not quit PI Lab"),
      `${nativeText("The app remains open.")} ${String(error)}`,
    ),
})

const requestStopServer = createStopServerAction({
  pending: () => shutdownGuard.isQuitPending(),
  work: async () => {
    await fullBootScheduler.startNow()
    if (!fullRuntime) throw new Error("PI Lab has not started")
    return fullRuntime.quitWork()
  },
  workTimeoutMs: 3_000,
  confirmStop: async (work) => {
    const result = await dialog.showMessageBox({
      type: "warning",
      title: "Work is still running",
      ...stopWorkDialog(work),
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    })
    return result.response === 0 ? "stop" : "cancel"
  },
  quitAndStop: () =>
    shutdownGuard.requestExplicitQuitAndStop(async () => {
      if (!fullRuntime) throw new Error("PI Lab has not started")
      await fullRuntime.stopServerAndAgents().catch((error: unknown) => {
        reportStopFailure(error)
        throw error
      })
    }),
  error: reportStopFailure,
})
/**
 * Quit with "Local server" set to Only while PI Lab is open (or Off): like
 * Stop Server and Agents, but a server that does not answer does not keep
 * the app open; it is likely stopped already.
 */
const requestQuitAndStopServer = createStopServerAction({
  pending: () => shutdownGuard.isQuitPending(),
  work: async () => {
    if (!fullRuntime) throw new Error("PI Lab has not started")
    return fullRuntime.quitWork()
  },
  workTimeoutMs: 3_000,
  confirmStop: async (work) => {
    const result = await dialog.showMessageBox({
      type: "warning",
      title: "Work is still running",
      ...stopWorkDialog(work),
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    })
    return result.response === 0 ? "stop" : "cancel"
  },
  quitAndStop: () =>
    shutdownGuard.requestExplicitQuitAndStop(async () => {
      if (!fullRuntime) throw new Error("PI Lab has not started")
      await fullRuntime.stopServerAndAgents().catch((error: unknown) => {
        reportStopFailure(error)
        throw error
      })
    }),
  error: (error) => {
    console.warn(`[pi-lab] the local server did not answer at Quit; quitting: ${String(error)}`)
    shutdownGuard.requestExplicitQuit()
  },
})

/** Stopping the server failed: the app stays open. */
function reportStopFailure(error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error)
  showDesktopError(
    nativeText("Could not stop the PI Lab server"),
    `${nativeText("The app remains open.")} ${reason}`,
  )
}

setStopServerAction(() => void requestStopServer())
setUserQuitAction(() => void requestUserQuit())

// Cmd+W closes the active tab of the focused panel in the user window. It never
// hides or closes the app. The tray popover (or another focused window) and a
// hidden user window get no request.
const closeTabAction = installCloseTabAction({
  ipcMain,
  targetWindow: () => {
    const focused = BrowserWindow.getFocusedWindow()
    if (focused !== null && focused !== userWindow) return null
    return userWindow && !userWindow.isDestroyed() && userWindow.isVisible() ? userWindow : null
  },
  warn: (message) => console.warn(message),
  createRequestId: randomUUID,
  timeoutMs: 1_500,
})
setCloseTabAction(() => closeTabAction.request())

/** Set the macOS Dock count, clearing it at zero. */
function setActionBadge(count: number): void {
  if (process.platform === "darwin" && !app.setBadgeCount(count)) {
    console.warn("[pi-lab] Could not update the Dock badge")
  }
}

// Only the main window owns the badge. A separate Tasks window may have older data.
ipcMain.on(APP_ICON_BADGE_CHANNEL, (event, count: unknown) => {
  if (event.sender !== userWindow?.webContents) return
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
    console.warn("[pi-lab] Ignored invalid Action needed count")
    return
  }
  setActionBadge(count)
})

/** Only the local main window may ask. The native confirmation cannot be skipped by IPC. */
ipcMain.handle(RESET_APP_CHANNEL, async (event): Promise<string | null> => {
  const window = userWindow
  if (
    !window ||
    event.sender !== window.webContents ||
    event.senderFrame !== window.webContents.mainFrame ||
    !fullRuntime
  )
    throw new Error("Open PI Lab to reset it.")
  const data = resolveDataDir()
  const profile = app.getPath("userData")
  const result = await dialog.showMessageBox(window, {
    type: "warning",
    title: nativeText("Reset PI Lab"),
    message: nativeText("Reset PI Lab"),
    detail: [
      nativeText(
        "PI Lab will restart with the setup wizard. It will move settings, the project list, saved chats, routines, machine connections and saved credentials to a local backup. Project files, remote machines and CLI sign-ins stay unchanged.",
      ),
      nativeText("Local backup"),
      ...resetBackups(data, profile),
    ].join("\n"),
    buttons: [nativeText("Reset and restart"), nativeText("Cancel")],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  })
  if (result.response !== 0) return null
  if (tasksWindow) return nativeText("Close the Tasks window before resetting PI Lab.")
  const busy = nativeText(
    "Close agents, terminals, notebooks and background jobs before resetting PI Lab.",
  )
  if (localServerAtStart(profile) === "off") {
    if (localServerPid(data) !== null)
      return nativeText("Stop the local PI Lab server before resetting.")
  } else {
    const work = await Promise.race([
      fullRuntime.quitWork(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), LOGOUT_WORK_TIMEOUT_MS)),
    ])
    if (!work) return nativeText("The PI Lab server did not answer. Try again before resetting.")
    if (hasRunningWork(work)) return busy
  }
  try {
    requireIdleDaemons()
  } catch (cause) {
    console.warn("[pi-lab] reset refused", cause)
    return busy
  }
  if (readyUpdateVersion || shutdownGuard.isQuitPending())
    return nativeText("Finish restarting PI Lab before resetting it.")
  const flag = approveReset(data, profile)
  shutdownGuard.requestExplicitQuitAndStop(async () => {
    app.relaunch({ args: app.isPackaged ? [flag] : [__filename, flag] })
  })
  return null
})

ipcMain.handle(APP_ICON_GET_CHANNEL, () => appIconSelection)
ipcMain.handle(APP_ICON_IDENTITY_CHANNEL, () => iconChannel)
ipcMain.handle(APP_ICON_PREVIEW_CHANNEL, async (_event, value: unknown) => {
  if (iconChannel !== "alpha") throw new Error("App icon choices are available in Alpha only")
  if (!isAppIconSelection(value)) throw new Error("Invalid app icon selection")
  const selection = value
  const selectedPath = resolveSelectedAppIconPath(selection, appIconContext, { exists: existsSync })
  if (!alphaIconNeedsRecolor(selection)) {
    const png = await readFile(selectedPath)
    return `data:image/png;base64,${png.toString("base64")}`
  }
  if (iconChannel === "alpha") {
    const palettePath = app.isPackaged
      ? join(process.resourcesPath, "app-icon-palettes.json")
      : resolve(appIconContext.appPath, "assets/icons/matplotlib-colormaps-3.11.2.json")
    const png = createAlphaDockIcon(selectedPath, selection, palettePath, nativeImage).toPNG()
    return `data:image/png;base64,${png.toString("base64")}`
  }
  const png = await readFile(selectedPath)
  return `data:image/png;base64,${png.toString("base64")}`
})
ipcMain.handle(APP_ICON_SET_CHANNEL, (_event, value: unknown) => {
  if (iconChannel !== "alpha") throw new Error("App icon choices are available in Alpha only")
  if (!isAppIconSelection(value)) throw new Error("Invalid app icon selection")
  const selection = value
  const selectedPath = resolveSelectedAppIconPath(selection, appIconContext, { exists: existsSync })
  saveAppIconSelection(app.getPath("userData"), selection)
  appIconSelection = selection
  appIconPath = selectedPath
  const dock = app.dock
  applyMacDockIcon(
    currentDockIcon(),
    process.platform,
    dock ? { setIcon: dock.setIcon.bind(dock) } : null,
    { warn: (message) => console.warn(message) },
  )
  applyOptionalIcon(
    "window",
    selectedPath,
    userWindow && !userWindow.isDestroyed()
      ? { setIcon: (path) => userWindow?.setIcon(path) }
      : null,
    { warn: (message) => console.warn(message) },
  )
  applyOptionalIcon(
    "tray",
    selectedPath,
    tray ? { setIcon: (path) => tray?.setIcon(path) } : null,
    { warn: (message) => console.warn(message) },
  )
  return selection
})

function ensureMainWindow(): BrowserWindow {
  const existing = userWindow
  if (existing) return existing
  return attachUserWindow(createMainWindow(appIconPath, "full", undefined, "main", null))
}

function createQuickWindow(id: string): BrowserWindow {
  const window = createMainWindow(
    appIconPath,
    "quick",
    `/quick-edit?target=${encodeURIComponent(id)}`,
    "main",
    null,
  )
  return attachUserWindow(window)
}

let tasksWindow: BrowserWindow | null = null

/**
 * The Tasks tab's "Open in new window". There is one Tasks window: when it is
 * open it is shown as it is. A new one opens at the place and size it had when
 * last closed, when that place is on a connected screen (a Sidecar iPad, say),
 * else at the default size in the middle of the main screen.
 */
function openTasksWindow(input: { projectId: string | null; machineId: string | null }): void {
  const existing = tasksWindow
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore()
    if (isTestMode) existing.showInactive()
    else {
      existing.show()
      existing.focus()
    }
    return
  }
  const runtime = fullRuntime
  if (!runtime) throw new Error("PI Lab has not started")
  const profileDir = app.getPath("userData")
  const saved = readTasksWindowBounds(profileDir)
  const bounds = saved
    ? visibleTasksWindowBounds(
        saved,
        screen.getAllDisplays().map((display) => display.workArea),
      )
    : null
  const search = new URLSearchParams()
  if (input.projectId) search.set("projectId", input.projectId)
  if (input.machineId) search.set("machineId", input.machineId)
  const query = search.toString()
  const window = createMainWindow(
    appIconPath,
    "full",
    `/science/tasks${query ? `?${query}` : ""}`,
    "tasks",
    bounds,
  )
  tasksWindow = window
  window.on("close", () => saveTasksWindowBounds(profileDir, window.getNormalBounds()))
  window.on("closed", () => {
    if (tasksWindow === window) tasksWindow = null
  })
  runtime.attachWindow(window)
}

/** Show one artifact in a separate window, optionally with its thread. */
function openArtifactWindow(input: ArtifactWindow): void {
  const runtime = fullRuntime
  if (!runtime) throw new Error("PI Lab has not started")
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(input)) {
    if (value !== null) search.set(key, String(value))
  }
  const window = createMainWindow(appIconPath, "full", search.toString(), "artifact", null)
  runtime.attachWindow(window)
}

let publicUpdatesStarted: Promise<void> | null = null

/** Import full-app code only after the quick editor reports a focused caret. */
function startFullBoot(): Promise<void> {
  return import("./desktopRuntime")
    .then(async ({ DesktopRuntime, reportServerStartFailure }) => {
      const runtime = new DesktopRuntime({
        channel,
        getAppIconPath: () => appIconPath,
        ensureMainWindow,
        openTasksWindow,
        openArtifactWindow,
        initialWindow: () => {
          const existing = userWindow
          if (existing) return existing
          return quickWindow || hiddenStartup ? null : ensureMainWindow()
        },
      })
      fullRuntime = runtime
      await runtime.start().catch((error: unknown) => {
        reportServerStartFailure(error)
        throw error
      })
      fullBootComplete = true
      if (publicRelease && !isTestMode && process.platform === "darwin") {
        publicUpdatesStarted = import("./updates/start")
          .then(async ({ startPublicUpdates }) =>
            startPublicUpdates(await runtime.server(), shutdownGuard, (status, restart) => {
              readyUpdateVersion = status.kind === "ready" ? status.version : null
              restartToUpdate = status.kind === "ready" ? restart : null
              tray?.publish(traySnapshot())
            }),
          )
          .catch((error: unknown) => {
            console.error("[pi-lab] public update checks failed:", error)
          })
      }
      if (quickWindow && userWindow && !userWindow.isDestroyed()) {
        userWindow.webContents.send(QUICK_EDIT_EDITOR_VIM_CHANNEL, runtime.editorVim())
      }
      if (!userWindow) await enterBackground()
      else {
        await ensureTray()
        if (isTestMode && process.env.PI_LAB_TEST_SHOW_TRAY === "1") tray?.showForTest()
      }
    })
    .catch((error: unknown) => {
      console.error("[pi-lab] fatal during boot:", error)
      throw error
    })
}

const fullBootScheduler = new FullBootScheduler(startFullBoot, 200)

ipcMain.handle(UPDATE_SNAPSHOT_CHANNEL, updateSnapshot)
ipcMain.on(LOCAL_SERVER_OFF_CHANNEL, (event) => {
  event.returnValue = localServerAtStart(app.getPath("userData")) === "off"
})
/** Check after boot, allowing a ready update controller to handle the request. */
async function requestUpdateCheck(): Promise<void> {
  await fullBootScheduler.startNow()
  if (!updateSnapshot().available) await publicUpdatesStarted
  await checkForUpdates()
}
ipcMain.handle(UPDATE_CHECK_CHANNEL, requestUpdateCheck)
setCheckForUpdatesAction(() => {
  void requestUpdateCheck().catch((error: unknown) =>
    publishUpdateMessage(`Could not check for updates: ${String(error)}`, false, true),
  )
})

/** Open the full app in the existing user window or a new one. */
async function openFull(route: string | null): Promise<void> {
  await fullBootScheduler.startNow()
  if (!fullRuntime) throw new Error("Full app did not start")
  const current = quickFiles.current()
  const destination =
    route ?? (quickWindow && current ? await fullRuntime.routeForFile(current) : null)
  const window = ensureMainWindow()
  tray?.hide()
  if (quickWindow || destination) await loadWindowPage(window, "full", destination ?? undefined)
  quickWindow = false
  showUserWindow(window)
}

ipcMain.handle(BACKGROUND_TRAY_SNAPSHOT_CHANNEL, async () => {
  await fullRuntime?.refreshTray()
  return traySnapshot()
})
ipcMain.handle(BACKGROUND_TRAY_OPEN_DASHBOARD_CHANNEL, () => openFull("/"))
ipcMain.handle(BACKGROUND_TRAY_OPEN_PROJECT_CHANNEL, async (_event, id: unknown) => {
  if (typeof id !== "string" || !(await fullRuntime?.hasProject(id)))
    throw new Error("Unknown project")
  await openFull(`/projects/${encodeURIComponent(id)}`)
})
async function openFileFromTray(): Promise<void> {
  const testFile = isTestMode ? process.env.PI_LAB_TEST_PICK_FILE : undefined
  if (testFile) {
    acceptFile(testFile)
    return
  }
  const result = await dialog.showOpenDialog({ properties: ["openFile"] })
  if (!result.canceled && result.filePaths[0]) acceptFile(result.filePaths[0])
}
ipcMain.handle(BACKGROUND_TRAY_OPEN_FILE_CHANNEL, openFileFromTray)
ipcMain.on(BACKGROUND_TRAY_RESTART_TO_UPDATE_CHANNEL, () => restartToUpdate?.())

ipcMain.handle(QUICK_EDIT_CURRENT_CHANNEL, () => quickFiles.current())
ipcMain.handle(QUICK_EDIT_PYTHON_OPTIONS_CHANNEL, async (_event, id: unknown) => {
  if (typeof id !== "string") throw new Error("Invalid quick-edit file ID")
  const path = quickFiles.canonicalPath(id)
  await fullBootScheduler.startNow()
  if (!fullRuntime) throw new Error("Full app did not start")
  return fullRuntime.quickPythonOptions(path)
})
ipcMain.handle(QUICK_EDIT_PYTHON_SELECT_CHANNEL, async (_event, id: unknown, path: unknown) => {
  if (typeof id !== "string" || (path !== null && typeof path !== "string")) {
    throw new Error("Invalid quick-edit Python environment selection")
  }
  const filePath = quickFiles.canonicalPath(id)
  await fullBootScheduler.startNow()
  if (!fullRuntime) throw new Error("Full app did not start")
  return fullRuntime.quickPythonSelect(filePath, path)
})
ipcMain.handle(
  QUICK_EDIT_PYTHON_RUN_CHANNEL,
  async (_event, id: unknown, cols: unknown, rows: unknown) => {
    if (typeof id !== "string" || typeof cols !== "number" || typeof rows !== "number") {
      throw new Error("Invalid quick-edit Python run request")
    }
    const path = quickFiles.canonicalPath(id)
    await fullBootScheduler.startNow()
    if (!fullRuntime) throw new Error("Full app did not start")
    return fullRuntime.quickPythonRun(path, cols, rows)
  },
)
ipcMain.handle(QUICK_EDIT_PYTHON_KILL_CHANNEL, async (_event, sessionId: unknown) => {
  if (typeof sessionId !== "string") throw new Error("Invalid quick-edit Python session ID")
  if (!fullRuntime) throw new Error("Full app did not start")
  await fullRuntime.quickPythonKill(sessionId)
})
ipcMain.handle(QUICK_EDIT_CLOSE_CHANNEL, (_event, id: unknown) => {
  if (typeof id !== "string") throw new Error("Invalid quick-edit file ID")
  quickFiles.close(id)
})
ipcMain.handle(QUICK_EDIT_ROUTES_READY_CHANNEL, () => {
  fullRendererReady = true
  const route = pendingFullRoute
  pendingFullRoute = null
  return route
})
ipcMain.handle(QUICK_EDIT_RESOLVE_ROUTE_CHANNEL, async (_event, id: unknown) => {
  if (typeof id !== "string") throw new Error("Invalid quick-edit file ID")
  if (!fullRuntime) throw new Error("Full app has not started")
  return fullRuntime.routeForFile(quickFiles.require(id))
})
ipcMain.handle(QUICK_EDIT_READ_CHANNEL, (_event, id: unknown) => {
  if (typeof id !== "string") throw new Error("Invalid quick-edit file ID")
  return quickFiles.read(id)
})
ipcMain.handle(QUICK_EDIT_STAT_CHANNEL, (_event, id: unknown) => {
  if (typeof id !== "string") throw new Error("Invalid quick-edit file ID")
  return quickFiles.stat(id)
})
ipcMain.handle(
  QUICK_EDIT_SAVE_CHANNEL,
  (_event, id: unknown, content: unknown, baseline: unknown, overwrite: unknown) => {
    if (typeof id !== "string" || typeof content !== "string" || typeof overwrite !== "boolean") {
      throw new Error("Invalid quick-edit save request")
    }
    if (
      !baseline ||
      typeof baseline !== "object" ||
      !("exists" in baseline) ||
      typeof baseline.exists !== "boolean" ||
      !("mtimeMs" in baseline) ||
      typeof baseline.mtimeMs !== "number" ||
      !("size" in baseline) ||
      typeof baseline.size !== "number"
    ) {
      throw new Error("Invalid quick-edit baseline")
    }
    return quickFiles.save(
      id,
      content,
      baseline as { exists: boolean; mtimeMs: number; size: number },
      overwrite,
    )
  },
)
ipcMain.handle(QUICK_EDIT_SAVE_UNTITLED_CHANNEL, async (_event, content: unknown) => {
  if (typeof content !== "string") throw new Error("Invalid untitled editor content")
  await fullBootScheduler.startNow()
  if (!fullRuntime) throw new Error("Full app did not start")
  const testPath = isTestMode ? process.env.PI_LAB_TEST_SAVE_FILE_PATH?.trim() : undefined
  const options = { title: "Save Editor File" }
  const result = testPath
    ? { canceled: false, filePath: testPath }
    : userWindow && !userWindow.isDestroyed()
      ? await dialog.showSaveDialog(userWindow, options)
      : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return null
  const path = await quickFiles.saveUntitled(result.filePath, content)
  const target = quickFiles.register(path)
  return { path, route: await fullRuntime.routeForFile(target) }
})
ipcMain.on(QUICK_EDIT_READY_CHANNEL, () => {
  if (quickWindow) {
    fullBootScheduler.schedule()
    setImmediate(applySelectedDockIcon)
  }
})
ipcMain.handle(QUICK_EDIT_SHOW_FULL_CHANNEL, async (_event, id: unknown) => {
  if (typeof id !== "string") throw new Error("Invalid quick-edit file ID")
  const target = quickFiles.require(id)
  await fullBootScheduler.startNow()
  const window = ensureMainWindow()
  if (!fullRuntime) throw new Error("Full app did not start")
  await loadWindowPage(window, "full", await fullRuntime.routeForFile(target))
  quickWindow = false
})
ipcMain.handle(QUICK_EDIT_SHOW_SETTINGS_CHANNEL, async (_event, id: unknown) => {
  if (id !== null && typeof id !== "string") throw new Error("Invalid quick-edit file ID")
  const target = id === null ? null : quickFiles.require(id)
  await fullBootScheduler.startNow()
  if (!fullRuntime) throw new Error("Full app did not start")
  const window = ensureMainWindow()
  const returnTarget = target ? `&returnTarget=${encodeURIComponent(target.id)}` : ""
  await loadWindowPage(window, "full", `/settings?section=quick-editor${returnTarget}`)
  quickWindow = false
})

app
  .whenReady()
  .then(async () => {
    if (!ownsInstance) return
    if (didReset && !isTestMode && app.isPackaged) {
      const login = liveStartAtLoginService()
      if ((await login.get()).enabled) await login.set(false)
    }
    appReady = true
    if (isTestMode && process.platform === "darwin") app.setActivationPolicy("accessory")
    const dock = app.dock
    applyMacDockIcon(
      appIconPath,
      process.platform,
      dock ? { setIcon: (path) => dock.setIcon(path) } : null,
      { warn: (message) => console.warn(message) },
    )
    loadNativeLanguage(app.getPath("userData"))
    app.setAboutPanelOptions({
      applicationName: app.getName(),
      applicationVersion: app.getVersion(),
      version: "",
      copyright: "MIT Licence",
      website: "https://pilab.science",
    })
    installAppMenu()
    hiddenStartup =
      process.argv.includes("--pi-lab-background") ||
      (process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin)
    app.on("activate", () => {
      if (userWindow) return
      void openFull(null).catch((error: unknown) =>
        console.error("[pi-lab] activate failed:", error),
      )
    })

    if (!pendingFilePath) {
      const arg = firstFileArgument(process.argv, process.cwd(), __filename)
      if (arg) quickFiles.register(arg)
    }
    const current = quickFiles.current()
    if (current) {
      hiddenStartup = false
      quickWindow = true
      createQuickWindow(current.id)
      return
    }
    await fullBootScheduler.startNow()
    applySelectedDockIcon()
  })
  .catch((error) => {
    console.error("[pi-lab] fatal during startup:", error)
    // Startup failed before the app could become usable. The normal quit guard
    // cannot recover that failed boot promise or ask an absent renderer to approve.
    void disposeRuntime().finally(() => app.exit(1))
  })

app.on("window-all-closed", () => {
  // The approved user-window close starts background mode in its `closed` event.
})

app.on("before-quit", (event) => {
  if (!event.defaultPrevented) quitting = true
})

/**
 * Release initialized services on normal quit and on fatal startup failure.
 * The server keeps running; the returned promise settles once this app has
 * disconnected (and, in test runs, stopped the server it started).
 */
function disposeRuntime(): Promise<void> {
  quitting = true
  closeTray()
  fullBootScheduler.cancel()
  shutdownGuard.dispose()
  closeTabAction.dispose()
  const runtime = fullRuntime
  fullRuntime = null
  if (!runtime) return Promise.resolve()
  return runtime.dispose().catch((error: unknown) => {
    console.error("[pi-lab] disconnect failed:", error)
  })
}

let disposed = false
app.on("will-quit", (event) => {
  if (disposed) return
  disposed = true
  event.preventDefault()
  // Bounded, so a server that does not answer never keeps the app from quitting.
  // The quit is already approved, so exit directly instead of asking again.
  void Promise.race([disposeRuntime(), new Promise((resolve) => setTimeout(resolve, 10_000))]).then(
    () => app.exit(0),
  )
})
