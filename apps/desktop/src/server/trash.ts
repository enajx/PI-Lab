import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { lstat, mkdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises"
import { homedir, userInfo } from "node:os"
import { basename, dirname, join, relative } from "node:path"

const TRASH = "/usr/bin/trash"

/** Move a file or folder to the Trash of the server's machine: the macOS Trash, or a Linux Trash folder. */
export function trashPath(path: string): Promise<void> {
  if (process.platform === "darwin") return moveToMacTrash(path)
  if (process.platform === "linux") {
    const data = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share")
    return moveToLinuxTrash(path, join(data, "Trash"))
  }
  return Promise.reject(
    new Error(`Moving to the Trash is not supported on this system (${process.platform}).`),
  )
}

/** `/usr/bin/trash` where macOS has it, otherwise the Finder through AppleScript (older macOS versions). */
function moveToMacTrash(path: string): Promise<void> {
  const [command, args] = existsSync(TRASH)
    ? [TRASH, [path]]
    : [
        "/usr/bin/osascript",
        [
          "-e",
          "on run argv",
          "-e",
          'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)',
          "-e",
          "end run",
          path,
        ],
      ]
  return new Promise((resolve, reject) => {
    execFile(command, args, (error, _stdout, stderr) => {
      if (error) {
        reject(new Error(`Could not move ${path} to the Trash: ${stderr.trim() || error.message}`))
        return
      }
      resolve()
    })
  })
}

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code

/**
 * Move `path` to a Trash folder on its own disk (freedesktop.org Trash
 * specification): `homeTrash` on the home folder's disk, else
 * `.Trash-<user id>` at the top of the disk. Always one rename, never a copy
 * and a delete, so a program that writes in the folder loses nothing. Rejects
 * when that disk has no Trash folder this user can use.
 */
async function moveToLinuxTrash(path: string, homeTrash: string): Promise<void> {
  await mkdir(homeTrash, { recursive: true, mode: 0o700 })
  // The real folder: a project can be a link to a folder on another disk.
  const parent = await realpath(dirname(path))
  const { dev } = await stat(parent)
  if (dev === (await stat(homeTrash)).dev) {
    return moveToTrashFolder(path, homeTrash, path, new Date())
  }
  let top = parent
  while (top !== "/" && (await stat(dirname(top))).dev === dev) top = dirname(top)
  const trash = await diskTrash(top, userInfo().uid).catch((error: Error) => {
    throw new Error(`Could not move ${path} to the Trash, so it was not deleted: ${error.message}`)
  })
  return moveToTrashFolder(path, trash, relative(top, join(parent, basename(path))), new Date())
}

/** The user's own Trash folder at the top of a disk, created when missing. */
export async function diskTrash(top: string, uid: number): Promise<string> {
  const trash = join(top, `.Trash-${uid}`)
  await mkdir(trash, { mode: 0o700 }).catch((error: Error) => {
    if (!hasCode(error, "EEXIST")) {
      throw new Error(`its disk has no Trash folder, and one cannot be made (${error.message})`)
    }
  })
  // The top of a disk can be writable by everyone: use only a real folder of this user.
  const found = await lstat(trash)
  if (!found.isDirectory() || found.uid !== uid) {
    throw new Error(`${trash} is not a folder of this user`)
  }
  return trash
}

/**
 * Move `path` into `trash`, a Trash folder on the same disk: the entry goes to
 * `files/`, and `info/<name>.trashinfo` keeps `savedPath` (where a file manager
 * puts it back) and `deletedAt`. On failure the entry stays where it was.
 */
export async function moveToTrashFolder(
  path: string,
  trash: string,
  savedPath: string,
  deletedAt: Date,
): Promise<void> {
  const files = join(trash, "files")
  const info = join(trash, "info")
  await mkdir(trash, { recursive: true, mode: 0o700 })
  await mkdir(files, { recursive: true, mode: 0o700 })
  await mkdir(info, { recursive: true, mode: 0o700 })
  const two = (value: number): string => String(value).padStart(2, "0")
  const day = `${deletedAt.getFullYear()}-${two(deletedAt.getMonth() + 1)}-${two(deletedAt.getDate())}`
  const time = `${two(deletedAt.getHours())}:${two(deletedAt.getMinutes())}:${two(deletedAt.getSeconds())}`
  const encoded = savedPath.split("/").map(encodeURIComponent).join("/")
  const text = `[Trash Info]\nPath=${encoded}\nDeletionDate=${day}T${time}\n`

  // Creating the info file (never replacing one) takes the name in the Trash.
  let target = ""
  let infoFile = ""
  for (let number = 1; infoFile === ""; number += 1) {
    const name = number === 1 ? basename(path) : `${basename(path)} ${number}`
    target = join(files, name)
    if (existsSync(target)) continue
    const candidate = join(info, `${name}.trashinfo`)
    await writeFile(candidate, text, { flag: "wx", mode: 0o600 }).then(
      () => {
        infoFile = candidate
      },
      (error: unknown) => {
        if (!hasCode(error, "EEXIST")) throw error
      },
    )
  }

  await rename(path, target).catch(async (error: Error) => {
    await rm(infoFile, { force: true })
    throw new Error(`Could not move ${path} to the Trash: ${error.message}`)
  })
}
