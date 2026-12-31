import { useCallback, useSyncExternalStore } from "react"
import type { ProjectZoteroFile } from "../../../../shared/projectZotero"

export type PendingOpenFile =
  | { token: number; kind: "file"; relPath: string; target?: "centre" }
  | { token: number; kind: "new" }
  | { token: number; kind: "notebook"; relPath: string }
  | { token: number; kind: "zotero"; file: ProjectZoteroFile }

const pendingByProject = new Map<string, PendingOpenFile>()
const listenersByProject = new Map<string, Set<() => void>>()
let nextToken = 0

function emit(projectId: string): void {
  const listeners = listenersByProject.get(projectId)
  if (listeners) for (const listener of listeners) listener()
}

function subscribe(projectId: string, listener: () => void): () => void {
  let listeners = listenersByProject.get(projectId)
  if (!listeners) {
    listeners = new Set()
    listenersByProject.set(projectId, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners?.delete(listener)
    if (listeners?.size === 0) listenersByProject.delete(projectId)
  }
}

/**
 * Carry one just-created file across a project transition, or notify an already
 * mounted view when the chosen project is the current route.
 */
export function setPendingOpenFile(projectId: string, relPath: string, target?: "centre"): void {
  nextToken += 1
  pendingByProject.set(projectId, { token: nextToken, kind: "file", relPath, target })
  emit(projectId)
}

/** Show the Library preview in the project's central dock without editing its symlink. */
export function openProjectZoteroFile(projectId: string, file: ProjectZoteroFile): void {
  nextToken += 1
  pendingByProject.set(projectId, { token: nextToken, kind: "zotero", file })
  emit(projectId)
}

/** Open a notebook on its own server, in a tab of the project's central dock. */
export function setPendingNotebook(projectId: string, relPath: string): void {
  nextToken += 1
  pendingByProject.set(projectId, { token: nextToken, kind: "notebook", relPath })
  emit(projectId)
}

/** Ask a mounted or destination project workspace to ask for a new file name. */
export function setPendingNewFile(projectId: string): void {
  nextToken += 1
  pendingByProject.set(projectId, { token: nextToken, kind: "new" })
  emit(projectId)
}

/** Read without consuming so React StrictMode's repeated initial render is safe. */
export function readPendingOpenFile(projectId: string): PendingOpenFile | null {
  return pendingByProject.get(projectId) ?? null
}

/** Subscribe to both pre-navigation and same-route file-open requests. */
export function usePendingOpenFile(projectId: string): PendingOpenFile | null {
  const subscribeToProject = useCallback(
    (listener: () => void) => subscribe(projectId, listener),
    [projectId],
  )
  const getSnapshot = useCallback(() => readPendingOpenFile(projectId), [projectId])
  return useSyncExternalStore(subscribeToProject, getSnapshot, () => null)
}

/** Clear only the request handed to the editor, preserving any newer request. */
export function clearPendingOpenFile(projectId: string, token?: number): void {
  const current = pendingByProject.get(projectId)
  if (!current || (token !== undefined && current.token !== token)) return
  pendingByProject.delete(projectId)
  emit(projectId)
}
