import { randomUUID } from "node:crypto"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { join, resolve } from "node:path"
import { checkpointDatabase } from "./alphaBuildReset"

// Restrict the move to PI Lab state. The server directory may contain managed
// Git worktrees and user files, and the profile may be on another volume.
const SERVER_STATE = [
  "local.db",
  "local.db-wal",
  "local.db-shm",
  "local.db-journal",
  "chats.db",
  "chats.db-wal",
  "chats.db-shm",
  "chats.db-journal",
  "server-token",
  "secrets.key",
  "secrets.profile",
  "devices.json",
  "machine-id",
  "update-settings.json",
  "notification-history.jsonl",
  "issue-sync.json",
  "task-checks.json",
  "template",
  "latex-template",
  "latex-template.json",
  "planning",
  "agent-processes",
  "agent-hooks",
  "project-zotero",
]
const PROFILE_STATE = [
  "machines.json",
  "tasks-window.json",
  "interface-language",
  "app-icon-selection.json",
  "experiments-structure.yaml",
  "Local Storage",
  "Session Storage",
  "IndexedDB",
]
const RESET_FLAG = "--pi-lab-reset="

/** Each backup stays on the volume that holds the original files. */
export function resetBackups(data: string, profile: string): string[] {
  return [...new Set([data, profile].map((dir) => join(dir, "reset-backups")))]
}

/** Only a confirmed local restart has both the argument and its matching one-use file. */
export function approveReset(data: string, profile: string): string {
  const id = randomUUID()
  writeFileSync(join(profile, `reset-${id}`), resolve(data), { flag: "wx", mode: 0o600 })
  return RESET_FLAG + id
}

/** Fail closed on unexpected paths. Every archive is private even with a permissive umask. */
function createBackup(dir: string, id: string): string {
  const root = join(dir, "reset-backups")
  if (!lstatSync(dir).isDirectory()) throw new Error(`Unexpected profile directory: ${dir}`)
  if (!existsSync(root)) mkdirSync(root, { mode: 0o700 })
  const stat = lstatSync(root)
  if (
    !stat.isDirectory() ||
    (process.platform !== "win32" && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()))
  ) {
    throw new Error(`Backup directory must be private: ${root}`)
  }
  const target = join(root, id)
  mkdirSync(target, { mode: 0o700 })
  return target
}

/** Move the stopped server and browser state before either process opens its files. */
export function applyReset(
  data: string,
  profile: string,
  args: string[],
  stop: () => void,
): boolean {
  const id = args.find((arg) => arg.startsWith(RESET_FLAG))?.slice(RESET_FLAG.length)
  if (!id || !/^[a-f0-9-]{36}$/.test(id)) return false
  const marker = join(profile, `reset-${id}`)
  if (!existsSync(marker)) return false
  if (!lstatSync(marker).isFile() || readFileSync(marker, "utf8") !== resolve(data))
    throw new Error("The reset request belongs to another profile.")
  unlinkSync(marker)
  stop()
  for (const name of ["local.db", "chats.db"]) {
    const path = join(data, name)
    if (!existsSync(path)) continue
    if (!lstatSync(path).isFile()) throw new Error(`Unexpected database path: ${path}`)
    checkpointDatabase(path)
  }
  const roots = new Map<string, string[]>()
  if (existsSync(data)) roots.set(resolve(data), SERVER_STATE)
  roots.set(resolve(profile), [...(roots.get(resolve(profile)) ?? []), ...PROFILE_STATE])
  const moved: [string, string][] = []
  try {
    for (const [dir, names] of roots) {
      const backup = createBackup(dir, id)
      for (const name of names) {
        const source = join(dir, name)
        if (!existsSync(source)) continue
        const target = join(backup, name)
        renameSync(source, target)
        moved.push([source, target])
      }
    }
    if (existsSync(data))
      writeFileSync(join(data, "secrets.profile"), id, { flag: "wx", mode: 0o600 })
    return true
  } catch (cause) {
    for (const [source, target] of moved.reverse()) renameSync(target, source)
    throw cause
  }
}
