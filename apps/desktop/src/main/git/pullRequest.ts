import { execFile } from "node:child_process"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

export interface PullRequest {
  number: number
  url: string
}

/** Find the PR for a named branch without switching the project's checkout. */
export async function branchPullRequest(
  repoPath: string,
  branch: string,
  logger: Pick<Console, "warn">,
): Promise<PullRequest | null> {
  const result = await execFileAsync("gh", ["pr", "view", branch, "--json", "number,url"], {
    cwd: repoPath,
    timeout: 10_000,
    windowsHide: true,
  }).then(
    ({ stdout }) => ({ ok: true as const, stdout }),
    (error: { code?: string; stderr?: string; message?: string }) => ({
      ok: false as const,
      error,
    }),
  )
  if (result.ok) {
    const parsed = JSON.parse(result.stdout) as { number: number; url: string }
    return { number: parsed.number, url: parsed.url }
  }
  if (result.error.code === "ENOENT") return null
  const reason = (result.error.stderr || result.error.message || "").trim()
  if (!/no pull requests? found/i.test(reason)) {
    logger.warn(`[pi-lab] pull request of ${branch} in ${repoPath} not read: ${reason}`)
  }
  return null
}
