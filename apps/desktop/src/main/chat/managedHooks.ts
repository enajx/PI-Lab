import { randomUUID } from "node:crypto"
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { parse } from "smol-toml"
import { asRecord } from "./events"
import { CODEX_EVENT_LABELS, codexHookTrustHash, hookGroups } from "./hookLaunch"

interface HookStatus {
  file: string
  installed: boolean
  disabled: boolean
}

/** A dangling symlink must fail, otherwise a rename would replace the link. */
function target(file: string): string {
  return lstatSync(file, { throwIfNoEntry: false }) ? realpathSync(file) : file
}

/** Read missing files as empty, while reporting permission or format errors. */
function read(file: string, empty: string): string {
  return lstatSync(file, { throwIfNoEntry: false }) ? readFileSync(target(file), "utf8") : empty
}

/** Write to the actual dotfile, even when the agent opens a symlink. */
function save(file: string, content: string): void {
  const path = target(file)
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.pi-lab-${randomUUID()}`
  writeFileSync(temp, content, { flag: "wx", mode: 0o600 })
  renameSync(temp, path)
}

/** Append separate tables so the user's TOML comments and formatting survive. */
function approval(key: string, hash: string): string {
  return `[hooks.state.${JSON.stringify(key)}] # PI Lab\ntrusted_hash = "${hash}"\n`
}

/** Change only complete marked approval tables, preserving other settings. */
function updateApprovals(
  text: string,
  file: string,
  state: Record<string, unknown>,
  moves: Map<string, string> | null,
): string {
  let result = text
  for (const [key, entry] of Object.entries(state)) {
    const hash = asRecord(entry)?.trusted_hash
    if (
      !key.startsWith(`${file}:`) ||
      typeof hash !== "string" ||
      !/^sha256:[0-9a-f]{64}$/.test(hash)
    )
      continue
    const destination = moves?.get(hash)
    if (
      moves &&
      (!destination ||
        Object.hasOwn(state, destination) ||
        Object.keys(asRecord(entry) ?? {}).length !== 1)
    )
      continue
    const block = approval(key, hash)
    const index = result.indexOf(block)
    if (index >= 0 && (index === 0 || result[index - 1] === "\n")) {
      result =
        result.slice(0, index) +
        (destination ? approval(destination, hash) : "") +
        result.slice(index + block.length)
    }
  }
  return result
}

/** Compare complete groups. Never approve a modified command or another agent's hooks. */
function manage(
  agentId: string,
  env: NodeJS.ProcessEnv,
  action: "inspect" | "install" | "remove" | "repair",
): HookStatus {
  if (agentId !== "codex" && agentId !== "claude-code")
    throw new Error(`Unsupported hook agent: ${agentId}`)
  const codex = agentId === "codex"
  const home = env.HOME || homedir()
  const folder = resolve(
    codex ? env.CODEX_HOME || join(home, ".codex") : env.CLAUDE_CONFIG_DIR || join(home, ".claude"),
  )
  const file = join(folder, codex ? "hooks.json" : "settings.json")
  // Codex resolves an explicit CODEX_HOME, but keeps ~/.codex and hooks.json links.
  if (codex && action === "install") mkdirSync(folder, { recursive: true })
  const source = codex && env.CODEX_HOME ? join(target(folder), "hooks.json") : file
  const config = join(folder, "config.toml")
  const json = read(file, "{}")
  const data = asRecord(JSON.parse(json))
  if (!data) throw new Error(`${file} must contain a JSON object.`)
  const hooks = data.hooks === undefined ? {} : asRecord(data.hooks)
  if (!hooks) throw new Error(`${file} needs an object under hooks.`)
  const text = codex ? read(config, "") : ""
  const settings = parse(text)
  const state = asRecord(asRecord(settings.hooks)?.state) ?? {}
  const disabled = codex
    ? asRecord(settings.features)?.hooks === false
    : data.disableAllHooks === true
  if (disabled && action === "install")
    throw new Error(`Hooks are disabled in ${codex ? config : file}`)
  let installed = true
  let changed = false
  let trust = ""
  const moves = new Map<string, string>()
  for (const [event, groups] of Object.entries(hookGroups(agentId))) {
    const group = groups[0]
    const command = group?.hooks[0]
    if (!group || !command) throw new Error(`Missing hook for ${event}`)
    const entries: unknown[] = Object.hasOwn(hooks, event) ? (hooks[event] as unknown[]) : []
    if (!Array.isArray(entries)) throw new Error(`${file} needs a list under hooks.${event}`)
    let index = entries.findIndex((entry) => isDeepStrictEqual(entry, group))
    if (action === "remove") {
      if (index >= 0) {
        // Later Codex groups have approvals tied to their array indices.
        if (codex && index < entries.length - 1) entries[index] = { hooks: [] }
        else entries.splice(index, 1)
        if (!entries.length) delete hooks[event]
        changed = true
      }
      continue
    }
    if (index < 0) {
      if (action === "inspect" || action === "repair") {
        installed = false
        continue
      }
      index = entries.push(group) - 1
      hooks[event] = entries
      changed = true
    }
    if (codex) {
      const label = CODEX_EVENT_LABELS[event as keyof typeof CODEX_EVENT_LABELS]
      const key = `${source}:${label}:${index}:0`
      const hash = codexHookTrustHash(
        label,
        group.matcher ?? null,
        command.command,
        command.timeout,
      )
      if (asRecord(state[key])?.trusted_hash !== hash) installed = false
      if (action === "repair") moves.set(hash, key)
      else trust += approval(key, hash)
    }
  }
  if (action === "inspect" || (action === "repair" && (disabled || !moves.size || installed)))
    return { file, installed, disabled }
  if (codex) {
    const base = updateApprovals(text, source, state, action === "repair" ? moves : null)
    const next = base + (base && trust && !base.endsWith("\n") ? "\n" : "") + trust
    if (next !== text) {
      parse(next)
      save(config, next)
    }
  }
  if (changed) {
    if (Object.keys(hooks).length) data.hooks = hooks
    else delete data.hooks
    save(file, `${JSON.stringify(data, null, 2)}\n`)
  }
  return managedHooksStatus(agentId, env)
}

/** Check all hook groups and their current Codex approval positions. */
export function managedHooksStatus(agentId: string, env: NodeJS.ProcessEnv): HookStatus {
  return manage(agentId, env, "inspect")
}

/** Install missing groups and approve only PI Lab's own commands. */
export function installManagedHooks(agentId: string, env: NodeJS.ProcessEnv): HookStatus {
  return manage(agentId, env, "install")
}

/** Remove PI Lab's hook groups and its Codex approvals. */
export function removeManagedHooks(agentId: string, env: NodeJS.ProcessEnv): HookStatus {
  return manage(agentId, env, "remove")
}

/** Move existing PI Lab approvals when another installer reorders Codex hooks. */
export async function repairMovedApprovals(env: NodeJS.ProcessEnv): Promise<void> {
  manage("codex", env, "repair")
}
