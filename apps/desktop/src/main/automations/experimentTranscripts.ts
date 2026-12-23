import { createReadStream } from "node:fs"
import { readdir, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { join, relative, sep } from "node:path"
import { createInterface } from "node:readline"
import { createClaudeTranscriptParser } from "../chat/claudeTranscript"
import { createCodexTranscriptParser } from "../chat/codexTranscript"
import { asRecord, asString, jsonObject } from "../chat/events"

export interface Launch {
  cwd?: string
  machine: string
  job: string
  results: string
  id: string
}

/** A future chats.db implementation can return the same confirmed launches. */
export interface ExperimentHistory {
  launches(roots: string[], env: NodeJS.ProcessEnv): Promise<Launch[]>
}

/** Only infer an id paired with a successful launch, never a command quoted in a chat message. */
function launch(command: string, output: string): Launch | null {
  const host = command.match(/(?:^|\s)ssh\s+([\w.@-]+)\s/)?.[1]
  if (!host && /\bssh\b/.test(command)) return null
  const machine = host ?? "local"
  const slurm = /\bsbatch\b/.test(command) && output.match(/Submitted batch job (\d+)/)?.[1]
  const pid =
    /\b(?:train|experiment|run|fit)[\w.-]*\b/i.test(command) &&
    /echo\s+["']?\$!/.test(command) &&
    output.match(/^\s*(?:pid[=: ]+)?(\d+)\s*$/im)?.[1]
  const job = slurm ? `slurm:${slurm}` : pid ? `pid:${pid}` : null
  if (!job) return null
  const results = command.match(/--(?:results|output)(?:[-_]dir)?[= ]+["']?([\w./-]+)/)?.[1] ?? ""
  return { machine, job, results, id: `${machine}:${job}` }
}

function inProject(roots: string[], cwd: string) {
  return roots.some((root) => {
    const rel = relative(root, cwd)
    return rel !== ".." && !rel.startsWith(`..${sep}`)
  })
}

async function parse(path: string, claude: boolean, roots: string[]): Promise<Launch[]> {
  const parser = claude ? createClaudeTranscriptParser() : createCodexTranscriptParser()
  const stream = createReadStream(path, { encoding: "utf8" })
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  const calls = new Map<string, string>()
  const launches: Launch[] = []
  let directory: string | undefined
  try {
    for await (const line of lines) {
      if (!directory) {
        const row = jsonObject(line)
        const cwd = asString(claude ? row?.cwd : asRecord(row?.payload)?.cwd)
        if (!cwd) continue
        if (!inProject(roots, cwd)) break
        directory = cwd
      }
      for (const event of parser.parseLine(line)) {
        if (event.type === "tool-call" && /^(Bash|shell|exec_command)$/.test(event.name)) {
          const input = asRecord(event.input)
          const raw = input?.command ?? input?.cmd
          const cmd = Array.isArray(raw) ? raw.join(" ") : asString(raw)
          if (cmd) calls.set(event.id, cmd)
        }
        if (event.type === "tool-result" && !event.failed) {
          const cmd = calls.get(event.id)
          const found = cmd && launch(cmd, event.text)
          if (found) launches.push({ ...found, cwd: directory })
          calls.delete(event.id)
        }
      }
    }
  } finally {
    stream.destroy()
  }
  return launches
}

/** CLI sessions and PI Lab sessions both write to these provider-owned directories. */
const cache = new Map<string, { mtime: number; launches: Launch[] }>()
export const transcriptHistory: ExperimentHistory = {
  async launches(roots, env) {
    const result: Launch[] = []
    const test = process.env.PI_LAB_TEST_MODE === "1"
    const codex = env.CODEX_HOME ?? (!test && join(homedir(), ".codex"))
    const claude = env.CLAUDE_CONFIG_DIR ?? (!test && join(homedir(), ".claude"))
    for (const [base, isClaude] of [
      [codex && join(codex, "sessions"), false],
      [claude && join(claude, "projects"), true],
    ] as const) {
      if (!base) continue
      const entries = await readdir(base, { recursive: true, withFileTypes: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return []
          throw error
        },
      )
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue
        const path = join(entry.parentPath, entry.name)
        const key = JSON.stringify([roots, path])
        const mtime = (await stat(path)).mtimeMs
        let item = cache.get(key)
        if (!item || item.mtime !== mtime) {
          item = { mtime, launches: await parse(path, isClaude, roots) }
          cache.set(key, item)
        }
        result.push(...item.launches)
      }
    }
    return result
  },
}
