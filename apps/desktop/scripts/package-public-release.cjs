// @ts-check
const { createHash, randomUUID } = require("node:crypto")
const {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} = require("node:fs")
const { join } = require("node:path")
const { readMigrationFiles } = require("drizzle-orm/migrator")
const { acquireBuildLock, runBuildSteps } = require("./package-channel.cjs")
const { RELEASE_DIR: SERVER_RELEASE_DIR } = require("./package-server-bundle.cjs")
const {
  assertPublicReleaseCredentials,
  publicReleaseDefinition,
  publicUpdateUrl,
} = require("./public-release.cjs")

const PUBLIC_RELEASE_PUBLISH_MODE = "never"

const RELEASE_ROOT = join(__dirname, "..", "release")
const REPO_ROOT = join(__dirname, "..", "..", "..")
/** @param {string} folder */
function migrationHistory(folder) {
  return readMigrationFiles({
    migrationsFolder: join(REPO_ROOT, "packages", "local-db", folder),
  }).map(({ hash, folderMillis }) => ({ hash, createdAt: folderMillis }))
}

const LATEST_DMG_URL = "https://github.com/enajx/PI-Lab/releases/latest/download/PI-Lab-arm64.dmg"

/** Read only the labeled download anchor. Badges and Releases share its original URL.
 * @param {string} repoRoot
 */
function readmeDownloads(repoRoot) {
  const translations = join(repoRoot, "docs", "readme-int")
  const files = [
    join(repoRoot, "README.md"),
    ...readdirSync(translations)
      .filter((name) => name.endsWith(".md"))
      .map((name) => join(translations, name)),
  ]
  return files.map((file) => {
    const text = readFileSync(file, "utf8")
    const links = [...text.matchAll(/<a href="([^"]+)">[^<]*macOS[^<]*<\/a>/g)]
    if (links.length !== 1) throw new Error(`Expected one macOS download link in ${file}`)
    const [anchor, url] = links[0]
    return { file, text, anchor, url }
  })
}

/** Stable releases must use the permanent GitHub download URL in every language.
 * @param {string} repoRoot
 */
function assertReadmeDownloadLinks(repoRoot) {
  const stale = readmeDownloads(repoRoot)
    .filter((link) => link.url !== LATEST_DMG_URL)
    .map((link) => link.file)
  if (stale.length > 0) {
    throw new Error(
      `Before the first Stable release, point the "Download for macOS" link to ${LATEST_DMG_URL} in:\n${stale.join("\n")}`,
    )
  }
}

/** A public build never replaces an installed app or a previous release artifact. */
function publicReleaseDestination(root, channel, version) {
  return join(root, channel, version)
}

/** Add the candidate's readable data history to electron-updater's feed. */
function writeCompatibilityMetadata(root, channel) {
  const source = join(root, `${channel}-mac.yml`)
  const feed = readFileSync(source, "utf8")
  if (/^piLabCompatibility:/m.test(feed)) {
    throw new Error(`Public feed already contains data compatibility metadata: ${source}`)
  }
  const format = JSON.parse(readFileSync(join(__dirname, "..", "release-data-format.json"), "utf8"))
  if (!Number.isSafeInteger(format.version) || format.version < 1) {
    throw new Error("Invalid public release data format version")
  }
  const compatibility = {
    formatVersion: format.version,
    migrations: migrationHistory("drizzle"),
    chatMigrations: migrationHistory("drizzle-chats"),
  }
  writeFileSync(source, `${feed.trimEnd()}\npiLabCompatibility: ${JSON.stringify(compatibility)}\n`)
}

/** Copy the one generated manifest to tracks that also accept this release. */
function fanOutUpdateMetadata(root, channel) {
  const lowerTracks = {
    latest: ["beta"],
    beta: [],
  }
  const targets = lowerTracks[channel]
  if (!targets) throw new Error(`Unknown updater channel: ${channel}`)
  const source = join(root, `${channel}-mac.yml`)
  if (!lstatSync(source, { throwIfNoEntry: false })) {
    throw new Error(`Public macOS update metadata is missing: ${source}`)
  }
  for (const target of targets) copyFileSync(source, join(root, `${target}-mac.yml`))
}

/**
 * Copy the server bundle of `version` (built by electron-builder's beforePack,
 * package-server-bundle.cjs), its `.sha256` and install.sh into the release
 * folder: install.sh and the server's self-update download them from the
 * GitHub release `v<version>`.
 */
function copyServerBundleAssets(serverDir, destination, version, target) {
  const tarball = `pi-lab-server-${version}-${target}.tar.gz`
  const names = [tarball, `${tarball}.sha256`, "install.sh"]
  for (const name of names) {
    if (!lstatSync(join(serverDir, name), { throwIfNoEntry: false })) {
      throw new Error(`Server release file is missing: ${join(serverDir, name)}`)
    }
  }
  const expected = readFileSync(join(serverDir, `${tarball}.sha256`), "utf8").split(/\s+/)[0]
  const actual = createHash("sha256")
    .update(readFileSync(join(serverDir, tarball)))
    .digest("hex")
  if (actual !== expected) {
    throw new Error(`SHA-256 of ${tarball} is ${actual}, its .sha256 file says ${expected}`)
  }
  for (const name of names) copyFileSync(join(serverDir, name), join(destination, name))
}

/** Generate signed release artifacts and feed files locally, without uploading. */
function packagePublicRelease(channel, version) {
  if (process.platform !== "darwin") throw new Error("Public releases currently support macOS only")
  const release = publicReleaseDefinition(channel, version)
  if (release.channel === "stable") assertReadmeDownloadLinks(REPO_ROOT)
  const testBuild = process.env.PI_LAB_UPDATE_TEST_BUILD === "1"
  if (testBuild) publicUpdateUrl(process.env.PI_LAB_UPDATE_URL, true)
  assertPublicReleaseCredentials(process.env, testBuild)
  const root = join(RELEASE_ROOT, "public")
  const destination = publicReleaseDestination(root, release.channel, release.version)
  if (lstatSync(destination, { throwIfNoEntry: false })) {
    throw new Error(`Public release already exists: ${destination}`)
  }
  const unlock = acquireBuildLock(RELEASE_ROOT, `public-${release.channel}`)
  const stage = join(root, ".staging", `${Date.now()}-${process.pid}-${randomUUID()}`)
  try {
    mkdirSync(stage, { recursive: true })
    runBuildSteps(
      {
        ...process.env,
        PI_LAB_CHANNEL: "stable",
        PI_LAB_PUBLIC_RELEASE_CHANNEL: release.channel,
        PI_LAB_RELEASE_VERSION: release.version,
        PI_LAB_PACKAGE_STAGE: stage,
      },
      true,
      // Keep metadata generation local even when a GitHub token is available.
      PUBLIC_RELEASE_PUBLISH_MODE,
    )
    writeCompatibilityMetadata(stage, release.updaterChannel)
    fanOutUpdateMetadata(stage, release.updaterChannel)
    for (const target of [`darwin-${process.arch}`, "linux-x64"]) {
      copyServerBundleAssets(SERVER_RELEASE_DIR, stage, release.version, target)
    }
    if (lstatSync(destination, { throwIfNoEntry: false })) {
      throw new Error(`Public release already exists: ${destination}`)
    }
    mkdirSync(join(root, release.channel), { recursive: true })
    renameSync(stage, destination)
    process.stdout.write(`Public ${release.channel} artifacts: ${destination}\n`)
  } catch (error) {
    rmSync(stage, { recursive: true, force: true })
    throw error
  } finally {
    unlock()
  }
}

if (require.main === module) {
  try {
    packagePublicRelease(process.argv[2], process.argv[3])
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  }
}

module.exports = {
  LATEST_DMG_URL,
  readmeDownloads,
  PUBLIC_RELEASE_PUBLISH_MODE,
  assertReadmeDownloadLinks,
  copyServerBundleAssets,
  fanOutUpdateMetadata,
  packagePublicRelease,
  publicReleaseDestination,
  writeCompatibilityMetadata,
}
