import type { TabRequest } from "../../../shared/clientApi"

/**
 * Sessions started outside the app's window (the `pilab` command) that should
 * get a tab in their project. Kept in memory for the server's lifetime, so a
 * project opened later still shows them; the window skips sessions that
 * already have a tab.
 */
export class TabRequests {
  #requests: TabRequest[] = []
  readonly #listeners = new Set<() => void>()

  add(request: TabRequest): void {
    this.#requests = [
      ...this.#requests.filter((known) => known.sessionId !== request.sessionId),
      request,
    ]
    for (const listener of this.#listeners) listener()
  }

  /** The project's requests whose session still runs; ended ones are forgotten. */
  live(projectId: string, liveIds: ReadonlySet<string>): TabRequest[] {
    this.#requests = this.#requests.filter(
      (request) => request.projectId !== projectId || liveIds.has(request.sessionId),
    )
    return this.#requests.filter((request) => request.projectId === projectId)
  }

  onAdd(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }
}

/** One per server process. */
export const tabRequests = new TabRequests()
