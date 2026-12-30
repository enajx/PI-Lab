import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"
import { ClusterLoginNodeError, MachineConnections } from "./machineConnections"
import type { InstallProgress } from "./remoteShell"

/**
 * "Add machine" for a Linux machine, up to the enrolled device. Stand-ins: ssh
 * runs each command on this Mac and answers the probe with `probe`; the
 * installer and the server it installs are small scripts; the GitHub release is
 * a local web server. tests/bundle/linuxInstall.test.ts covers a real machine.
 */

const VERSION = "0.9.0"
const TARBALL = `pi-lab-server-${VERSION}-linux-x64.tar.gz`
const UBUNTU = {
  system: "Linux",
  arch: "x86_64",
  glibc: "2.35",
  systemd: "works",
  slurm: "no",
  server: "none",
  app: "no",
}

let root: string
let web: Server
let requests: string[]
let releaseFiles: Record<string, string>

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "pi-lab-linux-machine-"))
  mkdirSync(join(root, "bin"))
  mkdirSync(join(root, "profile"))
  requests = []
  releaseFiles = { [TARBALL]: "the bundle", [`${TARBALL}.sha256`]: "its sum" }
  web = createServer((request, response) => {
    const name = (request.url ?? "").replace(`/v${VERSION}/`, "")
    requests.push(name)
    const body = releaseFiles[name]
    response.writeHead(body === undefined ? 404 : 200).end(body)
  })
  await new Promise<void>((resolve) => web.listen(0, "127.0.0.1", resolve))
})

afterEach(() => {
  web.close()
  rmSync(root, { recursive: true, force: true })
})

function script(path: string, text: string): string {
  writeFileSync(path, `#!/bin/sh\n${text}\n`)
  chmodSync(path, 0o755)
  return path
}

/** The app's machine connections with the stand-ins; `probe` is what the machine answers. */
function connections(probe: Record<string, string>): MachineConnections {
  writeFileSync(
    join(root, "probe"),
    Object.entries(probe)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(""),
  )
  const ssh = script(
    join(root, "ssh"),
    [
      'for command in "$@"; do [ "$command" != -G ] || exit 0; done',
      `echo "$command" >> '${root}/commands'`,
      `case "$command" in *"uname -s"*) cat '${root}/probe'; exit 0 ;; esac`,
      `PATH='${root}/bin':$PATH exec /bin/sh -c "$command"`,
    ].join("\n"),
  )
  writeFileSync(
    join(root, "enrolled"),
    JSON.stringify({ machineId: "linux-1", deviceId: "device-1", token: "token-1" }),
  )
  const installer = script(
    join(root, "install.sh"),
    [
      // --from-file <bundle> --prefix <dir>
      `cat "$2" "$2.sha256" > '${root}/installed'`,
      'mkdir -p "$4/current/bin"',
      `printf '#!/bin/sh\\ncat %s\\n' '${root}/enrolled' > "$4/current/bin/pi-lab-server"`,
      'chmod +x "$4/current/bin/pi-lab-server"',
      `echo '{"version":"${VERSION}"}'`,
    ].join("\n"),
  )
  return new MachineConnections({
    profileDir: join(root, "profile"),
    access: {
      sshPath: ssh,
      extraSshArgs: [],
      dataDir: join(root, "data"),
      serverPrefix: join(root, "prefix"),
      appPath: join(root, "no-app"),
      enrollCommand: "false",
      installArgs: [],
      installEnv: {},
    },
    deviceName: "PI Lab on test",
    localMachineId: async () => "local-machine",
    bundle: () => null,
    release: {
      version: VERSION,
      url: `http://127.0.0.1:${(web.address() as AddressInfo).port}/v${VERSION}`,
      installer,
    },
    log: () => undefined,
  })
}

const add = (
  machines: MachineConnections,
  installOnLoginNode: boolean,
  onProgress: (progress: InstallProgress) => void,
) => machines.add({ sshHost: "gpu", name: "Gpu", installOnLoginNode }, onProgress)

/** Only the probe ran on the machine. */
const onlyProbed = () =>
  readFileSync(join(root, "commands"), "utf8").match(/mktemp|curl|cat >/) === null

test.each([
  ["an ARM processor", { arch: "aarch64" }, /aarch64.*x86-64/],
  ["an old glibc", { glibc: "2.31" }, /glibc 2\.31.*2\.34/],
  ["no glibc (Alpine)", { glibc: "" }, /glibc 2\.34/],
  ["no systemd", { systemd: "none" }, /does not run systemd/],
  ["no systemd user services", { systemd: "no-user-services" }, /user services.*do not work/],
  ["another system", { system: "FreeBSD" }, /FreeBSD.*macOS and Linux/],
])("refuses a machine with %s before copying anything", async (_name, change, message) => {
  const machines = connections({ ...UBUNTU, ...change })
  await expect(add(machines, true, () => undefined)).rejects.toThrow(message)
  expect(onlyProbed()).toBe(true)
})

test("the machine downloads the server from the release, then this app is enrolled", async () => {
  const machines = connections(UBUNTU)
  const steps = new Set<string>()
  const added = await add(machines, false, (progress) => steps.add(progress.step))
  expect([...steps]).toEqual(["connecting", "downloading", "installing", "enrolling"])
  expect(added.machineId).toBe("linux-1")
  expect(readFileSync(join(root, "installed"), "utf8")).toBe("the bundleits sum")
  expect(requests).toEqual([TARBALL, `${TARBALL}.sha256`])
})

test("a machine that cannot reach the release gets the server from this Mac", async () => {
  const machines = connections(UBUNTU)
  script(join(root, "bin", "curl"), "echo 'curl: (6) Could not resolve host' >&2; exit 6")
  const steps = new Set<string>()
  await add(machines, false, (progress) => steps.add(progress.step))
  expect([...steps]).toEqual(["connecting", "downloading", "copying", "installing", "enrolling"])
  expect(readFileSync(join(root, "installed"), "utf8")).toBe("the bundleits sum")
})

test("says why when neither the machine nor this Mac can download the server", async () => {
  const machines = connections(UBUNTU)
  releaseFiles = {}
  await expect(add(machines, false, () => undefined)).rejects.toThrow(/gpu.*404.*this Mac.*404/s)
  expect(machines.list()).toEqual([])
  expect(existsSync(join(root, "installed"))).toBe(false)
})

test("a cluster login node is refused first, and installed when the user says so", async () => {
  const machines = connections({ ...UBUNTU, slurm: "yes" })
  await expect(add(machines, false, () => undefined)).rejects.toBeInstanceOf(ClusterLoginNodeError)
  expect(onlyProbed()).toBe(true)
  expect((await add(machines, true, () => undefined)).machineId).toBe("linux-1")
})

test("an unsupported login node is still offered for experiments, with the reason", async () => {
  const machines = connections({ ...UBUNTU, glibc: "2.28", slurm: "yes" })
  await expect(add(machines, false, () => undefined)).rejects.toMatchObject({
    name: "ClusterLoginNodeError",
    unsupported: expect.stringContaining("glibc 2.28"),
  })
  await expect(add(machines, true, () => undefined)).rejects.toThrow(/cannot run on gpu.*2\.28/)
  expect(onlyProbed()).toBe(true)
})
