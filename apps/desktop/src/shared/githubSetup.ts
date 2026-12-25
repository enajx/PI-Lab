/** Setup messages carried through tRPC and persisted with issue sync failures. */
export const GITHUB_NEEDS_GIT = "Initialize Git to connect this project to GitHub."
export const GITHUB_NEEDS_REMOTE = "Add a GitHub remote to connect this project to GitHub."

/** Identify repository setup failures from the GitHub CLI. */
export function githubSetupMessage(reason: string): string | null {
  if (/not a git repository/i.test(reason)) return GITHUB_NEEDS_GIT
  if (/no git remotes? found|no remotes? found|known GitHub host/i.test(reason)) {
    return GITHUB_NEEDS_REMOTE
  }
  return null
}

/** Whether the failure has an in-app repository setup action. */
export function needsGithubSetup(message: string | null): boolean {
  return message === GITHUB_NEEDS_GIT || message === GITHUB_NEEDS_REMOTE
}
