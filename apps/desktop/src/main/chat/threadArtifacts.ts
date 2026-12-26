import { isAbsolute, relative, resolve, sep } from "node:path"
import { classifyAnalysisArtifact, type DataFileKind } from "@pi-lab/shared/analysis/file-kind"
import { asRecord, asString, jsonObject, type TranscriptEvent } from "./events"

export interface ThreadArtifact {
  relPath: string
  at: number
  kind: DataFileKind
}

/** Read creation paths only from named write operations, never from replies or tool output. */
function writePaths(call: Extract<TranscriptEvent, { type: "tool-call" }>): string[] {
  const input = asRecord(call.input)
  if (["Write", "write", "write_file", "write_to_file"].includes(call.name)) {
    // agy quotes string arguments again inside the transcript JSON.
    const target = asString(input?.Path) ?? asString(input?.TargetFile)
    const path = target?.startsWith('"')
      ? asString(jsonObject(`{"target":${target}}`)?.target)
      : (target ?? asString(input?.file_path) ?? asString(input?.filePath) ?? asString(input?.path))
    return path ? [path] : []
  }
  if (call.name === "fileChange" && Array.isArray(call.input)) {
    return call.input.flatMap((value) => {
      const change = asRecord(value)
      const path = asString(change?.path)
      return asRecord(change?.kind)?.type === "add" && path ? [path] : []
    })
  }
  if (call.name !== "apply_patch") return []
  const patch = asString(call.input) ?? asString(input?.patch) ?? asString(input?.patchText) ?? ""
  return Array.from(patch.matchAll(/^\*\*\* Add File: ([^\r\n]+)$/gm), (match) => match[1]).filter(
    (path) => path !== undefined,
  )
}

/** Match successful writes in one transcript. Child result text never counts as parent work. */
export function threadArtifactWrites(
  events: Iterable<TranscriptEvent>,
  directory: string,
): ThreadArtifact[] {
  const calls = new Map<string, string[]>()
  const writes = new Map<string, ThreadArtifact>()
  for (const event of events) {
    if (event.type === "tool-call" && !event.statusOnly) {
      const paths = writePaths(event)
      if (paths.length > 0) calls.set(event.id, paths)
    }
    if (event.type !== "tool-result" || event.statusOnly) continue
    const paths = calls.get(event.id)
    calls.delete(event.id)
    if (!paths || event.failed) continue
    for (const path of paths) {
      const local = relative(directory, resolve(directory, path))
      if (!local || local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) continue
      const relPath = local.split(sep).join("/")
      const kind = classifyAnalysisArtifact(relPath, "file")
      if (kind) writes.set(relPath, { relPath, kind, at: event.at })
    }
  }
  return [...writes.values()].sort((left, right) => right.at - left.at)
}
