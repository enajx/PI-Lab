import { execFile } from "node:child_process"
import { constants } from "node:fs"
import { access } from "node:fs/promises"
import { delimiter, isAbsolute, join } from "node:path"
import { promisify } from "node:util"

export type AgentExecutableResolver = (candidate: string) => Promise<string | null>
export type AgentLaunchEnvironmentResolver = () => Promise<Record<string, string>>

const execFileAsync = promisify(execFile)
/**
 * How long the login shell may take to print its environment. A shell that loads
 * version managers or rebuilds its completion cache can take several seconds on a
 * busy machine; 5 s was too short (agents showed "Could not check agents").
 */
const LOGIN_SHELL_TIMEOUT_MS = 20_000
let loginEnvironment: Promise<Record<string, string>> | null = null

function parseNullEnvironment(stdout: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const entry of stdout.split("\0")) {
    const separator = entry.indexOf("=")
    if (separator <= 0) continue
    result[entry.slice(0, separator)] = entry.slice(separator + 1)
  }
  return result
}

/** A PI Lab instance started from an agent must not reuse that agent's private launch state. */
function launchEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  const clean = { ...env }
  delete clean.PI_LAB_CHAT_TOKEN
  delete clean.PI_LAB_HOOK_DIR
  return Object.fromEntries(
    Object.entries(clean).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
}

/**
 * Capture the user's login-shell environment once. Plain project terminals
 * start that same login shell; passing this environment to direct agent PTYs
 * makes GUI launches see the same PATH and manager exports.
 */
export const liveAgentLaunchEnvironment: AgentLaunchEnvironmentResolver = () => {
  if (process.platform === "win32") {
    return Promise.resolve(launchEnvironment(process.env))
  }
  if (!loginEnvironment) {
    const shell = process.env.SHELL?.trim() || "/bin/bash"
    const probe = execFileAsync(shell, ["-ilc", "env -0"], {
      env: process.env,
      maxBuffer: 2 * 1024 * 1024,
      timeout: LOGIN_SHELL_TIMEOUT_MS,
    })
    // A background job in the shell profile can keep stderr open after a successful
    // exit. Stop waiting for it, but let stdout drain and keep diagnostics on failure.
    probe.child.once("exit", (code) => {
      if (code === 0) probe.child.stderr?.destroy()
    })
    const cached = probe
      .then(({ stdout }) => launchEnvironment({ ...process.env, ...parseNullEnvironment(stdout) }))
      .catch((error: unknown) => {
        if (loginEnvironment === cached) loginEnvironment = null
        throw error
      })
    loginEnvironment = cached
  }
  return loginEnvironment
}

/** Read the login shell again, replacing the cached environment, and return the new one. */
export const refreshLiveAgentLaunchEnvironment: AgentLaunchEnvironmentResolver = () => {
  loginEnvironment = null
  return liveAgentLaunchEnvironment()
}

/**
 * Resolve the exact executable the PTY will spawn against the Electron main
 * process environment inherited by the terminal daemon.
 */
export const liveAgentExecutableResolver: AgentExecutableResolver = async (candidate) => {
  const environment = await liveAgentLaunchEnvironment()
  const names =
    process.platform === "win32" && !candidate.toLowerCase().endsWith(".exe")
      ? [candidate, `${candidate}.exe`, `${candidate}.cmd`, `${candidate}.bat`]
      : [candidate]
  const paths = isAbsolute(candidate)
    ? names
    : (environment.PATH ?? "")
        .split(delimiter)
        .filter(Boolean)
        .flatMap((dir) => names.map((name) => join(dir, name)))

  for (const path of paths) {
    const available = await access(path, constants.X_OK).then(
      () => true,
      () => false,
    )
    if (available) return path
  }
  return null
}
