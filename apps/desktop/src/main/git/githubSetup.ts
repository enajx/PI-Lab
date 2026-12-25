import { TRPCError } from "@trpc/server"
import { GITHUB_NEEDS_GIT, GITHUB_NEEDS_REMOTE } from "../../shared/githubSetup"
import { isGitRepo } from "./git"
import { runGit } from "./runGit"

/** Check local prerequisites without making a GitHub request. */
export async function githubCheckoutProblem(dir: string): Promise<string | null> {
  if (!(await isGitRepo(dir))) {
    return GITHUB_NEEDS_GIT
  }
  const { stdout } = await runGit(dir, ["remote"])
  return stdout.trim() ? null : GITHUB_NEEDS_REMOTE
}

/** Add a GitHub.com fetch remote, keeping any existing remotes. */
export async function addGitHubRemote(dir: string, url: string): Promise<void> {
  if (!(await isGitRepo(dir))) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: GITHUB_NEEDS_GIT })
  }
  if (
    !/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@(?:github\.com|ssh\.github\.com:443)\/)[a-z\d][a-z\d-]*\/(?!\.{1,2}\/?$)[\w.-]+\/?$/i.test(
      url,
    )
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Enter a GitHub repository URL, such as git@github.com:owner/repo.git.",
    })
  }
  const { stdout } = await runGit(dir, ["remote", "-v"])
  const names = new Set<string>()
  for (const line of stdout.trim().split("\n")) {
    const remote = line.trim()
    const [name, remoteUrl] = remote.split(/\s+/)
    if (name && remoteUrl) names.add(name)
    if (remoteUrl === url && remote.endsWith("(fetch)")) return
  }
  let name = names.has("origin") ? "github" : "origin"
  for (let suffix = 2; names.has(name); suffix++) name = `github-${suffix}`
  await runGit(dir, ["remote", "add", "--", name, url])
}
