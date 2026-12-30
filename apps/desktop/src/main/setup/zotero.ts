import { access, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"

/**
 * `running`: Zotero is open. `ready`: it is closed, and its library is on this computer.
 * `installed`: the app is here without a library.
 */
export type LocalZoteroState = "running" | "ready" | "installed" | "not-found"
export type SetupFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>
export type SetupPathExists = (path: string) => Promise<boolean>

/** Where Zotero keeps its library, and the base folder of linked files when one is set. */
export interface ZoteroFolder {
  dataDir: string
  linkedFilesDir: string | null
}

/**
 * Local desktop API (Zotero): same v3 read API served from the on-disk DB, no key.
 * In test mode `PI_LAB_TEST_ZOTERO_LOCAL_API` points it at a stand-in Zotero, so
 * end-to-end tests never read the real library.
 */
export function zoteroLocalApi(): string {
  const standIn =
    process.env.PI_LAB_TEST_MODE === "1" ? process.env.PI_LAB_TEST_ZOTERO_LOCAL_API?.trim() : ""
  return standIn || "http://localhost:23119/api"
}

function ifMissing(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return null
  throw error
}

/** Zotero's settings folder: the one marked as default in profiles.ini, else the last one. */
async function profileFolder(home: string, platform: NodeJS.Platform): Promise<string | null> {
  const root =
    platform === "darwin"
      ? join(home, "Library", "Application Support", "Zotero")
      : platform === "win32"
        ? join(home, "AppData", "Roaming", "Zotero", "Zotero")
        : join(home, ".zotero", "zotero")
  const ini = await readFile(join(root, "profiles.ini"), "utf8").catch(ifMissing)
  const profiles = (ini ?? "").split(/^\[/m).filter((section) => /^Path=/m.test(section))
  const profile = profiles.find((section) => /^Default=1\s*$/m.test(section)) ?? profiles.at(-1)
  const path = profile && /^Path=(.+)$/m.exec(profile)?.[1]?.trim()
  if (!path) return null
  return isAbsolute(path) ? path : join(root, path)
}

/** Read Zotero's own settings: the data folder can be moved, `<home>/Zotero` is the default. */
export async function findZoteroFolder(
  home: string,
  platform: NodeJS.Platform,
): Promise<ZoteroFolder> {
  const profile = await profileFolder(home, platform)
  const text = profile && (await readFile(join(profile, "prefs.js"), "utf8").catch(ifMissing))
  const setting = (name: string): unknown => {
    const line = new RegExp(`^user_pref\\("extensions\\.zotero\\.${name}", (.*)\\);\\s*$`, "m")
    const value = line.exec(text ?? "")?.[1]
    return value === undefined ? undefined : JSON.parse(value)
  }
  const moved = setting("useDataDir") === true ? setting("dataDir") : undefined
  const linked = setting("baseAttachmentPath")
  return {
    dataDir: typeof moved === "string" && moved ? moved : join(home, "Zotero"),
    linkedFilesDir: typeof linked === "string" && linked ? linked : null,
  }
}

/**
 * The Zotero folder of this computer. `PI_LAB_TEST_ZOTERO_HOME` stands in for the home folder
 * it is looked up from. Test mode without it finds nothing, so tests never read a real library.
 */
export async function zoteroFolder(): Promise<ZoteroFolder | null> {
  const standIn = process.env.PI_LAB_TEST_ZOTERO_HOME?.trim()
  if (!standIn && process.env.PI_LAB_TEST_MODE === "1") return null
  return findZoteroFolder(standIn || homedir(), process.platform)
}

/** Zotero's database file in its data folder. */
export function zoteroDatabaseFile(folder: ZoteroFolder): string {
  return join(folder.dataDir, "zotero.sqlite")
}

/**
 * Zotero answers this address whenever it is open, also with its local API turned off. When it
 * is closed, look for its library and then for the app. This never reads the library.
 */
export async function detectLocalZotero(
  httpFetch: SetupFetch,
  platform: NodeJS.Platform,
  home: string,
  folder: ZoteroFolder | null,
  pathExists: SetupPathExists,
): Promise<LocalZoteroState> {
  const running = await httpFetch(new URL("/connector/ping", zoteroLocalApi()).href, {
    signal: AbortSignal.timeout(1_500),
  }).then(
    (response) => response.ok,
    () => false,
  )
  if (running) return "running"
  if (folder && (await pathExists(zoteroDatabaseFile(folder)))) return "ready"

  const candidates =
    platform === "darwin"
      ? ["/Applications/Zotero.app", join(home, "Applications", "Zotero.app")]
      : platform === "win32"
        ? [
            join(process.env.ProgramFiles ?? "C:\\Program Files", "Zotero", "zotero.exe"),
            join(
              process.env.LOCALAPPDATA ?? join(home, "AppData", "Local"),
              "Programs",
              "Zotero",
              "zotero.exe",
            ),
          ]
        : ["/usr/bin/zotero", "/usr/local/bin/zotero", join(home, ".local", "bin", "zotero")]
  const found = await Promise.all(candidates.map(pathExists))
  return found.some(Boolean) ? "installed" : "not-found"
}

export const liveSetupPathExists: SetupPathExists = (path) =>
  access(path).then(
    () => true,
    () => false,
  )
