import { execFile } from "node:child_process"
import { chmod, mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { TRPCError } from "@trpc/server"

/**
 * Overleaf Git authentication. Overleaf asks for user name `git` and a Git
 * token as the password. A token saved in PI Lab is given to git with a small
 * GIT_ASKPASS script that reads it from an environment variable set only for
 * the git call, so the token never appears in a command line or a file.
 * Without a saved token, PI Lab uses a credential the user's own Git already
 * has for git.overleaf.com. Connecting uses the result of the helper lookup
 * for that operation. Sync uses the user's Git credential helper directly.
 */

/** Host of Overleaf's Git bridge. */
export const OVERLEAF_HOST = "git.overleaf.com"

/** Environment variable the askpass script reads the token from. */
export const OVERLEAF_TOKEN_ENV = "PI_LAB_OVERLEAF_TOKEN"

/** Error message for Sync (or an agent merge) on a paper linked with Sync off. */
export const SYNC_OFF_MESSAGE =
  "Sync is off for this paper: it is the project folder, used for editing and building only."

/** Throw PRECONDITION_FAILED when `syncEnabled` is false (the paper was linked with Sync off). */
export function requireSyncEnabled(syncEnabled: boolean | undefined): void {
  if (syncEnabled === false) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: SYNC_OFF_MESSAGE })
  }
}

/** Error message the renderer matches to ask the user for a token. */
export const OVERLEAF_TOKEN_REQUIRED = "overleaf-token-required"

const ASKPASS_SCRIPT = `#!/bin/sh
# Written by PI Lab. Answer only Git prompts for Overleaf HTTPS credentials.
url=$(printf '%s\\n' "$1" | cut -d "'" -f 2)
case "$url" in
  https://*) authority="\${url#https://}"; authority="\${authority%%/*}" ;;
  *) exit 1 ;;
esac
authority="\${authority#git@}"
host=$(printf '%s\\n' "\${authority%%:*}" | tr '[:upper:]' '[:lower:]')
[ "$host" = "${OVERLEAF_HOST}" ] || exit 1
case "$authority" in
  *:*) case "\${authority#*:}" in ""|*[!0-9]*) exit 1 ;; esac ;;
esac
case "$1" in
  Username*) printf '%s\\n' git ;;
  Password*) printf '%s\\n' "$${OVERLEAF_TOKEN_ENV}" ;;
  *) exit 1 ;;
esac
`

/** Where the Overleaf credential comes from: a token saved in PI Lab, or the user's Git. */
export type OverleafTokenSource = "saved" | "git"

/** Result of `paper.token.status`. The token itself is never included. */
export interface OverleafTokenStatus {
  configured: boolean
  /** "saved" wins over "git"; null when neither exists. */
  source: OverleafTokenSource | null
}

/**
 * How an Overleaf git call authenticates: a token through our askpass
 * script, the user's own Git credential helper, or nothing (null).
 */
export type OverleafAuth =
  | { source: "token"; token: string; askpassPath: string }
  | { source: "git" }
  | null

/** Longest wait for the Git credential lookup (a credential helper may be slow). */
const GIT_CREDENTIAL_TIMEOUT_MS = 60_000

/** True when `url` is an https URL whose host is exactly git.overleaf.com. */
export function isOverleafUrl(url: string): boolean {
  if (!/^https:\/\//i.test(url)) return false
  return new URL(url).hostname.toLowerCase() === OVERLEAF_HOST
}

/** Error message for an Overleaf URL that is not one. */
export const NOT_OVERLEAF_URL = "Enter an Overleaf Git URL (https://git.overleaf.com/…)"

/** Error message for an Overleaf URL that carries a token or another user name. */
export const URL_WITH_TOKEN =
  "Paste the Git URL without the token; enter the token in the token field."

/**
 * Why `url` cannot be used as an Overleaf Git URL typed by the user, or null
 * when it can. It must be an Overleaf URL ({@link isOverleafUrl}) with no
 * password and no user name other than `git`: Git would store such a token in
 * `.git/config` and show it in error messages.
 */
export function overleafUrlProblem(url: string): string | null {
  if (!isOverleafUrl(url)) return NOT_OVERLEAF_URL
  const parsed = new URL(url)
  if (parsed.password !== "" || (parsed.username !== "" && parsed.username !== "git")) {
    return URL_WITH_TOKEN
  }
  return null
}

/**
 * A remote URL safe to show in the renderer: credentials embedded in an
 * http(s) URL (`user:password@` or `token@`) are removed. A bare `git@` user
 * name is kept. Other URL forms (scp-like `git@host:path`, local paths) carry
 * no password and are returned unchanged.
 */
export function displayRemoteUrl(url: string): string {
  if (!/^https?:\/\//i.test(url)) return url
  const parsed = new URL(url)
  if (parsed.password === "" && (parsed.username === "" || parsed.username === "git")) return url
  parsed.username = ""
  parsed.password = ""
  return parsed.toString()
}

/** Write (or refresh) the askpass script in `dir` and return its path. */
export async function writeAskpassScript(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  const path = join(dir, "overleaf-askpass.sh")
  await writeFile(path, ASKPASS_SCRIPT, { mode: 0o700 })
  await chmod(path, 0o700)
  return path
}

/**
 * Ask the user's Git whether it has a credential for git.overleaf.com with
 * user name `git`, the user name Overleaf tokens use. Runs `git credential
 * fill` with `env` (normally `process.env`), so the user's configured
 * credential helpers answer. Git terminal and askpass prompts and Git Credential
 * Manager interaction are disabled. Other configured helpers may open their
 * own prompt, so call this only during an Overleaf connection or sync.
 * The credential remains in memory. A timeout returns null. Other Git failures surface.
 */
export function readGitOverleafToken(env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((done, reject) => {
    const child = execFile(
      "git",
      ["credential", "fill"],
      {
        env: {
          ...env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_ASKPASS: "true",
          SSH_ASKPASS: "true",
          GCM_INTERACTIVE: "never",
        },
        timeout: GIT_CREDENTIAL_TIMEOUT_MS,
        windowsHide: true,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error) {
          if (error.killed) {
            done(null)
            return
          }
          const reason = stderr.trim() || error.message
          reject(new Error(`Could not check Git credentials for ${OVERLEAF_HOST}: ${reason}`))
          return
        }
        const password = stdout.split("\n").find((line) => line.startsWith("password="))
        done(password?.slice("password=".length) || null)
      },
    )
    child.stdin?.end(`protocol=https\nhost=${OVERLEAF_HOST}\nusername=git\n\n`)
  })
}

/** Check for an Overleaf Git credential without keeping the secret. */
export async function gitHasOverleafCredential(env: NodeJS.ProcessEnv): Promise<boolean> {
  return (await readGitOverleafToken(env)) !== null
}

/**
 * Environment for a git call that talks to `urls` (the remote's fetch and push
 * URLs). Every call disables the terminal prompt so git fails instead of
 * waiting for input. Only when every URL is Overleaf does `auth` apply;
 * otherwise the call runs with the user's own git config, so the token is
 * never sent to another host. With a supplied token the call gets the askpass
 * script and the token, and the credential helpers are turned off for that
 * call, so a stale saved password (for example in the macOS keychain) is not
 * used and the token is not saved there. With "git" the call uses the user's
 * own credential helper unchanged and gets no token. Throws
 * PRECONDITION_FAILED "overleaf-token-required" for an Overleaf remote when
 * `auth` is null.
 */
export function remoteEnv(urls: string[], auth: OverleafAuth): Record<string, string> {
  if (urls.length === 0 || !urls.every(isOverleafUrl)) return { GIT_TERMINAL_PROMPT: "0" }
  if (!auth) throw new TRPCError({ code: "PRECONDITION_FAILED", message: OVERLEAF_TOKEN_REQUIRED })
  if (auth.source === "git") return { GIT_TERMINAL_PROMPT: "0" }
  return {
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: auth.askpassPath,
    LC_ALL: "C",
    [OVERLEAF_TOKEN_ENV]: auth.token,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
  }
}
