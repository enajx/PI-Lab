import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

/**
 * An id of the machine's current boot, which a restart changes: the boot time
 * from `sysctl kern.boottime` on macOS, `/proc/sys/kernel/random/boot_id` on
 * Linux; null elsewhere (sessions are then never treated as ended by a
 * restart). Test mode can set it with `PI_LAB_TEST_BOOT_ID` to stand in for a
 * reboot.
 */
export function readBootId(testOverride: string | undefined): string | null {
  if (testOverride) return testOverride
  if (process.platform === "linux") {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
  }
  if (process.platform === "darwin") {
    const text = execFileSync("/usr/sbin/sysctl", ["-n", "kern.boottime"], { encoding: "utf8" })
    const match = /sec = (\d+), usec = (\d+)/.exec(text)
    if (!match) throw new Error(`Unexpected kern.boottime: ${text.trim()}`)
    return `${match[1]}.${match[2]}`
  }
  return null
}
