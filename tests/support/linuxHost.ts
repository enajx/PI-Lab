import { type ChildProcess, spawn } from "node:child_process"
import { createReadStream, mkdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { join } from "node:path"
import { connectServer } from "../e2e/fixtures/serverClient"

/**
 * A real Linux machine reached over ssh, for the tests that need systemd. Set
 * PI_LAB_TEST_LINUX_HOST to a Host of ~/.ssh/config (x86-64, noninteractive
 * login). The tests use a new folder in /tmp and a service name of their own
 * there, never `~/.pi-lab` or the real service.
 */
export const LINUX_HOST = process.env.PI_LAB_TEST_LINUX_HOST ?? null

const SSH_ARGS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"]

export interface RemoteResult {
  code: number
  stdout: string
  stderr: string
}

/** Run a POSIX shell `script` on `host`; `file` goes to its stdin. */
export function remote(host: string, script: string, file: string | null): Promise<RemoteResult> {
  return new Promise((resolve, reject) => {
    const quoted = `'${script.replaceAll("'", `'\\''`)}'`
    const child = spawn("/usr/bin/ssh", [...SSH_ARGS, host, `/bin/sh -c ${quoted}`], {
      stdio: [file === null ? "ignore" : "pipe", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    if (file !== null && child.stdin) createReadStream(file).pipe(child.stdin)
    child.once("error", reject)
    child.once("close", (code) => resolve({ code: code ?? 1, stdout, stderr }))
  })
}

/** Like {@link remote}, and throws when the script fails; resolves with trimmed stdout. */
export async function remoteOk(host: string, script: string): Promise<string> {
  const result = await remote(host, script, null)
  if (result.code !== 0) throw new Error(`${host}: ${script}\n${result.stderr}`)
  return result.stdout.trim()
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (address === null || typeof address === "string") return reject(new Error("no port"))
      server.close(() => resolve(address.port))
    })
  })
}

/**
 * Connect a test client to the server that serves `dataDir` on `host`, through
 * an ssh tunnel. `localDir` gets a copy of its server.json (with the local
 * port) and token. `close` ends the client and the tunnel.
 */
export async function connectRemoteServer(host: string, dataDir: string, localDir: string) {
  const discovery = JSON.parse(await remoteOk(host, `cat ${dataDir}/server.json`)) as {
    port: number
    pid: number
  }
  const port = await freePort()
  const tunnel: ChildProcess = spawn(
    "/usr/bin/ssh",
    [
      ...SSH_ARGS,
      "-o",
      "ExitOnForwardFailure=yes",
      "-L",
      `127.0.0.1:${port}:127.0.0.1:${discovery.port}`,
      host,
      "echo ready; exec cat >/dev/null",
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  )
  await new Promise<void>((resolve, reject) => {
    tunnel.stdout?.once("data", () => resolve())
    tunnel.once("exit", (code) => reject(new Error(`the ssh tunnel ended with ${code}`)))
  })
  mkdirSync(localDir, { recursive: true })
  writeFileSync(join(localDir, "server.json"), JSON.stringify({ ...discovery, port }))
  writeFileSync(
    join(localDir, "server-token"),
    await remoteOk(host, `cat ${dataDir}/server-token`),
    { mode: 0o600 },
  )
  const connection = connectServer(localDir)
  return {
    client: connection.client,
    pid: discovery.pid,
    close: () => {
      connection.close()
      tunnel.kill()
    },
  }
}

/** Make `port` of this Mac's 127.0.0.1 reachable on `host` (`ssh -R`); resolves with the port there. */
export async function reversePort(
  host: string,
  port: number,
): Promise<{ port: number; close: () => void }> {
  const tunnel = spawn(
    "/usr/bin/ssh",
    [...SSH_ARGS, "-o", "ExitOnForwardFailure=yes", "-N", "-R", `0:127.0.0.1:${port}`, host],
    { stdio: ["ignore", "ignore", "pipe"] },
  )
  // ssh reports the port the host chose: "Allocated port 12345 for remote forward to ...".
  const allocated = await new Promise<number>((resolve, reject) => {
    let output = ""
    tunnel.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString()
      const found = output.match(/Allocated port (\d+)/)
      if (found) resolve(Number(found[1]))
    })
    tunnel.once("exit", (code) => reject(new Error(`ssh -R ended with ${code}: ${output}`)))
  })
  return { port: allocated, close: () => tunnel.kill() }
}

/** The command that puts lingering back to `before` (`yes` or `no`); null: it was not read, so nothing changed. */
export function restoreLinger(before: string | null): string {
  if (before === null) return ""
  return `loginctl --no-ask-password ${before === "yes" ? "enable" : "disable"}-linger`
}
