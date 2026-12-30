import { existsSync } from "node:fs"
import { userInfo } from "node:os"
import { join } from "node:path"
import type { ServerInstall } from "./config"

/** systemd keeps one empty file per user whose services start at boot and stay after logout ("lingering"). */
const LINGER_DIR = "/var/lib/systemd/linger"

/**
 * The command an administrator runs so this Linux server starts at boot and
 * stays after logout; null when the machine allows it already, and for a
 * server that does not run as a systemd service. install.sh tries this without
 * sudo, which some machines refuse.
 */
export function startAtBootCommand(install: ServerInstall | null): string | null {
  if (process.platform !== "linux" || install === null || install.label === null) return null
  const { username } = userInfo()
  return existsSync(join(LINGER_DIR, username)) ? null : `sudo loginctl enable-linger ${username}`
}
