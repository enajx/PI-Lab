import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"
import { agyChatSearchArgs } from "./agyChatSearch"
import { agyTranscriptPath } from "./agyHooks"

let root: string
let home: string
let hooks: string
let profile: string
const url = "http://127.0.0.1:1234/mcp"
const token = "synthetic-launch-token"

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agy-chat-search-"))
  home = join(root, "original")
  hooks = join(root, "launch")
  profile = join(hooks, "agy")
  mkdirSync(hooks, { mode: 0o700 })
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

test("agy chat search shares settings, hooks and skills and keeps the MCP change private to the launch", () => {
  const config = join(home, "config")
  const cli = join(home, "antigravity-cli")
  mkdirSync(join(config, "skills"), { recursive: true })
  mkdirSync(cli)
  writeFileSync(join(config, "skills", "example"), "example skill")
  writeFileSync(join(config, "hooks.json"), '{"fixture":{}}')
  writeFileSync(join(cli, "settings.json"), '{"trustedWorkspaces":[]}')
  const existing = {
    mcpServers: { local: { command: "example", args: ["--example"] } },
    extra: "preserve",
  }
  const original = join(root, "linked.json")
  writeFileSync(original, JSON.stringify(existing))
  symlinkSync(original, join(config, "mcp_config.json"))
  expect(agyChatSearchArgs(hooks, home, url, token)).toEqual([
    "--no-server",
    "--gemini_dir",
    profile,
  ])
  const file = join(profile, "config", "mcp_config.json")
  expect(statSync(profile).mode & 0o777).toBe(0o700)
  expect(statSync(join(profile, "config")).mode & 0o777).toBe(0o700)
  expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
    ...existing,
    mcpServers: {
      ...existing.mcpServers,
      pi_lab: { url, headers: { Authorization: `Bearer ${token}` } },
    },
  })
  const shared = ["config/hooks.json", "config/skills/example", "antigravity-cli/settings.json"]
  for (const path of shared)
    expect(realpathSync(join(profile, path))).toBe(realpathSync(join(home, path)))
  rmSync(hooks, { recursive: true })
  expect(readFileSync(join(config, "mcp_config.json"), "utf8")).toBe(JSON.stringify(existing))
  for (const path of shared) expect(existsSync(join(home, path))).toBe(true)
})

test("agy chat search keeps a first launch's conversation and app data after terminal cleanup", () => {
  agyChatSearchArgs(hooks, home, url, token)
  const path = agyTranscriptPath(profile, "first")
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, "synthetic transcript")
  writeFileSync(join(profile, "antigravity-cli", "session-state"), "state")
  rmSync(hooks, { recursive: true })
  expect(readFileSync(agyTranscriptPath(home, "first"), "utf8")).toBe("synthetic transcript")
  expect(readFileSync(join(home, "antigravity-cli", "session-state"), "utf8")).toBe("state")
  expect(existsSync(join(home, "config", "mcp_config.json"))).toBe(false)
})

test.each([
  '{"mcpServers":{"pi_lab":{"command":"existing"}}}',
  '{"mcpServers":[]}',
  "{invalid",
])("agy chat search rejects a conflicting or unreadable MCP file without overwriting it (%s)", (text) => {
  const config = join(home, "config")
  mkdirSync(config, { recursive: true })
  const file = join(config, "mcp_config.json")
  writeFileSync(file, text)
  expect(() => agyChatSearchArgs(hooks, home, url, token)).toThrow(/mcp_config.json/)
  expect(readFileSync(file, "utf8")).toBe(text)
})
