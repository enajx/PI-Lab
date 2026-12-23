import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { join, resolve } from "node:path"
import { asRecord, jsonObject } from "./events"

/** Keep the agent's data in its normal home. Removing the launch folder removes only the links. */
function linkEntries(source: string, destination: string, except: string): void {
  if (!existsSync(source)) return
  for (const name of readdirSync(source)) {
    if (name !== except) symlinkSync(resolve(source, name), join(destination, name))
  }
}

/**
 * agy 1.6.2 accepts neither MCP servers in --settings nor environment variables
 * in HTTP headers. Give just this process a private MCP file under its hook
 * folder. --no-server prevents another terminal from sharing its token.
 */
export function agyChatSearchArgs(
  hookDir: string,
  home: string,
  url: string,
  token: string,
): string[] {
  const config = join(home, "config")
  const file = join(config, "mcp_config.json")
  const current: Record<string, unknown> | null = existsSync(file)
    ? jsonObject(readFileSync(file, "utf8"))
    : {}
  const servers = current?.mcpServers === undefined ? {} : asRecord(current.mcpServers)
  if (!current || !servers)
    throw new Error("PI Lab cannot read agy's mcp_config.json. Check the MCP server settings.")
  if (Object.hasOwn(servers, "pi_lab"))
    throw new Error('An MCP server named "pi_lab" already exists in agy\'s mcp_config.json.')

  const profile = resolve(hookDir, "agy")
  const privateConfig = join(profile, "config")
  mkdirSync(profile, { mode: 0o700 })
  mkdirSync(privateConfig, { mode: 0o700 })
  // A first launch must also keep its conversations and account state after exit.
  mkdirSync(join(home, "antigravity-cli"), { recursive: true, mode: 0o700 })
  linkEntries(home, profile, "config")
  linkEntries(config, privateConfig, "mcp_config.json")
  const pi_lab = { url, headers: { Authorization: `Bearer ${token}` } }
  writeFileSync(
    join(privateConfig, "mcp_config.json"),
    JSON.stringify({ ...current, mcpServers: { ...servers, pi_lab } }),
    { mode: 0o600, flag: "wx" },
  )
  return ["--no-server", "--gemini_dir", profile]
}
