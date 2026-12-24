// @ts-check
const { execFileSync } = require("node:child_process")
const { readFileSync, writeFileSync } = require("node:fs")
const { join } = require("node:path")
const { LATEST_DMG_URL, readmeDownloads } = require("./package-public-release.cjs")
const { compareBetaVersions, validateBetaManifest } = require("./prepare-beta.cjs")

const REPO = "enajx/PI-Lab"
const ROOT = join(__dirname, "../../..")

/** Update the download buttons only while the READMEs track Betas.
 * @param {string} root
 * @param {string} version
 */
function betaLinks(root, version) {
  const links = readmeDownloads(root)
  if (links.every((link) => link.url === LATEST_DMG_URL)) return []
  const target = `https://github.com/${REPO}/releases/download/v${version}/PI-Lab-arm64.dmg`
  return links
    .filter((link) => link.url !== target)
    .map(({ file, text, anchor, url }) => {
      const prior = url.match(
        /^https:\/\/github\.com\/enajx\/PI-Lab\/releases\/download\/v([^/]+)\/PI-Lab-arm64\.dmg$/,
      )
      if (!prior || compareBetaVersions(prior[1], version) > 0)
        throw new Error(`Unexpected or newer download link in ${file}`)
      return { file, text: text.replace(anchor, anchor.replace(url, target)) }
    })
}

/** Publish an approved draft. A retry after publication only finishes the README update.
 * @param {string} root
 * @param {ReturnType<typeof validateBetaManifest>} manifest
 * @param {string} summary
 * @param {string} log
 * @param {(args:string[])=>string} gh
 */
function publishBeta(root, manifest, summary, log, gh) {
  const { tag, version, repo, arch, assets } = manifest
  if (repo !== REPO || arch !== "arm64") throw new Error("Expected a PI Lab Apple Silicon Beta")
  const changes = betaLinks(root, version)
  const view = () =>
    JSON.parse(
      gh(["release", "view", tag, "--repo", repo, "--json", "tagName,isDraft,isPrerelease,assets"]),
    )
  const release = view()
  if (release.tagName !== tag || !release.isPrerelease)
    throw new Error("Expected the matching Beta prerelease")
  if (
    release.assets.length !== assets.length ||
    assets.some(
      (a) =>
        !release.assets.some(
          (remote) => remote.name === a.name && remote.digest === `sha256:${a.sha256}`,
        ),
    )
  )
    throw new Error("Uploaded assets differ from the verified Beta")
  if (release.isDraft) {
    if (!summary.trim() || /^#/m.test(summary))
      throw new Error("Supply What's new text without headings")
    const prs = []
    for (const line of log.split("\n")) {
      const match = line.match(/^(.+) \(#(\d+)\)$/)
      if (match)
        prs.push(`- [#${match[2]}](https://github.com/${repo}/pull/${match[2]}) ${match[1]}`)
    }
    if (!prs.length) throw new Error("No included PRs found. Check local Git history.")
    const notes = `## What's new\n\n${summary.trim()}\n\n## Included changes\n\n${prs.join("\n")}`
    gh([
      "release",
      "edit",
      tag,
      "--repo",
      repo,
      "--notes",
      notes,
      "--draft=false",
      "--prerelease",
      "--latest=false",
    ])
    if (view().isDraft) throw new Error("Beta is still a draft")
  }
  for (const change of changes) writeFileSync(change.file, change.text)
  return changes.map((change) => change.file)
}

if (require.main === module) {
  const [dir, summary] = process.argv.slice(2)
  if (!dir || !summary)
    throw new Error("Usage: bun run publish:beta <verified artifact directory> <what-is-new.md>")
  const manifest = validateBetaManifest(dir)
  const { tag, commit, previousTag } = manifest
  /** @param {string[]} args */
  const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim()
  if (
    git("remote", "get-url", "origin") !== `git@github.com:${REPO}.git` ||
    git("remote", "get-url", "--push", "origin") !== `git@github.com:${REPO}.git`
  )
    throw new Error("Expected PI Lab GitHub SSH origin")
  if (
    git("branch", "--show-current") !== "main" ||
    git("status", "--porcelain") ||
    git("rev-parse", "HEAD") !== commit ||
    git("ls-remote", "origin", `refs/tags/${tag}`).split("\t")[0] !== commit
  )
    throw new Error("Expected clean main and the remote tag at the verified release commit")
  const log = git(
    "log",
    "--first-parent",
    "--reverse",
    "--format=%s",
    previousTag ? `${previousTag}..${commit}` : commit,
  )
  /** @param {string[]} args */
  const gh = (args) => execFileSync("gh", args, { cwd: ROOT, encoding: "utf8" })
  const files = publishBeta(ROOT, manifest, readFileSync(summary, "utf8"), log, gh)
  console.log(`Published https://github.com/${REPO}/releases/tag/${tag}`)
  if (files.length) {
    const branch = `release/download-${tag}`
    const title = `Update the macOS download for ${tag}`
    git("switch", "-c", branch)
    git("add", "--", ...files)
    git(
      "commit",
      "-m",
      title,
      "-m",
      "- Link the English and translated README buttons to the published DMG",
      "--",
      ...files,
    )
    git("push", "-u", "origin", branch)
    console.log(
      gh([
        "pr",
        "create",
        "--base",
        "main",
        "--head",
        branch,
        "--title",
        title,
        "--body",
        "Update the direct download links for the published Beta.",
      ]),
    )
  }
}
module.exports = { publishBeta }
