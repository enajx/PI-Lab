// Stand-in for Claude Code or Codex in E2E tests. Never the real agent, no provider, no key used.
//
// Usage: node providerEnvStandIn.cjs <name> [agent arguments...]
//
// Appends one JSON line per launch to $STAND_IN_LOG: the name, the argv and the
// provider variables PI Lab sets or removes (ANTHROPIC_*, CLAUDE_CODE_SUBAGENT_MODEL,
// OPENAI_*, CODEX_API_KEY, PI_LAB_PROVIDER_API_KEY). Then prints a line and
// stays alive like an interactive agent.

const { appendFileSync } = require("node:fs")

const [name, ...argv] = process.argv.slice(2)
const pattern =
  /^(ANTHROPIC_|CLAUDE_CODE_SUBAGENT_MODEL$|OPENAI_|CODEX_API_KEY$|PI_LAB_PROVIDER_API_KEY$)/
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => pattern.test(key)))
appendFileSync(process.env.STAND_IN_LOG, `${JSON.stringify({ name, argv, env })}\n`)
process.stdout.write(`${name} stand-in ready\n`)
setInterval(() => {}, 1000)
