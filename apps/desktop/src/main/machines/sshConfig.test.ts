import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, onTestFinished, test } from "vitest"
import { readSshConfigHosts, sshHostsToAdd } from "./sshConfig"

test("lists the Host names of an ssh config, without patterns, in file order", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-lab-ssh-config-"))
  writeFileSync(
    join(dir, "config"),
    [
      "# my hosts",
      "Host lab-server lab-gpu",
      "  HostName 10.0.0.5",
      "  User me",
      "host   cluster",
      "Host=tripper2",
      'Host "quoted-box"',
      "Host *",
      "  ServerAliveInterval 30",
      "Host *.example.org !bad lab-? web",
      "Match host foo",
      "Host lab-server",
      "",
    ].join("\n"),
  )
  expect(readSshConfigHosts(join(dir, "config"))).toEqual([
    "lab-server",
    "lab-gpu",
    "cluster",
    "tripper2",
    "quoted-box",
    "web",
  ])
})

test("follows Include lines (relative to the config's folder, globs, absolute paths) without looping", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-lab-ssh-config-"))
  const other = mkdtempSync(join(tmpdir(), "pi-lab-ssh-other-"))
  mkdirSync(join(dir, "config.d"))
  writeFileSync(join(dir, "config.d", "a.conf"), "Host from-a\n")
  writeFileSync(join(dir, "config.d", "b.conf"), "Host from-b\nInclude ../config\n")
  writeFileSync(join(other, "extra"), "Host from-other\n")
  writeFileSync(
    join(dir, "config"),
    `Include config.d/*\nInclude ${join(other, "extra")} missing-file\nHost main-host\n`,
  )
  expect(readSshConfigHosts(join(dir, "config"))).toEqual([
    "from-a",
    "from-b",
    "from-other",
    "main-host",
  ])
})

test("a missing ssh config gives no hosts", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-lab-ssh-config-"))
  expect(readSshConfigHosts(join(dir, "config"))).toEqual([])
})

test("an unreadable Include file is skipped; the other hosts are still listed", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-lab-ssh-config-"))
  writeFileSync(join(dir, "locked"), "Host locked-host\n")
  chmodSync(join(dir, "locked"), 0o000)
  writeFileSync(join(dir, "config"), "Include locked\nHost main-host\n")
  expect(readSshConfigHosts(join(dir, "config"))).toEqual(["main-host"])
})

test("a trailing # comment on a Host line is not read as host names", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-lab-ssh-config-"))
  writeFileSync(join(dir, "config"), "Host a b # my boxes\nHost c#d\n")
  expect(readSshConfigHosts(join(dir, "config"))).toEqual(["a", "b", "c#d"])
})

test("a host that is an added machine under another name is not offered again", () => {
  const dir = mkdtempSync(join(tmpdir(), "ssh-config-"))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const config = join(dir, "config")
  writeFileSync(
    config,
    "Host gpu-box gpu-alias\n  HostName 10.0.0.5\nHost container\n  HostName 10.0.0.5\n  Port 2222\nHost other\n  HostName 10.0.0.6\n",
  )
  expect(sshHostsToAdd(config, ["researcher@10.0.0.5"])).toEqual(["container", "other"])
  expect(sshHostsToAdd(config, ["gpu-alias"])).toEqual(["container", "other"])
  expect(sshHostsToAdd(config, [])).toEqual(["gpu-box", "gpu-alias", "container", "other"])
})
