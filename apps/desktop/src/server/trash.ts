import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { cp, mkdir, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join } from "node:path"

const TRASH = "/usr/bin/trash"

/** Move a file or folder to the Trash of the server's machine: the macOS Trash, or the Linux Trash folder. */
export function trashPath(path: string): Promise<void> {
  if (process.platform === "darwin") return moveToMacTrash(path)
  if (process.platform === "linux") {
    const data = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share")
    return moveToTrashFolder(path, join(data, "Trash"), new Date())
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
 * Move the absolute `path` to `trash`, a Trash folder of the freedesktop.org
 * specification that Linux file managers use: the entry goes to `files/`, and
 * `info/<name>.trashinfo` keeps its old path and `deletedAt`, so a file
 * manager can put it back. A path on another disk is copied, then removed.
 * On failure the entry stays where it was and the Trash keeps nothing of it.
 */
export async function moveToTrashFolder(
  path: string,
  trash: string,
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
  const encoded = path.split("/").map(encodeURIComponent).join("/")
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

  const move = rename(path, target).catch(async (error: unknown) => {
    if (!hasCode(error, "EXDEV")) throw error
    const options = { recursive: true, verbatimSymlinks: true, preserveTimestamps: true }
    await cp(path, target, options).catch(async (copyError: unknown) => {
      await rm(target, { recursive: true, force: true })
      throw copyError
    })
    // From here the Trash has a full copy, so it stays also when removing the original fails.
    await rm(path, { recursive: true }).catch((removeError: Error) => {
      throw new Error(`${path} was copied to the Trash but not removed: ${removeError.message}`)
    })
  })
  await move.catch(async (error: Error) => {
    if (!existsSync(target)) await rm(infoFile, { force: true })
    throw new Error(`Could not move ${path} to the Trash: ${error.message}`)
  })
}
