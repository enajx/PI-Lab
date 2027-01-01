import { existsSync } from "node:fs"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { asRecord } from "./events"
import { SPOOL_COMMAND } from "./hookLaunch"

/**
 * agy (Antigravity CLI) hooks. agy reads hooks only from `.agents/hooks.json`
 * in the workspace, `<agy home>/config/hooks.json` and plugins (agy hooks docs,
 * 2026-12-12), so they cannot be passed at launch. PI Lab adds its own named
 * entry, `pi-lab`, to the user-level file on request in Settings.
 * Its command is PI Lab's hook command, which does nothing
 * outside sessions PI Lab started (no `PI_LAB_HOOK_DIR`). The user's other
 * entries are kept.
 */

/** PI Lab's entry name in agy's hooks file. */
export const AGY_HOOKS_ENTRY = "pi-lab"

/** agy's home: `GEMINI_HOME` from the agent's launch environment, else `~/.gemini`. */
export function agyHomeDir(environment: Readonly<Record<string, string | undefined>>): string {
  return environment.GEMINI_HOME || join(homedir(), ".gemini")
}

/** agy's user-level hooks file. */
export function agyHooksFile(home: string): string {
  return join(home, "config", "hooks.json")
}

/** The CLI transcript of an agy conversation. */
export function agyTranscriptPath(home: string, conversationId: string): string {
  return join(
    home,
    "antigravity-cli",
    "brain",
    conversationId,
    ".system_generated",
    "logs",
    "transcript.jsonl",
  )
}

/**
 * The hook command for one agy event. After saving the event it prints the
 * reply that changes nothing (`{}`; `{"decision":""}` for Stop, as Orca does).
 */
function agyCommand(noOpReply: string): string {
  return SPOOL_COMMAND.replace(/; exit 0$/, `; printf '%s\\n' '${noOpReply}'; exit 0`)
}

/** PI Lab's entry: SessionStart, PreInvocation (a model call starts: working) and Stop (the turn ended). */
export function agyHooksEntry(): Record<string, unknown> {
  // agy reads commands directly from each event's list.
  const hook = (reply: string) => [{ type: "command", command: agyCommand(reply), timeout: 10 }]
  return {
    SessionStart: hook("{}"),
    PreInvocation: hook("{}"),
    Stop: hook('{"decision":""}'),
  }
}

/** The hooks file as an object; `{}` when there is none. Throws when it is not a JSON object. */
async function readHooks(file: string): Promise<Record<string, unknown>> {
  if (!existsSync(file)) return {}
  const text = await readFile(file, "utf8")
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    value = null
  }
  const hooks = asRecord(value)
  if (hooks === null) {
    throw new Error(
      `${file} is not a JSON object, so PI Lab did not change it. Fix or remove it, then try again.`,
    )
  }
  return hooks
}

/** True when the file holds PI Lab's current entry. */
export async function agyHooksInstalled(file: string): Promise<boolean> {
  const hooks = await readHooks(file).catch(() => ({}) as Record<string, unknown>)
  return JSON.stringify(hooks[AGY_HOOKS_ENTRY]) === JSON.stringify(agyHooksEntry())
}

/** Add or update PI Lab's entry, keeping every other entry (written to a temporary file, then renamed). */
export async function installAgyHooks(file: string): Promise<void> {
  const hooks = await readHooks(file)
  hooks[AGY_HOOKS_ENTRY] = agyHooksEntry()
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.pi-lab-${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(hooks, null, 2)}\n`)
  await rename(temporary, file)
}
