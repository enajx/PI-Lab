import { homedir } from "node:os"
import { app, BrowserWindow, dialog, type OpenDialogOptions } from "electron"
import { z } from "zod"
import { createMenuBarIconService, type MenuBarIconService } from "../../background/trayVisibility"
import {
  cacheSystemFontDetector,
  liveSystemFontDetector,
  type SystemFontDetector,
} from "../../fonts/systemFonts"
import { readBuildCommit } from "../../identity/buildCommit"
import { type PiLabChannel, resolveAppChannel } from "../../identity/channel"
import {
  pickDirectoryOverride,
  pickFileOverride,
  saveFileOverride,
  testFontFamilies,
} from "../../runtime/env"
import { publicReleaseFromPackage } from "../../updates/release"
import { fitWindowToContent, restoreWindowSize } from "../../window/contentFit"
import { liveStartAtLoginService, type StartAtLoginService } from "../../window/startAtLogin"
import { applyTrafficLightInset } from "../../window/trafficLights"
import { publicProcedure, router } from "../trpc"
import { type EditorThemeImportResult, readEditorThemeFiles } from "./themeImport"

/** What `system.appInfo` returns; it does not change while the app runs. */
export interface AppInfo {
  version: string
  channel: PiLabChannel
  commit: string | null
  macosVersion: string
}

/**
 * System router — small bridges to native OS surfaces that only the main process
 * can reach. Kept thin: each procedure validates nothing it
 * doesn't own and returns a plain, serializable result the renderer can act on.
 *
 * `pickDirectory` is the OS folder picker that backs the sidebar's "Add project"
 * action: the renderer asks for a directory, the user chooses one in the native
 * dialog, and the path flows back to `projects.open`. Native dialogs are not
 * automated; test mode can return `PI_LAB_TEST_PICK_DIRECTORY` instead so the
 * renderer's real chooser flow remains covered deterministically.
 */
export function createSystemRouter(
  detectSystemFonts: SystemFontDetector,
  startAtLogin: StartAtLoginService,
  menuBarIcon: MenuBarIconService,
) {
  const detectSystemFontsOnce = cacheSystemFontDetector(detectSystemFonts)
  let appInfo: AppInfo | null = null
  return router({
    /** The user's home folder, so the renderer can show paths as `~/…` (display only). */
    homeDir: publicProcedure.query(() => homedir()),
    /**
     * App version, channel, build commit and macOS version, for the environment field
     * of GitHub issue forms. The channel is the one the user sees (public Beta or
     * Stable, else the packaged or source channel), the same value as the app icon
     * channel. `commit` is the short git commit of an Alpha build ("dev" when a source
     * run is not in a git checkout) and null for Beta and Stable releases.
     */
    appInfo: publicProcedure.query((): AppInfo => {
      appInfo ??= {
        version: app.getVersion(),
        channel:
          publicReleaseFromPackage(app.isPackaged, app.getAppPath())?.channel ??
          resolveAppChannel(app.isPackaged, app.getAppPath()),
        commit: readBuildCommit(app.isPackaged, app.getAppPath()),
        macosVersion: process.getSystemVersion(),
      }
      return appInfo
    }),
    /** System-installed font families for the global editor typography picker. */
    fonts: publicProcedure.query(() => detectSystemFontsOnce()),
    /** The OS login item is separate from the window-close setting in SQLite. */
    startAtLogin: publicProcedure.query(() => startAtLogin.get()),
    setStartAtLogin: publicProcedure
      .input(z.object({ enabled: z.boolean() }))
      .mutation(({ input }) => startAtLogin.set(input.enabled)),
    menuBarIcon: publicProcedure.query(() => menuBarIcon.get()),
    setMenuBarIcon: publicProcedure
      .input(z.object({ visible: z.boolean() }))
      .mutation(({ input }) => menuBarIcon.set(input.visible)),
    /**
     * Open the native single-directory picker, parented to the focused window so it
     * presents as a sheet on macOS. It opens in `defaultPath` when given (e.g. the
     * project's folder), else where the system last left it. Returns the chosen
     * absolute path, or `null` when the user cancels (so the caller can no-op cleanly).
     */
    pickDirectory: publicProcedure
      .input(z.object({ defaultPath: z.string().min(1) }).optional())
      .mutation(async ({ input }): Promise<string | null> => {
        if (pickDirectoryOverride) return pickDirectoryOverride
        const parent =
          BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined
        const options: OpenDialogOptions = {
          properties: ["openDirectory", "createDirectory"],
          defaultPath: input?.defaultPath,
        }
        const result = parent
          ? await dialog.showOpenDialog(parent, options)
          : await dialog.showOpenDialog(options)
        if (result.canceled || result.filePaths.length === 0) return null
        return result.filePaths[0] ?? null
      }),

    /**
     * Open the native save dialog in `defaultPath` (a folder plus a suggested file
     * name), parented like `pickDirectory`. Returns the chosen path, or `null` when
     * the user cancels. Test mode can return `PI_LAB_TEST_SAVE_FILE` instead.
     */
    pickSaveFile: publicProcedure
      .input(z.object({ defaultPath: z.string().min(1) }))
      .mutation(async ({ input }): Promise<string | null> => {
        if (saveFileOverride) return saveFileOverride
        const parent =
          BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined
        const options = { defaultPath: input.defaultPath, properties: ["createDirectory" as const] }
        const result = parent
          ? await dialog.showSaveDialog(parent, options)
          : await dialog.showSaveDialog(options)
        if (result.canceled || !result.filePath) return null
        return result.filePath
      }),

    /**
     * Open the native single-file picker (parented like `pickDirectory`), returning the
     * chosen absolute path or `null` on cancel. Backs "Attach file…" in the Library tab,
     * which hands the path to `science.library.attachFile`, and "Add link or file" in
     * the TODO view. Test mode can return `PI_LAB_TEST_PICK_FILE` instead.
     */
    pickFile: publicProcedure.mutation(async (): Promise<string | null> => {
      if (pickFileOverride) return pickFileOverride
      const parent =
        BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined
      const result = parent
        ? await dialog.showOpenDialog(parent, { properties: ["openFile"] })
        : await dialog.showOpenDialog({ properties: ["openFile"] })
      if (result.canceled || result.filePaths.length === 0) return null
      return result.filePaths[0] ?? null
    }),

    /**
     * Pick one or more VS Code JSON color themes and parse them inside main.
     * Absolute paths remain main-only; the renderer receives copied sanitized data.
     */
    importEditorThemes: publicProcedure.mutation(async (): Promise<EditorThemeImportResult> => {
      const parent =
        BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined
      const options: OpenDialogOptions = {
        properties: ["openFile", "multiSelections"],
        filters: [{ name: "VS Code color themes", extensions: ["json"] }],
      }
      const result = parent
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options)
      if (result.canceled || result.filePaths.length === 0) return { themes: [], errors: [] }
      return readEditorThemeFiles(result.filePaths)
    }),

    /**
     * Reposition the macOS traffic lights (darwin-only; a no-op elsewhere). The
     * renderer's shell calls this whenever the lights' home changes: `inTitleBar`
     * moves them into the title-bar strip above the main panel — just right of the
     * collapsed 56px rail — while `false` resets them to the default sidebar-header
     * inset. The position math + darwin guard live in `window/trafficLights.ts` so
     * they stay unit-testable; here we only resolve the focused window. Returns
     * `{ applied }` so the caller can see whether the OS surface accepted it.
     */
    setTrafficLightInset: publicProcedure
      .input(z.object({ inTitleBar: z.boolean() }))
      .mutation(({ input }): { applied: boolean } => {
        const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null
        return { applied: applyTrafficLightInset(win, input.inTitleBar) }
      }),

    /** Resize the focused window so its content area is the given size (first-run wizard). */
    fitWindowToContent: publicProcedure
      .input(z.object({ width: z.number().positive(), height: z.number().positive() }))
      .mutation(({ input }): void => {
        const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
        if (win) fitWindowToContent(win, input.width, input.height)
      }),

    /** Put the window back to the size and position it had before `fitWindowToContent`. */
    restoreWindowSize: publicProcedure.mutation((): void => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      if (win) restoreWindowSize(win)
    }),
  })
}

function selectedSystemFontDetector(): SystemFontDetector {
  const override = testFontFamilies
  return override ? async () => ({ families: override, error: null }) : liveSystemFontDetector
}

export const systemRouter = createSystemRouter(
  selectedSystemFontDetector(),
  {
    get: () => liveStartAtLoginService().get(),
    set: (enabled) => liveStartAtLoginService().set(enabled),
  },
  createMenuBarIconService(process.platform),
)
