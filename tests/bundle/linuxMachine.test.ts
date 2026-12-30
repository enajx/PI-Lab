import { randomBytes } from "node:crypto"
import { createReadStream, existsSync, mkdirSync } from "node:fs"
import { rm } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { MachineConnections } from "../../apps/desktop/src/main/machines/machineConnections"
import {
  connectRemoteServer,
  LINUX_HOST,
  remote,
  remoteOk,
  reversePort,
} from "../support/linuxHost"
import {
  type BuiltBundle,
  buildLinuxBundle,
  INSTALLER,
  repackBundle,
  tempDir,
} from "./bundleFixture"

/**
 * "Add machine" and the update over SSH for a real Linux machine (see
 * tests/support/linuxHost.ts): the app's MachineConnections, driven from vitest
 * without Electron. A web server on this Mac stands in for the GitHub release.
 */
describe.skipIf(LINUX_HOST === null)("a Linux machine added from the app", () => {
  const host = LINUX_HOST ?? ""
  const id = randomBytes(3).toString("hex")
  const service = `pi-lab-test-${id}`
  const dir = `/tmp/plt-${id}`
  const data = `${dir}/d`
  let root: string
  let v1: BuiltBundle
  let v2: BuiltBundle
  let web: Server
  let lingerBefore: string | null = null

  beforeAll(async () => {
    root = await tempDir("pi-lm-")
    mkdirSync(join(root, "profile"))
    v1 = buildLinuxBundle("0.0.1-linuxadd", root)
    v2 = repackBundle(v1, "0.0.2-linuxadd", `${v1.build.slice(0, 15)}x`, root, null)
    lingerBefore = await remoteOk(host, "loginctl show-user $(id -un) -p Linger --value")
    await remoteOk(host, `mkdir -m 700 ${dir}`)
    // As in a real install, a stopped server leaves the terminals running (test mode ends them).
    await remoteOk(
      host,
      `mkdir -p ~/.config/systemd/user/${service}.service.d && printf '[Service]\\nEnvironment=PI_LAB_TEST_RETAIN_DAEMON=1\\n' > ~/.config/systemd/user/${service}.service.d/test.conf`,
    )
    web = createServer((request, response) => {
      const file = [v1.tarball, v2.tarball]
        .flatMap((tarball) => [tarball, `${tarball}.sha256`])
        .find((path) => request.url === `/${path.split("/").at(-1)}`)
      if (file === undefined || !existsSync(file)) return response.writeHead(404).end()
      return createReadStream(file).pipe(response)
    })
    await new Promise<void>((resolve) => web.listen(0, "127.0.0.1", resolve))
  })

  afterAll(async () => {
    web?.close()
    await remote(
      host,
      `export XDG_RUNTIME_DIR=/run/user/$(id -u)
       systemctl --user disable --now ${service}.service
       rm -rf ~/.config/systemd/user/${service}.service ~/.config/systemd/user/${service}.service.d; systemctl --user daemon-reload
       pkill -KILL -f ^${dir}/; rm -rf ${dir}
       ${lingerBefore === "no" ? "loginctl --no-ask-password disable-linger" : ""}`,
      null,
    )
    await rm(root, { recursive: true, force: true })
  })

  /** The app at `bundle`'s version, whose release is served on `port` of 127.0.0.1. */
  function app(bundle: BuiltBundle, port: number): MachineConnections {
    return new MachineConnections({
      profileDir: join(root, "profile"),
      access: {
        sshPath: "/usr/bin/ssh",
        extraSshArgs: [],
        dataDir: data,
        serverPrefix: `${dir}/p`,
        appPath: `${dir}/no-app`,
        enrollCommand: "false",
        installArgs: ["--label", service],
        installEnv: { PI_LAB_TEST_MODE: "1", PI_LAB_TEST_SKILLS_HOME: `${dir}/skills` },
      },
      deviceName: "PI Lab on the test Mac",
      localMachineId: async () => "not-this-machine",
      bundle: () => null,
      release: { version: bundle.version, url: `http://127.0.0.1:${port}`, installer: INSTALLER },
      log: () => undefined,
    })
  }

  const webPort = () => (web.address() as AddressInfo).port
  let shell: string

  it("adds the machine; without internet there, this Mac downloads and copies the server", async () => {
    const mac = app(v1, webPort())
    const steps = new Set<string>()
    const added = await mac.add(
      { sshHost: host, name: "Linux", installOnLoginNode: false },
      (progress) => steps.add(progress.step),
    )
    expect(added.state, added.error ?? "").toBe("connected")
    expect(added).toMatchObject({ version: v1.version, startAtBootCommand: null })
    expect([...steps]).toEqual(["connecting", "downloading", "copying", "installing", "enrolling"])

    // A terminal keeps running after the app closed and no ssh session is left.
    const server = await connectRemoteServer(host, data, join(root, "client"))
    const { sessionId } = await server.client.terminal.spawn.mutate({
      cwd: dir,
      cols: 80,
      rows: 24,
    })
    await server.client.terminal.write.mutate({
      sessionId,
      data: `echo $$ > ${dir}/shell.pid; while :; do date +%s > ${dir}/tick; sleep 1; done\r`,
    })
    await expect
      .poll(async () => (await remote(host, `cat ${dir}/shell.pid`, null)).stdout.trim())
      .toMatch(/^\d+$/)
    shell = await remoteOk(host, `cat ${dir}/shell.pid`)
    server.close()
    await mac.close()
    const before = Number(await remoteOk(host, `cat ${dir}/tick`))
    await new Promise((resolve) => setTimeout(resolve, 15_000))
    expect(Number(await remoteOk(host, `cat ${dir}/tick`))).toBeGreaterThan(before + 10)
  })

  it("shows the command to run when the machine will not start the server at boot", async () => {
    const mac = app(v1, webPort())
    mac.start()
    await expect.poll(() => mac.list()[0]?.state, { timeout: 30_000 }).toBe("connected")
    const { machineId } = mac.list()[0] ?? { machineId: "" }
    // While lingering is off, the machine ends the user's programs with the last ssh session.
    const session = await connectRemoteServer(host, data, join(root, "client"))
    await remoteOk(host, "loginctl --no-ask-password disable-linger")
    await mac.reconnect(machineId)
    expect(mac.list()[0]?.startAtBootCommand).toMatch(/^sudo loginctl enable-linger \S+$/)
    await remoteOk(host, "loginctl --no-ask-password enable-linger")
    await mac.reconnect(machineId)
    expect(mac.list()[0]?.startAtBootCommand).toBeNull()
    session.close()
    await mac.close()
    await remoteOk(host, `kill -0 ${shell}`)
  })

  it("updates over SSH: the machine downloads the new version, the terminal keeps running", async () => {
    const tunnel = await reversePort(host, webPort())
    const mac = app(v2, tunnel.port)
    const steps = new Set<string>()
    const sample = setInterval(() => {
      const step = mac.list()[0]?.updateProgress?.step
      if (step) steps.add(step)
    }, 20)
    mac.start()
    await expect
      .poll(() => mac.list()[0], { timeout: 120_000, interval: 250 })
      .toMatchObject({
        state: "connected",
        version: v2.version,
        updating: false,
        updateError: null,
      })
    clearInterval(sample)
    tunnel.close()
    expect([...steps]).toEqual(["downloading", "installing"])
    expect(mac.list()[0]?.updateAvailable).toBe(false)
    await remoteOk(host, `kill -0 ${shell}`)
    await mac.close()
  })
})
