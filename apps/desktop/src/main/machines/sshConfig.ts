import { existsSync, globSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { parseSshConfig } from "../lib/ssh-config"

/** ssh stops following Include lines this deep. */
const MAX_INCLUDE_DEPTH = 16

/**
 * The words of a config value; double quotes group words with spaces. An
 * unquoted word that starts with `#` starts a comment, as in ssh: it and the
 * rest of the line are dropped.
 */
function words(value: string): string[] {
  const found: string[] = []
  for (const match of value.matchAll(/"([^"]*)"|(\S+)/g)) {
    if (match[2]?.startsWith("#")) break
    found.push(match[1] ?? match[2] ?? "")
  }
  return found
}

/**
 * The text of `file`, or null when this user may not read it (EACCES,
 * EPERM): the host list is only a suggestion, so such a file is skipped.
 * Other read errors are thrown.
 */
function readIfAllowed(file: string): string | null {
  try {
    return readFileSync(file, "utf8")
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "EACCES" || code === "EPERM") return null
    throw error
  }
}

/**
 * The Host names of the user's ssh config, in file order and without
 * duplicates, for the Add machine form. Patterns (`*`, `?`) and negations
 * (`!host`) are left out; `Match` blocks are ignored. `Include` lines are
 * followed like ssh does: `~` is the home folder, a relative path starts at
 * the folder of `configPath` (`~/.ssh`), globs are expanded. A missing file
 * gives no hosts; a file this user may not read is skipped.
 */
export function readSshConfigHosts(configPath: string): string[] {
  const hosts = new Set<string>()
  const seen = new Set<string>()
  const read = (path: string, depth: number): void => {
    const file = resolve(path)
    if (depth > MAX_INCLUDE_DEPTH || seen.has(file)) return
    if (!existsSync(file) || !statSync(file).isFile()) return
    seen.add(file)
    const text = readIfAllowed(file)
    if (text === null) return
    for (const raw of text.split("\n")) {
      const line = raw.trim()
      if (line === "" || line.startsWith("#")) continue
      const match = line.match(/^(\S+?)(?:\s*=\s*|\s+)(.*)$/)
      if (!match) continue
      const keyword = (match[1] ?? "").toLowerCase()
      const values = words(match[2] ?? "")
      if (keyword === "host") {
        for (const name of values) {
          if (!/[*?]/.test(name) && !name.startsWith("!")) hosts.add(name)
        }
      }
      if (keyword === "include") {
        for (const value of values) {
          const expanded = value.startsWith("~/") ? join(homedir(), value.slice(2)) : value
          const pattern = isAbsolute(expanded) ? expanded : join(dirname(configPath), expanded)
          for (const found of globSync(pattern).sort()) read(found, depth + 1)
        }
      }
    }
  }
  read(configPath, 0)
  return [...hosts]
}

/**
 * The ssh config's hosts to offer for a new machine: without those that lead to the address and
 * port of an added machine, which can be stored as another alias or as `user@address`.
 */
export function sshHostsToAdd(configPath: string, added: string[]): string[] {
  const text = existsSync(configPath) ? (readIfAllowed(configPath) ?? "") : ""
  const places = new Map(
    parseSshConfig(text).map(({ alias, hostname, port }) => [
      alias,
      `${hostname ?? alias}:${port ?? 22}`,
    ]),
  )
  const placeOf = (host: string): string => {
    const name = host.slice(host.lastIndexOf("@") + 1)
    return places.get(name) ?? `${name}:22`
  }
  const taken = new Set(added.map(placeOf))
  return readSshConfigHosts(configPath).filter((host) => !taken.has(placeOf(host)))
}
