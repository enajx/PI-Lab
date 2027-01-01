import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import {
  installManagedHooks,
  managedHooksStatus,
  removeManagedHooks,
  repairMovedApprovals,
} from "./managedHooks"

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "hook-test-"))
  vi.stubEnv("CODEX_HOME", home)
  vi.stubEnv("CLAUDE_CONFIG_DIR", home)
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

const other = { hooks: [{ type: "command", command: "echo other" }] }
test("Codex preserves other hooks and approvals, and repairs its own moved approval", () => {
  const { file } = managedHooksStatus("codex", process.env)
  const config = join(home, "config.toml")
  const original = '# keep me\n[hooks.state."other:stop:0:0"]\ntrusted_hash = "original"\n'
  writeFileSync(config, original)
  writeFileSync(file, JSON.stringify({ hooks: { Stop: [other] } }))
  expect(installManagedHooks("codex", process.env).installed).toBe(true)
  expect(readFileSync(config, "utf8")).toContain(`${realpathSync(file)}:stop:1:0`)
  const data = JSON.parse(readFileSync(file, "utf8"))
  expect(data.hooks.Stop[0]).toEqual(other)
  data.hooks.Stop.unshift(other)
  writeFileSync(file, JSON.stringify(data))
  expect(managedHooksStatus("codex", process.env).installed).toBe(false)
  installManagedHooks("codex", process.env)
  expect(readFileSync(config, "utf8")).toContain(`${realpathSync(file)}:stop:2:0`)
  expect(readFileSync(config, "utf8")).not.toContain(`${realpathSync(file)}:stop:1:0`)
  expect(removeManagedHooks("codex", process.env).installed).toBe(false)
  expect(readFileSync(config, "utf8")).toBe(original)
  expect(JSON.parse(readFileSync(file, "utf8")).hooks.Stop).toEqual([other, other])
})

test("Claude installs once through a symlink and removes only its entries", () => {
  const { file } = managedHooksStatus("claude-code", process.env)
  const target = join(home, "dotfile")
  const settings = { model: "example", hooks: { Stop: [other] } }
  writeFileSync(target, JSON.stringify(settings))
  symlinkSync(target, file)
  installManagedHooks("claude-code", process.env)
  expect(installManagedHooks("claude-code", process.env).installed).toBe(true)
  expect(JSON.parse(readFileSync(target, "utf8")).hooks.Stop).toHaveLength(2)
  removeManagedHooks("claude-code", process.env)
  expect(lstatSync(file).isSymbolicLink()).toBe(true)
  expect(JSON.parse(readFileSync(target, "utf8"))).toEqual(settings)
})

test("disabled Codex hooks stay disabled and invalid settings stay intact", () => {
  const config = join(home, "config.toml")
  writeFileSync(config, "[features]\nhooks = false\n")
  expect(managedHooksStatus("codex", process.env).disabled).toBe(true)
  expect(() => installManagedHooks("codex", process.env)).toThrow(/disabled/)
  const { file } = managedHooksStatus("claude-code", process.env)
  writeFileSync(file, '{"hooks":null}')
  expect(() => installManagedHooks("claude-code", process.env)).toThrow()
  expect(readFileSync(file, "utf8")).toBe('{"hooks":null}')
})

test("removing PI Lab keeps later Codex approvals at the same index", () => {
  const { file } = installManagedHooks("codex", process.env)
  const data = JSON.parse(readFileSync(file, "utf8"))
  data.hooks.Stop.push(other)
  writeFileSync(file, JSON.stringify(data))
  removeManagedHooks("codex", process.env)
  expect(JSON.parse(readFileSync(file, "utf8")).hooks.Stop).toEqual([{ hooks: [] }, other])
})

test("launch repairs only moved approvals, respecting removal, edits and disabled hooks", async () => {
  const { file } = installManagedHooks("codex", process.env)
  const config = join(home, "config.toml")
  const data = JSON.parse(readFileSync(file, "utf8"))
  data.hooks.Stop.unshift(other)
  data.hooks.SessionStart.unshift(other)
  data.hooks.Interrupt[0].hooks[0].command = "echo modified"
  data.hooks.Interrupt.unshift(other)
  delete data.hooks.PreToolUse
  const json = JSON.stringify(data)
  writeFileSync(file, json)
  const revoked = readFileSync(config, "utf8").replace(
    /^.*:session_start:0:0.*\ntrusted_hash = .*\n/m,
    "",
  )
  const disabled = `${revoked}[features]\nhooks = false\n`
  writeFileSync(config, disabled)
  await repairMovedApprovals(process.env)
  expect(readFileSync(config, "utf8")).toBe(disabled)
  writeFileSync(config, revoked)
  await repairMovedApprovals(process.env)
  expect(readFileSync(config, "utf8")).toBe(revoked.replace(":stop:0:0", ":stop:1:0"))
  expect(readFileSync(file, "utf8")).toBe(json)
})
