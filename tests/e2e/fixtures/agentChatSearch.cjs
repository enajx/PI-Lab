// Stand-in CLI for launch checks. Keep its test-only credentials in the temporary profile.
const { readFileSync, renameSync, writeFileSync } = require("node:fs")
const [result, agent, ...args] = process.argv.slice(2)
const { PI_LAB_CHAT_TOKEN, OPENCODE_CONFIG_CONTENT } = process.env
let token = PI_LAB_CHAT_TOKEN ?? null
let url = null
let privateConfig = false
if (agent === "claude-code" && args.includes("--mcp-config")) {
  const value = args[args.indexOf("--mcp-config") + 1]
  const server = JSON.parse(value.startsWith("{") ? value : readFileSync(value, "utf8")).mcpServers
    .pi_lab
  privateConfig =
    !value.startsWith("{") &&
    !(require("node:fs").statSync(value).mode & 0o077) &&
    !JSON.stringify(server).includes(token)
  if (server.headers.Authorization.replace(`\${PI_LAB_CHAT_TOKEN}`, token) === `Bearer ${token}`)
    url = server.url
}
if (agent === "codex") {
  const config = args.find((value) => value.startsWith("mcp_servers.pi_lab="))
  if (config?.includes("PI_LAB_CHAT_TOKEN")) url = config.match(/url\s*=\s*"([^"]*)"/)?.[1] ?? null
}
if (agent === "opencode") {
  const config = JSON.parse(OPENCODE_CONFIG_CONTENT)
  const server = config.mcp?.servers?.pi_lab
  if (server?.headers.Authorization.replace("{env:PI_LAB_CHAT_TOKEN}", token) === `Bearer ${token}`)
    url = server.url
}
if (agent === "gemini" && args.includes("--settings")) {
  const file = args[args.indexOf("--settings") + 1]
  privateConfig =
    !file.startsWith("{") &&
    !(require("node:fs").statSync(file).mode & 0o077) &&
    JSON.parse(readFileSync(file, "utf8")).trustedWorkspaces.includes(process.cwd())
}
if (agent === "gemini" && args.includes("--no-server")) {
  const dir =
    args.find((a) => a.startsWith("--gemini_dir="))?.slice("--gemini_dir=".length) ??
    args[args.indexOf("--gemini_dir") + 1]
  const file = `${dir}/config/mcp_config.json`
  const server = JSON.parse(readFileSync(file, "utf8")).mcpServers.pi_lab
  url = server.url ?? server.serverUrl
  token = server.headers.Authorization.slice(7)
}
const inArgs = !!token && args.some((arg) => arg.includes(token))
writeFileSync(`${result}.tmp`, JSON.stringify({ token, url, inArgs, privateConfig }), {
  mode: 0o600,
})
renameSync(`${result}.tmp`, result)
process.stdin.resume()
