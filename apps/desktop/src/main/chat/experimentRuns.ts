import { basename } from "node:path"
import { gunzipSync } from "node:zlib"
import { chatSearchQuery } from "@pi-lab/local-db"
import type Database from "better-sqlite3"
import { asRecord } from "./events"

/** Accept literal shell arguments, including quoted values. Skip scripts and conditionals. */
function words(command: string): string[] {
  const args: string[] = []
  let quote = ""
  let word = ""
  const line = command.trim().replace(/^cd\s+[\w~./-]+\s+&&\s+/, "")
  if (/[\r\n\x60$\\]/.test(line)) return []
  for (const c of line) {
    if (quote) {
      if (c === quote) quote = ""
      else word += c
    } else if (c === '"' || c === "'") quote = c
    else if (/\s/.test(c)) {
      if (word) args.push(word)
      word = ""
    } else if ("#;&|<>()".includes(c)) return []
    else word += c
  }
  if (quote) return []
  if (word) args.push(word)
  return args
}

/** Preserve argument boundaries for Codex, which can give an argv array directly. */
function commandArgs(input: Buffer): string[] {
  const value: unknown = JSON.parse(gunzipSync(input).toString())
  const fields = asRecord(value)
  const command = typeof value === "string" ? value : (fields?.command ?? fields?.cmd)
  if (typeof command === "string") return words(command)
  return Array.isArray(command) && command.every((arg) => typeof arg === "string") ? command : []
}

/** Follow common command wrappers, leaving the actual program and its arguments. */
function unwrap(args: string[]): string[] {
  for (let depth = 0; depth < 4; depth++) {
    if (
      args.some((arg) =>
        /^(-h|--(dry[-_]run|test-only|help|version|preview|print-config))($|=)/.test(arg),
      )
    )
      return []
    if (args[0] === "env" || args[0] === "nohup") args.shift()
    while (/^[A-Za-z_]\w*=/.test(args[0] ?? "")) args.shift()
    const program = basename(args[0] ?? "")
    if (/^(bash|sh|zsh)$/.test(program) && /^-l?c$/.test(args[1] ?? "")) {
      args = words(args[2] ?? "")
    } else if (program === "ssh" && args.length >= 3 && !args[1]?.startsWith("-")) {
      args = args.length === 3 ? words(args[2] ?? "") : args.slice(2)
    } else if (program === "tmux" && /^new(-session)?$/.test(args[1] ?? "")) {
      args.splice(0, 2)
      if (args[0] === "-d") args.shift()
      if (args[0] === "-s") args.splice(0, 2)
      if (args.length === 1) args = words(args[0] ?? "")
    } else if (program === "sbatch") {
      const wrap = option(args, /^--wrap$/)
      if (wrap === undefined) return args
      args = words(wrap)
    } else return args
  }
  return []
}

/** Accept both --key=value and --key value. Do not guess when a flag repeats. */
function option(args: string[], key: RegExp): string | undefined {
  let value: string | undefined
  for (const [i, arg] of args.entries()) {
    const [flag, inline] = arg.split(/=(.*)/s)
    if (!key.test(flag ?? "")) continue
    if (value !== undefined) return ""
    value = inline ?? args[i + 1] ?? ""
  }
  return value
}

/** Match the run's own id or destination. A tool may mention other experiments as inputs. */
function launched(args: string[], names: string[], projectPath: string): boolean {
  const localPath = (path: string): string =>
    path.startsWith(`${projectPath}/`)
      ? path.slice(projectPath.length + 1)
      : path.replace(/^\.\//, "")
  if (basename(args[0] ?? "") === "sbatch") {
    const job = option(args, /^(--job-name|-J)$/)
    if (job !== undefined) return names.includes(job)
    // Only a job script, never the argument of an unrelated scheduler flag.
    if (!args.slice(1, -1).every((arg) => /^--[\w-]+=/.test(arg))) return false
    const script = /^(?:(?:jobs|slurm|scripts)\/)?(.+)\.(?:slurm|sbatch|sh)$/.exec(
      localPath(args.at(-1) ?? ""),
    )
    return names.includes(script?.[1] ?? "")
  }
  if (basename(args[0] ?? "") === "srun") args.shift()
  if (basename(args[0] ?? "") === "uv" && args[1] === "run") args.splice(0, 2)
  if (/^python(3(\.\d+)?)?$/.test(basename(args[0] ?? ""))) {
    args.shift()
    if (args[0] === "-u") args.shift()
    if (args[0] === "-m") {
      args.shift()
      args[0] = args[0]?.split(".").at(-1) ?? ""
    }
  }
  const runner =
    /^(train|run|launch|simulate|sweep|experiment)([-_](experiments?|training|model|sweep))?(\.py|\.sh)?$/
  if (!runner.test(basename(args.shift() ?? ""))) return false
  const explicit = option(args, /^--experiment([-_](name|id))?$/)
  if (explicit !== undefined) return names.includes(explicit)
  const output = option(args, /^--(results|output)(-dir)?$/)
  if (output !== undefined)
    return names.includes(/^results\/(.+?)\/?$/.exec(localPath(output))?.[1] ?? "")
  const config = option(args, /^--(config|cfg)$/) ?? args[0] ?? ""
  return names.includes(/^configs\/(.+)\.ya?ml$/.exec(localPath(config))?.[1] ?? "")
}

/** Find saved chats that launched this experiment, newest command first. */
export function findExperimentChats(
  db: Database.Database,
  projectPath: string,
  experiment: string,
  uniqueName: boolean,
): string[] {
  const name = experiment.split("/").at(-1) ?? ""
  const names = uniqueName ? [experiment, name] : [experiment]
  if (!uniqueName && name === experiment) return []
  const query = chatSearchQuery(name)
  if (!query) return []
  const candidates = db.prepare<[string, string], { chatId: string; input: Buffer }>(`
    SELECT i.chat_id AS chatId, i.tool_input AS input FROM chat_search
    JOIN chat_items i ON i.rowid=chat_search.rowid
    JOIN chats c ON c.id=i.chat_id
    WHERE chat_search MATCH ? AND c.project_path=? AND i.kind='tool-call'
      AND i.failed=0 AND i.tool_result IS NOT NULL AND i.tool_input IS NOT NULL
      AND lower(i.tool_name) IN ('bash','shell','shell_command','exec_command','run_command')
    ORDER BY i.at DESC, i.chat_id, i.id`)
  // FTS narrows the lookup, but can also match a prefix of a hyphenated name.
  // Every supported launch has one of these flags, paths or scheduler names.
  // Intersect in FTS before reading thousands of mentions of a common word.
  const launch = "(experiment OR output OR results OR configs OR sbatch)"
  const matches = new Set<string>()
  for (const { chatId, input } of candidates.iterate(`${query} AND ${launch}`, projectPath)) {
    if (!matches.has(chatId) && launched(unwrap(commandArgs(input)), names, projectPath))
      matches.add(chatId)
  }
  return [...matches]
}
