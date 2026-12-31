import { constants } from "node:fs"
import { open, realpath } from "node:fs/promises"
import { relative } from "node:path"
import { TRPCError } from "@trpc/server"
import type { ExperimentItem } from "../../../../shared/experimentPanel"
import { resolveInsideDir } from "../../files/files"
import { projectRootOf } from "../../files/privateRepo"

/** Read the project index on each refresh, including changes made by other agents. */
export async function readExperimentFile(root: string, relPath: string): Promise<string | null> {
  const file = resolveInsideDir(root, relPath)
  const path = await realpath(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null
    throw error
  })
  if (!path) return null
  const folder = projectRootOf(await realpath(root), path)
  if (!folder)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `The experiments file is outside the project: ${relPath}`,
    })
  if (
    relative(folder, path)
      .split("/")
      .some((part) => part.startsWith("."))
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Choose a visible experiments file inside the project.",
    })
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error("Experiments index must be a regular file.")
    if (info.size > 2 * 1024 * 1024) throw new Error("Experiments index exceeds 2 MiB.")
    // Bound this read even if another process appends after stat.
    const content = Buffer.alloc(info.size)
    let used = 0
    while (used < content.length) {
      const { bytesRead } = await handle.read(content, used, content.length - used, used)
      if (!bytesRead) break
      used += bytesRead
    }
    return content.toString("utf8", 0, used)
  } finally {
    await handle.close()
  }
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
    if (fence || !line.includes("|")) {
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
