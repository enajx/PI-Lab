import { useSyncExternalStore } from "react"

/**
 * The Add TODO dialog: closed (null), or open with the project it starts on
 * ("" for none chosen yet). The command palette and the project view's TODOs
 * panel open it; the shell renders it.
 */
let openFor: string | null = null
const listeners = new Set<() => void>()

function set(next: string | null): void {
  openFor = next
  for (const listener of listeners) listener()
}

/** Open the Add TODO dialog on a project ("" lets the user choose). */
export function openQuickAddTodo(projectId: string): void {
  set(projectId)
}

export function closeQuickAddTodo(): void {
  set(null)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The project the open Add TODO dialog started on, or null when it is closed. */
export function useQuickAddTodo(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => openFor,
    () => openFor,
  )
}
