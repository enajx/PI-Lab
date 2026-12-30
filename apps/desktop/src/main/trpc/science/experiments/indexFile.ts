import { readFile, realpath } from "node:fs/promises"
import { relative } from "node:path"
import { TRPCError } from "@trpc/server"
import type { ExperimentItem } from "../../../../shared/experimentPanel"
import { resolveInsideDir } from "../../files/files"

/** Read the project index on each refresh, including changes made by other agents. */
export async function readExperimentFile(root: string, relPath: string): Promise<string | null> {
  const file = resolveInsideDir(root, relPath)
  const path = await realpath(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null
    throw error
  })
  if (!path) return null
  const base = await realpath(root)
  const local = relative(base, path)
  resolveInsideDir(base, local)
  if (local.split("/").some((part) => part.startsWith(".")))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Choose a visible experiments file inside the project.",
    })
  return readFile(path, "utf8")
}

/** Split Markdown tables without breaking escaped pipes. */
export function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll("\\|", "|"))
}

/** Also used for experiments discovered directly in results folders. */
export function experiment(id: string, fields: Map<string, string>): ExperimentItem {
  const get = (...names: string[]) =>
    names.map((name) => fields.get(name)).find((value) => value && !/^[-—]$/.test(value)) ?? ""
  return {
    id,
    title: get("title", "name", "question") || id,
    status:
      get("status")
        .split(/[\s:(]/)[0]
        ?.toUpperCase() || "",
    description: get("description", "notes", "hypothesis", "question"),
    parents: get("parents", "parent", "parent experiment", "lineage")
      .split(/[,;]/)
      .map((s) => s.trim())
      .filter(Boolean),
    runs: [],
    server: get("server", "machine", "host"),
    branch: get("branch", "git branch"),
    commit: get("commit", "git commit", "sha"),
    parentBranch: get("parent branch"),
    created: get("created", "date", "created at"),
    command: get("command", "run command"),
    code: get("code", "script", "entrypoint"),
  }
}

/** Only read experiment tables, skipping examples in fenced blocks and unrelated tables. */
export function experimentIndex(markdown: string): Map<string, ExperimentItem> {
  const rows = new Map<string, ExperimentItem>()
  let header: string[] | undefined
  let fence: string | undefined
  for (const line of markdown.split(/\r?\n/)) {
    const marker = line.trim().match(/^(`{3,}|~{3,})/)?.[1]
    if (marker && (!fence || marker.startsWith(fence))) fence = fence ? undefined : marker
    if (fence || !line.trimStart().startsWith("|")) {
      header = undefined
      continue
    }
    const cells = tableCells(line)
    if (!header) {
      header = cells.map((c) => c.toLowerCase().replaceAll("_", " "))
      continue
    }
    if (!header.includes("status") || cells.every((c) => /^:?-+:?$/.test(c))) continue
    const fields = new Map(
      header.map((key, i) => [key, (cells[i] ?? "").replaceAll("`", "").trim()]),
    )
    const id = fields.get("id") || fields.get("experiment") || fields.get("run")
    if (id) rows.set(id, experiment(id, fields))
  }
  return rows
}
