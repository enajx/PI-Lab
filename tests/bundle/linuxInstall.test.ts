import { randomBytes } from "node:crypto"
import { writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { connectRemoteServer, LINUX_HOST, remote, remoteOk } from "../support/linuxHost"
import {
  type BuiltBundle,
  buildBundle,
  buildLinuxBundle,
  INSTALLER,
  repackBundle,
  tempDir,
} from "./bundleFixture"

/**
 * install.sh on a real Linux machine (see tests/support/linuxHost.ts), as a
 * systemd user service with a test name. One server goes through the steps in
 * order: installed, restarted by systemd, updated, and rolled back, while one
 * terminal keeps running.
 */
describe.skipIf(LINUX_HOST === null)("install.sh on Linux", () => {
  const host = LINUX_HOST ?? ""
  const id = randomBytes(3).toString("hex")
  const service = `pi-lab-test-${id}`
  const dir = `/tmp/plt-${id}`
  const data = `${dir}/d`
  let root: string
  let v1: BuiltBundle
  let v2: BuiltBundle
  let broken: BuiltBundle
  let lingerBefore: string | null = null

  beforeAll(async () => {
    root = await tempDir("pi-li-")
    v1 = buildLinuxBundle("0.0.1-linuxinstall", root)
    v2 = repackBundle(v1, "0.0.2-linuxinstall", `${v1.build.slice(0, 15)}x`, root, null)
    broken = repackBundle(v1, "0.0.3-linuxinstall", `${v1.build.slice(0, 15)}y`, root, (bundle) =>
      writeFileSync(join(bundle, "app", "out", "main", "server.js"), "process.exit(1)\n"),
    )
    lingerBefore = await remoteOk(host, "loginctl show-user $(id -un) -p Linger --value")
    await remoteOk(host, `mkdir -m 700 ${dir}`)
    // As in a real install, a stopped server leaves the terminals running (test mode ends them).
    await remoteOk(
      host,
      `mkdir -p ~/.config/systemd/user/${service}.service.d && printf '[Service]\\nEnvironment=PI_LAB_TEST_RETAIN_DAEMON=1\\n' > ~/.config/systemd/user/${service}.service.d/test.conf`,
    )
    const files = [v1, v2, broken].flatMap(({ tarball }) => [tarball, `${tarball}.sha256`])
    await Promise.all([...files, INSTALLER].map((file) => send(file)))
  })

  afterAll(async () => {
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

  async function send(file: string): Promise<void> {
    const name = file.split("/").at(-1)
    const result = await remote(host, `cat > ${dir}/${name}`, file)
    if (result.code !== 0) throw new Error(result.stderr)
  }

  function install(bundle: BuiltBundle) {
    const name = bundle.tarball.split("/").at(-1)
    return remote(
      host,
      `PI_LAB_TEST_MODE=1 PI_LAB_INSTALL_START_TIMEOUT=20 /bin/sh ${dir}/install.sh --from-file ${dir}/${name} --prefix ${dir}/p --data-dir ${data} --label ${service}`,
      null,
    )
  }

  const systemctl = (args: string) =>
    remoteOk(host, `XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user ${args}`)

  async function helloVersion(): Promise<string> {
    const server = await connectRemoteServer(host, data, join(root, "client"))
    const hello = await server.client.server.hello.query()
    server.close()
    return hello.version
  }

  let shell: string

  it("installs the server as a user service that starts at boot, with a private data folder", async () => {
    const result = await install(v1)
    expect(result.code, result.stderr).toBe(0)
    expect(result.stderr).not.toContain("Ignoring unknown extended header")
    expect(JSON.parse(result.stdout)).toMatchObject({ version: v1.version, startsAtBoot: true })
    expect(await systemctl(`is-active ${service}`)).toBe("active")
    expect(await systemctl(`is-enabled ${service}`)).toBe("enabled")
    expect(await remoteOk(host, "loginctl show-user $(id -un) -p Linger --value")).toBe("yes")
    expect(await remoteOk(host, `stat -c %a ${data}`)).toBe("700")
    // An agent's process that runs out of memory must not stop the server.
    expect(await systemctl(`show -p OOMPolicy --value ${service}`)).toBe("continue")
    expect(await helloVersion()).toBe(v1.version)
  })

  it("starts a terminal, and systemd starts a crashed server again", async () => {
    const server = await connectRemoteServer(host, data, join(root, "client"))
    const { sessionId } = await server.client.terminal.spawn.mutate({
      cwd: dir,
      cols: 80,
      rows: 24,
    })
    await server.client.terminal.write.mutate({ sessionId, data: "echo $$ > shell.pid\r" })
    await expect
      .poll(async () => (await remote(host, `cat ${dir}/shell.pid`, null)).stdout.trim())
      .toMatch(/^\d+$/)
    shell = await remoteOk(host, `cat ${dir}/shell.pid`)
    server.close()
    await remoteOk(host, `kill -KILL ${server.pid}`)
    await expect
      .poll(() => remoteOk(host, `sed -n 's/.*"pid":\\([0-9]*\\).*/\\1/p' ${data}/server.json`), {
        timeout: 30_000,
      })
      .not.toBe(String(server.pid))
    expect(await helloVersion()).toBe(v1.version)
    await remoteOk(host, `kill -0 ${shell}`)
  })

  it("updates while the terminal keeps running", async () => {
    const result = await install(v2)
    expect(result.code, result.stderr).toBe(0)
    expect(await helloVersion()).toBe(v2.version)
    await remoteOk(host, `kill -0 ${shell}`)
  })

  it("goes back to the previous version when the new one does not start", async () => {
    const result = await install(broken)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain(`versions/${v2.version} runs again`)
    expect(await helloVersion()).toBe(v2.version)
    await remoteOk(host, `kill -0 ${shell}`)
  })

  it("refuses a macOS bundle", async () => {
    const mac = buildBundle("0.0.4-linuxinstall", root)
    await Promise.all([send(mac.tarball), send(`${mac.tarball}.sha256`)])
    const result = await install(mac)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("the bundle is for darwin-")
    expect(await helloVersion()).toBe(v2.version)
  })
})
