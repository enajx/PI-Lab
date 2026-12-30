import { spawn } from "node:child_process"
import { createReadStream, createWriteStream, statSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import type { ServerBundleFiles, ServerRelease } from "./serverBundle"

/**
 * Commands this app runs on a remote machine over ssh: probe what PI Lab
 * runs there, copy this app's server bundle and run its installer.
 */

/** How the app reaches remote servers. Production: the user's ssh, defaults below; tests point at a test sshd. */
export interface RemoteAccess {
  sshPath: string
  /** Extra ssh options placed before the host (tests only). */
  extraSshArgs: string[]
  /** The server's data folder on the remote machine; relative paths start at the remote home. */
  dataDir: string
  /** Where install.sh puts the server bundle (`--prefix`); relative paths start at the remote home. */
  serverPrefix: string
  /** The desktop app on the remote; when it is there, its server is used, never the bundle. */
  appPath: string
  /** Shell command on the remote that runs the desktop app's `enroll` (without `--name`). */
  enrollCommand: string
  /** Extra install.sh options (tests: `--no-launchd`). */
  installArgs: string[]
  /** Environment for install.sh and the server it starts (tests: test mode). */
  installEnv: Record<string, string>
}

export const SSH_TIMEOUT_MS = 30_000
/** Unpacking the bundle and starting the server (install.sh waits up to 120 s for it). */
export const INSTALL_TIMEOUT_MS = 240_000

/** Quote one word for the remote POSIX shell. */
export function shellQuote(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`
}

/** How long the app's own connection to a machine may take before it is dropped. */
const LOCAL_NETWORK_TOUCH_MS = 3_000

/** How long `ssh -G` (it reads the config, no network) may take before it is stopped. */
export const SSH_CONFIG_TIMEOUT_MS = 10_000

/**
 * The address and port `ssh` would connect to for `host` (`ssh -G` reads the
 * config, no network), or null when ssh names none. Rejects with ssh's error
 * text when it fails, and when it does not answer within `timeoutMs` (it is
 * killed then).
 */
export async function sshAddress(
  access: RemoteAccess,
  host: string,
  timeoutMs: number,
): Promise<{ address: string; port: number } | null> {
  const config = await new Promise<string>((resolve, reject) => {
    const child = spawn(access.sshPath, [...access.extraSshArgs, "-G", host], {
      stdio: ["ignore", "pipe", "pipe"],
    })
    let out = ""
    let err = ""
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill("SIGKILL")
    }, timeoutMs)
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString()
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      err += chunk.toString()
    })
    child.once("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once("close", (code) => {
      clearTimeout(timer)
      if (timedOut) {
        reject(new Error(`ssh -G ${host} did not answer within ${timeoutMs / 1000} s`))
      } else if (code !== 0) {
        reject(new Error(err.trim() || `ssh -G ${host} exited with code ${code}`))
      } else resolve(out)
    })
  })
  const value = (key: string): string | null =>
    config.match(new RegExp(`^${key} (.+)$`, "m"))?.[1]?.trim() ?? null
  const address = value("hostname")
  const port = Number(value("port") ?? "22")
  if (address === null || !Number.isInteger(port)) return null
  return { address, port }
}

/**
 * Open and close one TCP connection from this app to the address `ssh` would
 * use for `host` ({@link sshAddress}). macOS asks for Local
 * Network access only when the app itself connects; until then the ssh it
 * starts fails with "No route to host". The result of the connection does not
 * matter, so it always resolves: also when `ssh -G` fails or does not answer
 * within `timeoutMs`, since the ssh commands that follow report ssh's errors
 * themselves.
 */
export async function openLocalNetworkAccess(
  access: RemoteAccess,
  host: string,
  timeoutMs: number,
): Promise<void> {
  const target = await sshAddress(access, host, timeoutMs).then(
    (found) => found,
    () => null,
  )
  if (target === null) return
  const { address, port } = target
  await new Promise<void>((resolve) => {
    const socket = connect({ host: address, port })
    const done = () => {
      socket.destroy()
      resolve()
    }
    socket.setTimeout(LOCAL_NETWORK_TOUCH_MS, done)
    socket.once("connect", done)
    socket.once("error", done)
  })
}

/** A file streamed to a remote command's stdin; `onSent` gets the size of each chunk handed to ssh. */
export interface RemoteInput {
  file: string
  onSent: (bytes: number) => void
}

/**
 * Run `command` on `host` over ssh; resolve with stdout, reject with stderr.
 * `stdin` is streamed to the command's stdin (null: no stdin). ssh is
 * stopped after `timeoutMs` without progress (no input sent, no output read).
 */
export async function runRemote(
  access: RemoteAccess,
  host: string,
  command: string,
  stdin: RemoteInput | null,
  timeoutMs: number,
): Promise<string> {
  const child = spawn(
    access.sshPath,
    ["-o", "BatchMode=yes", ...access.extraSshArgs, host, command],
    { stdio: [stdin === null ? "ignore" : "pipe", "pipe", "pipe"] },
  )
  let stdout = ""
  let stderr = ""
  // The time limit counts time without progress (input sent or output read),
  // so a large copy over a slow link is not killed while it moves.
  let timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs)
  const progress = () => {
    clearTimeout(timer)
    timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs)
  }
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString()
    progress()
  })
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString()
    progress()
  })
  if (stdin !== null && child.stdin) {
    const input = createReadStream(stdin.file)
    input.on("data", (chunk: Buffer | string) => {
      progress()
      stdin.onSent(chunk.length)
    })
    // ssh can end before all input is sent (link dropped, timed out); its exit
    // below reports that, so the broken pipe is not an error of its own.
    child.stdin.on("error", () => input.destroy())
    input.pipe(child.stdin)
  }
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      child.once("error", reject)
      child.once("close", (code, signal) => resolve({ code, signal }))
    },
  )
  clearTimeout(timer)
  const detail = stderr.trim()
  if (result.signal !== null) {
    throw new Error(`ssh to ${host} stopped: no progress for ${timeoutMs / 1000} s. ${detail}`)
  }
  if (result.code === 255) {
    // macOS answers this when PI Lab may not use the local network (ssh in Terminal still works).
    const hint = detail.includes("No route to host")
      ? " If ssh works in Terminal, allow PI Lab in System Settings > Privacy & Security > Local Network, then restart PI Lab."
      : ""
    throw new Error(`ssh to ${host} failed: ${detail}${hint}`)
  }
  if (result.code !== 0) throw new Error(`${detail || `exit code ${result.code}`}`)
  return stdout
}

/** What runs on a remote machine, from {@link probeRemote}. */
export interface RemoteProbe {
  /** `uname -s` and `uname -m`. */
  system: string
  arch: string
  /** Linux: the glibc version, or null when the machine has another C library. */
  glibc: string | null
  /** Linux: systemd runs the machine, and its user services work for this user. */
  systemd: "works" | "no-user-services" | "none"
  /** The Slurm commands are there, so this is probably the login node of a cluster. */
  slurm: boolean
  /** The live server on the data folder: one installed by install.sh, another one (the desktop app's), or none. */
  server: "bundle" | "app" | "none"
  /** The desktop app is installed at {@link RemoteAccess.appPath}. */
  appInstalled: boolean
}

/** Read the system, whether it is a Slurm cluster, the live server on the data folder (server.json and its process) and the desktop app. */
export async function probeRemote(access: RemoteAccess, host: string): Promise<RemoteProbe> {
  const script = [
    `data=${shellQuote(access.dataDir)}`,
    `prefix=${shellQuote(access.serverPrefix)}`,
    'echo "system=$(uname -s)"',
    'echo "arch=$(uname -m)"',
    `echo "glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null | sed -n 's/^glibc //p')"`,
    // As in install.sh: an ssh command has to name the user's service manager.
    'runtime="$XDG_RUNTIME_DIR"; [ -n "$runtime" ] || runtime="/run/user/$(id -u)"',
    "if [ ! -d /run/systemd/system ]; then echo systemd=none",
    'elif XDG_RUNTIME_DIR="$runtime" systemctl --user show-environment >/dev/null 2>&1; then echo systemd=works',
    "else echo systemd=no-user-services; fi",
    // Clusters often put Slurm on the PATH of login shells only.
    `if [ "$(uname -s)" = Linux ] && { command -v sbatch || "\${SHELL:-/bin/sh}" -lc 'command -v sbatch' </dev/null; } >/dev/null 2>&1; then echo slurm=yes; else echo slurm=no; fi`,
    'pid=""',
    `if [ -f "$data/server.json" ]; then pid=$(sed -n 's/.*"pid":\\([0-9]*\\).*/\\1/p' "$data/server.json"); fi`,
    "server=none",
    'if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then',
    '  command=$(ps -p "$pid" -o command= || true)',
    '  abs=$(cd "$prefix" 2>/dev/null && pwd -P || true)',
    '  if [ -n "$abs" ]; then case "$command" in "$abs"/versions/*) server=bundle ;; esac; fi',
    '  if [ "$server" = none ]; then case "$command" in */out/main/server.js*) server=app ;; esac; fi',
    "fi",
    'echo "server=$server"',
    `if [ -d ${shellQuote(access.appPath)} ]; then echo app=yes; else echo app=no; fi`,
  ].join("\n")
  const stdout = await runRemote(access, host, script, null, SSH_TIMEOUT_MS)
  const values = new Map(
    stdout
      .trim()
      .split("\n")
      .map((line) => {
        const index = line.indexOf("=")
        return [line.slice(0, index), line.slice(index + 1)] as const
      }),
  )
  const server = values.get("server")
  const system = values.get("system")
  const arch = values.get("arch")
  const systemd = values.get("systemd")
  if (
    system === undefined ||
    arch === undefined ||
    (server !== "bundle" && server !== "app" && server !== "none")
  ) {
    throw new Error(`could not read what runs on ${host}: ${stdout.trim()}`)
  }
  return {
    system,
    arch,
    glibc: values.get("glibc") || null,
    systemd: systemd === "works" || systemd === "no-user-services" ? systemd : "none",
    slurm: values.get("slurm") === "yes",
    server,
    appInstalled: values.get("app") === "yes",
  }
}

/** The oldest glibc the Linux server runs on: Ubuntu 22.04, Debian 12, RHEL 9 (also in install.sh). */
const MIN_GLIBC = [2, 34] as const

/** Why the PI Lab server cannot run on the probed machine, or null when it can. */
export function unsupportedReason(probe: RemoteProbe): string | null {
  if (probe.system === "Darwin") return null
  if (probe.system !== "Linux") {
    return `it runs ${probe.system}; the PI Lab server runs on macOS and Linux`
  }
  if (probe.arch !== "x86_64") {
    return `its processor is ${probe.arch}; the PI Lab server for Linux needs x86-64`
  }
  const [major = 0, minor = 0] = (probe.glibc ?? "").split(".").map(Number)
  const old = major < MIN_GLIBC[0] || (major === MIN_GLIBC[0] && minor < MIN_GLIBC[1])
  if (old) {
    const found = probe.glibc === null ? "it has no glibc" : `it has glibc ${probe.glibc}`
    return `${found}; the PI Lab server needs glibc ${MIN_GLIBC.join(".")} or newer (Ubuntu 22.04, Debian 12, RHEL 9)`
  }
  if (probe.systemd === "none") return "it does not run systemd, which starts the PI Lab server"
  if (probe.systemd === "no-user-services") {
    return "systemd's user services, which start the PI Lab server, do not work for your user there"
  }
  return null
}

/** The server bundle a probed machine needs, as `<platform>-<arch>` in Node's names. */
export function probeTarget(probe: RemoteProbe): string {
  return `${probe.system.toLowerCase()}-${probe.arch === "x86_64" ? "x64" : probe.arch}`
}

/** The remote command that runs `enroll` of the server installed by install.sh. */
export function bundleEnrollCommand(access: RemoteAccess): string {
  return `PI_LAB_DATA_DIR=${shellQuote(access.dataDir)} ${shellQuote(`${access.serverPrefix}/current/bin/pi-lab-server`)} enroll`
}

/**
 * Where "Add machine" or "Update" is: connecting (probe), downloading the
 * server bundle from the release (bytes only when this Mac downloads it),
 * copying it (bytes handed to ssh of the bundle's three files), installing
 * (install.sh starts the server), enrolling (enroll and the first connection).
 */
export interface InstallProgress {
  step: "connecting" | "downloading" | "copying" | "installing" | "enrolling"
  /** Bytes of the bundle downloaded or sent so far; 0 in the other steps. */
  sentBytes: number
  /** Size of the bundle's files; 0 in the other steps and when it is not known. */
  totalBytes: number
}

/**
 * Copy a server bundle to `host` over the ssh connection and run its
 * install.sh there ({@link runInstaller}). Reports the copying (with bytes)
 * and installing steps to `onProgress`.
 */
export async function installServerBundle(
  access: RemoteAccess,
  host: string,
  bundle: ServerBundleFiles,
  onProgress: (progress: InstallProgress) => void,
): Promise<void> {
  const dir = await remoteTempDir(access, host)
  const remote = (file: string) => `${dir}/${basename(file)}`
  const files = [bundle.tarball, bundle.sha256File, bundle.installer]
  const totalBytes = files.map((file) => statSync(file).size).reduce((sum, size) => sum + size, 0)
  let sentBytes = 0
  onProgress({ step: "copying", sentBytes, totalBytes })
  const onSent = (bytes: number) => {
    sentBytes += bytes
    onProgress({ step: "copying", sentBytes, totalBytes })
  }
  for (const file of files) {
    await runRemote(
      access,
      host,
      `cat > ${shellQuote(remote(file))}`,
      { file, onSent },
      INSTALL_TIMEOUT_MS,
    )
  }
  await runInstaller(access, host, dir, basename(bundle.tarball), bundle.version, onProgress)
}

/** A new temp folder on `host`. */
async function remoteTempDir(access: RemoteAccess, host: string): Promise<string> {
  const dir = (await runRemote(access, host, "mktemp -d", null, SSH_TIMEOUT_MS)).trim()
  if (!dir.startsWith("/")) throw new Error(`mktemp on ${host} gave ${dir}`)
  return dir
}

/**
 * Run `dir`/install.sh on `host` for the bundle `tarball` in the same folder
 * (`--from-file`, the access prefix and data folder), then remove `dir`. Agents
 * keep running: install.sh restarts only the server. Rejects with the
 * installer's message when it fails (it rolls back itself).
 */
async function runInstaller(
  access: RemoteAccess,
  host: string,
  dir: string,
  tarball: string,
  version: string,
  onProgress: (progress: InstallProgress) => void,
): Promise<void> {
  onProgress({ step: "installing", sentBytes: 0, totalBytes: 0 })
  const env = Object.entries(access.installEnv)
    .map(([key, value]) => `${key}=${shellQuote(value)}`)
    .join(" ")
  const install = [
    ...(env ? [env] : []),
    "/bin/sh",
    shellQuote(`${dir}/install.sh`),
    "--from-file",
    shellQuote(`${dir}/${tarball}`),
    "--prefix",
    shellQuote(access.serverPrefix),
    "--data-dir",
    shellQuote(access.dataDir),
    ...access.installArgs.map(shellQuote),
  ].join(" ")
  const result = await runRemote(
    access,
    host,
    `${install}; code=$?; rm -rf ${shellQuote(dir)}; exit $code`,
    null,
    INSTALL_TIMEOUT_MS,
  ).catch((error: Error) => {
    throw new Error(`installing the PI Lab server on ${host} failed: ${error.message}`)
  })
  if (!result.includes(`"version":"${version}"`)) {
    throw new Error(`the installer on ${host} did not report version ${version}`)
  }
}

/** A download without new data for this long is stopped. */
const DOWNLOAD_STALL_MS = 60_000

/** Download `url` to `file` on this Mac; `onBytes` gets the bytes so far and the size (0: not known). */
async function downloadHere(
  url: string,
  file: string,
  onBytes: (received: number, total: number) => void,
): Promise<void> {
  const stalled = new AbortController()
  const stop = () => stalled.abort(new Error(`no data for ${DOWNLOAD_STALL_MS / 1000} s`))
  let timer = setTimeout(stop, DOWNLOAD_STALL_MS)
  const run = async (): Promise<void> => {
    const response = await fetch(url, { signal: stalled.signal })
    if (!response.ok || response.body === null) throw new Error(`HTTP ${response.status}`)
    const total = Number(response.headers.get("content-length") ?? 0)
    let received = 0
    const body = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0])
    body.on("data", (chunk: Buffer) => {
      clearTimeout(timer)
      timer = setTimeout(stop, DOWNLOAD_STALL_MS)
      received += chunk.length
      onBytes(received, total)
    })
    await pipeline(body, createWriteStream(file))
  }
  await run()
    .catch((error: Error) => {
      // fetch says only "fetch failed"; the reason is in its cause.
      const reason = error.cause instanceof Error ? error.cause.message : error.message
      throw new Error(`download of ${url} failed: ${reason}`)
    })
    .finally(() => clearTimeout(timer))
}

/**
 * Install the server for `target` from the GitHub release on `host`: the
 * machine downloads it itself; when it cannot, this Mac downloads it and
 * copies it over ssh. install.sh always comes from this app, and checks the
 * bundle against its SHA-256.
 */
export async function installReleasedServer(
  access: RemoteAccess,
  host: string,
  release: ServerRelease,
  target: string,
  onProgress: (progress: InstallProgress) => void,
  log: (message: string) => void,
): Promise<void> {
  const tarball = `pi-lab-server-${release.version}-${target}.tar.gz`
  const names = [tarball, `${tarball}.sha256`]
  onProgress({ step: "downloading", sentBytes: 0, totalBytes: 0 })
  const dir = await remoteTempDir(access, host)
  // curl's own progress on stderr keeps runRemote's time limit from ending a slow download.
  const fetches = names.map(
    (name) =>
      `curl -fL --connect-timeout 20 --speed-limit 1000 --speed-time ${DOWNLOAD_STALL_MS / 1000} -o ${shellQuote(`${dir}/${name}`)} ${shellQuote(`${release.url}/${name}`)}`,
  )
  const failure = await runRemote(
    access,
    host,
    `${fetches.join(" && ")} || { rm -rf ${shellQuote(dir)}; exit 1; }`,
    null,
    INSTALL_TIMEOUT_MS,
  ).then(
    () => null,
    (error: Error) => error.message.split(/[\r\n]/).at(-1) ?? error.message,
  )
  if (failure === null) {
    await runRemote(
      access,
      host,
      `cat > ${shellQuote(`${dir}/install.sh`)}`,
      { file: release.installer, onSent: () => undefined },
      SSH_TIMEOUT_MS,
    )
    await runInstaller(access, host, dir, tarball, release.version, onProgress)
    return
  }
  log(`[pi-lab] ${host} could not download the PI Lab server: ${failure}`)
  const here = await mkdtemp(join(tmpdir(), "pi-lab-server-download-"))
  const downloadAndCopy = async (): Promise<void> => {
    for (const name of names) {
      await downloadHere(`${release.url}/${name}`, join(here, name), (sentBytes, totalBytes) => {
        if (name === tarball) onProgress({ step: "downloading", sentBytes, totalBytes })
      }).catch((error: Error) => {
        throw new Error(
          `${host} could not download the PI Lab server (${failure}), and neither could this Mac: ${error.message}`,
        )
      })
    }
    const files: ServerBundleFiles = {
      tarball: join(here, tarball),
      sha256File: join(here, `${tarball}.sha256`),
      installer: release.installer,
      version: release.version,
    }
    await installServerBundle(access, host, files, onProgress)
  }
  await downloadAndCopy().finally(() => rm(here, { recursive: true, force: true }))
}
