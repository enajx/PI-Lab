#!/usr/bin/env node
// @ts-check
/**
 * Build the PI Lab server bundle for machines without the desktop app:
 * `release/server/pi-lab-server-<version>-<target>.tar.gz` plus a `.sha256`
 * file. Usage: `node scripts/package-server-bundle.cjs <version> [target]`,
 * after `bun run build` (it packs the built `out/`). The target is
 * `darwin-<this Mac's arch>` (used when none is given) or `linux-x64`, which
 * is packed on the Mac too: the built files are the same, and every native
 * file it needs exists as a Linux build.
 *
 * Layout inside the archive (`pi-lab-server-<version>-<target>/`):
 *   bundle.json         {version, build, platform, arch}, read by install.sh
 *   bin/pi-lab-server   launcher: `serve` and `enroll --name <client name>`
 *   bin/install.sh      the installer (scripts/server-install/install.sh), used for updates
 *   node/bin/node       official Node binary, same version as Electron's Node
 *   app/out/main/       server.js, enroll.js, the preview worker, their chunks, drizzle/, drizzle-chats/
 *   app/out/pty-daemon/ the PTY daemon and its code fingerprint (fingerprint.txt)
 *   app/node_modules/   the npm packages those files require, with their dependencies
 *   app/resources/skills/ bundled skills (LaTeX and dictation are left out)
 */

const { execFileSync } = require("node:child_process")
const { createHash } = require("node:crypto")
const {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} = require("node:fs")
const { builtinModules, createRequire } = require("node:module")
const { dirname, join, relative } = require("node:path")

// The MCP SDK includes strings with sample require() calls. Follow only real imports.
const { importsIn } = require("./validate-package-dependencies.cjs")

/** @typedef {"darwin-arm64" | "darwin-x64" | "linux-x64"} Target `<platform>-<arch>` */

const DESKTOP_DIR = join(__dirname, "..")
const OUT_DIR = join(DESKTOP_DIR, "out")
const RELEASE_DIR = join(DESKTOP_DIR, "release", "server")
const CACHE_DIR = join(RELEASE_DIR, "cache")
const INSTALLER = join(__dirname, "server-install", "install.sh")

/** Electron 42's Node. Keep equal to `process.versions.node` under ELECTRON_RUN_AS_NODE. */
const NODE_VERSION = "24.19.0"
/**
 * SHA-256 of the official archives, from nodejs.org `SHASUMS256.txt`.
 * @type {Record<Target, string>}
 */
const NODE_SHA256 = {
  "darwin-arm64": "8294b7aa9b03997481c06babf1e8b270c859358f27da57a11509afe537ac381d",
  "darwin-x64": "d1b5e999db158c62fe8f7267a4476b035d8bd93b1a605bac24a3f0dd166e3316",
  "linux-x64": "f625d97cd707df4ff96254916fbc5ff014f09c09effe5a1e0ca8f6d41a8789d4",
}

/** Entry files the bundle runs; their relative requires are followed. */
const ENTRIES = [
  "main/server.js",
  "main/enroll.js",
  "main/analysisPreviewWorker.js",
  "main/chatImportWorker.js",
  "pty-daemon/index.js",
]

/**
 * Native packages: only the files they load at runtime are copied, as
 * `[path in the package, path in the bundle]` or one path for both.
 * node-pty loads `build/Release` first and then `prebuilds/<target>`; only
 * macOS uses its spawn-helper.
 * @param {Target} target
 * @returns {Record<string, Array<string | [string, string]>>}
 */
function nativeFiles(target) {
  const linux = target === "linux-x64"
  const termios = "build/Release/pty_termios.node"
  return {
    "better-sqlite3": ["package.json", "LICENSE", "lib", `prebuilds/${target}.node`],
    "node-pty": [
      "package.json",
      "LICENSE",
      "lib",
      ...(linux
        ? [`prebuilds/${target}/pty.node`]
        : ["build/Release/pty.node", "build/Release/spawn-helper"]),
    ],
    "@pi-lab/pty-termios": [
      "package.json",
      "index.cjs",
      linux ? [`prebuilds/${target}/pty_termios.node`, termios] : termios,
    ],
  }
}

/**
 * Throw when the committed Linux build of pty-termios does not belong to its
 * source: SHA256SUMS holds the sums of both from the run that built it.
 * @param {string} dir The pty-termios package folder.
 */
function checkPtyTermiosPrebuild(dir) {
  const sums = readFileSync(join(dir, "prebuilds", "linux-x64", "SHA256SUMS"), "utf8")
  for (const line of sums.trim().split("\n")) {
    const [expected, file] = line.split(/\s+/)
    if (sha256(join(dir, file)) !== expected) {
      throw new Error(
        `server bundle: ${file} of pty-termios changed since its Linux build; run packages/pty-termios/build-linux-x64.sh on Linux and commit the result`,
      )
    }
  }
}

/** @param {string} file */
function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex")
}

/**
 * Download (once, into the cache) and check the pinned Node archive.
 * @param {Target} target
 * @returns {string} The unpacked Node folder.
 */
function nodeBinary(target) {
  const name = `node-v${NODE_VERSION}-${target}`
  const archive = join(CACHE_DIR, `${name}.tar.gz`)
  mkdirSync(CACHE_DIR, { recursive: true })
  if (!existsSync(archive)) {
    const url = `https://nodejs.org/dist/v${NODE_VERSION}/${name}.tar.gz`
    console.error(`server bundle: downloading ${url}`)
    execFileSync("/usr/bin/curl", ["-fsSL", "-o", `${archive}.part`, url], { stdio: "inherit" })
    renameSync(`${archive}.part`, archive)
  }
  const actual = sha256(archive)
  if (actual !== NODE_SHA256[target]) {
    rmSync(archive)
    throw new Error(
      `server bundle: ${archive} has SHA-256 ${actual}, expected ${NODE_SHA256[target]}`,
    )
  }
  const unpacked = join(CACHE_DIR, name)
  if (!existsSync(join(unpacked, "bin", "node"))) {
    execFileSync("/usr/bin/tar", ["-xzf", archive, "-C", CACHE_DIR])
  }
  return unpacked
}

/**
 * The package name of a bare specifier (`@scope/name/sub` → `@scope/name`).
 * @param {string} specifier
 */
function packageName(specifier) {
  const parts = specifier.split("/")
  return specifier.startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0]
}

/** Every built file the entries reach, and the npm packages they require. */
function builtFilesAndPackages() {
  /** @type {Set<string>} */
  const files = new Set()
  /** @type {Set<string>} */
  const packages = new Set()
  const queue = ENTRIES.map((entry) => join(OUT_DIR, entry))
  while (queue.length > 0) {
    const file = queue.pop()
    if (!file || files.has(file)) continue
    if (!existsSync(file)) throw new Error(`server bundle: missing ${file}; run the build first`)
    files.add(file)
    for (const specifier of importsIn(file)) {
      if (specifier.startsWith(".")) {
        queue.push(join(dirname(file), specifier))
      } else if (!specifier.startsWith("node:") && !builtinModules.includes(specifier)) {
        packages.add(packageName(specifier))
      }
    }
  }
  return { files: [...files], packages: [...packages] }
}

/**
 * The directory of package `name` as Node resolves it from `fromDir`.
 * @param {string} name
 * @param {string} fromDir
 */
function packageDir(name, fromDir) {
  const require2 = createRequire(join(fromDir, "noop.js"))
  for (const dir of require2.resolve.paths(name) ?? []) {
    const candidate = join(dir, name)
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate)
  }
  throw new Error(`server bundle: cannot find package ${name} from ${fromDir}`)
}

/**
 * Copy one package's runtime files into `dest`.
 * @param {string} name
 * @param {string} sourceDir
 * @param {string} dest
 * @param {Target} target
 */
function copyPackage(name, sourceDir, dest, target) {
  mkdirSync(dest, { recursive: true })
  const native = nativeFiles(target)[name]
  if (!native) {
    cpSync(sourceDir, dest, {
      recursive: true,
      dereference: true,
      filter: (path) => !relative(sourceDir, path).split("/").includes("node_modules"),
    })
    return
  }
  if (name === "@pi-lab/pty-termios" && target === "linux-x64") checkPtyTermiosPrebuild(sourceDir)
  for (const entry of native) {
    const [path, bundlePath] = typeof entry === "string" ? [entry, entry] : entry
    const from = join(sourceDir, path)
    if (!existsSync(from)) throw new Error(`server bundle: ${name} has no ${path}`)
    mkdirSync(dirname(join(dest, bundlePath)), { recursive: true })
    cpSync(from, join(dest, bundlePath), { recursive: true, dereference: true })
  }
}

/**
 * Copy `names` (required from `fromDir`) and their dependencies into
 * `app/node_modules`. A package goes to the top level, or next to the package
 * that needs it when the top level already holds another version.
 * @param {string[]} names
 * @param {string} fromDir
 * @param {string} appDir
 * @param {Target} target
 */
function copyPackages(names, fromDir, appDir, target) {
  /** @type {Map<string, string>} top-level name → version */
  const topLevel = new Map()
  /** @type {Array<{ name: string, fromDir: string, parentDest: string }>} */
  const queue = names.map((name) => ({ name, fromDir, parentDest: appDir }))
  /** @type {Set<string>} */
  const done = new Set()
  while (queue.length > 0) {
    const item = queue.shift()
    if (!item) break
    const sourceDir = packageDir(item.name, item.fromDir)
    const manifest = JSON.parse(readFileSync(join(sourceDir, "package.json"), "utf8"))
    const existing = topLevel.get(item.name)
    let dest
    if (existing === undefined) {
      topLevel.set(item.name, manifest.version)
      dest = join(appDir, "node_modules", item.name)
    } else if (existing === manifest.version) {
      continue
    } else {
      dest = join(item.parentDest, "node_modules", item.name)
    }
    if (done.has(dest)) continue
    done.add(dest)
    copyPackage(item.name, sourceDir, dest, target)
    const deps = { ...manifest.dependencies, ...manifest.optionalDependencies }
    for (const dep of Object.keys(deps)) {
      // An optional dependency that is not installed is skipped, as npm does.
      if (manifest.optionalDependencies?.[dep] && !canResolve(dep, sourceDir)) continue
      queue.push({ name: dep, fromDir: sourceDir, parentDest: dest })
    }
  }
}

/**
 * True when Node would find package `name` from `fromDir`.
 * @param {string} name
 * @param {string} fromDir
 */
function canResolve(name, fromDir) {
  return (createRequire(join(fromDir, "noop.js")).resolve.paths(name) ?? []).some((dir) =>
    existsSync(join(dir, name, "package.json")),
  )
}

/**
 * The launcher script; the build id and version are fixed at packaging time.
 * @param {string} build
 * @param {string} version
 */
function launcherScript(build, version) {
  return `#!/bin/sh
# PI Lab server bundle launcher.
#   pi-lab-server serve                        run the server (data folder: PI_LAB_DATA_DIR or ~/.pi-lab)
#   pi-lab-server enroll --name <client name>  print a new device token as JSON
set -eu
root=$(cd "$(dirname "$0")/.." && pwd -P)
node="$root/node/bin/node"
app="$root/app"
export PI_LAB_DATA_DIR="\${PI_LAB_DATA_DIR:-$HOME/.pi-lab}"
# The server updates itself only when it runs from an install.sh layout.
export PI_LAB_SERVER_ROOT="$root"
case "$root" in
  */versions/*) export PI_LAB_SERVER_PREFIX="\${root%/versions/*}" ;;
  *) unset PI_LAB_SERVER_PREFIX ;;
esac
command="\${1:-}"
[ $# -gt 0 ] && shift
case "$command" in
  serve)
    export PI_LAB_CHANNEL=stable
    export PI_LAB_PROFILE_DIR="$PI_LAB_DATA_DIR"
    export PI_LAB_PACKAGED=1
    export PI_LAB_RESOURCES_DIR="$app/resources"
    export PI_LAB_BUILD=${build}
    export PI_LAB_VERSION=${version}
    mkdir -p "$PI_LAB_DATA_DIR"
    exec "$node" "$app/out/main/server.js" "$PI_LAB_DATA_DIR"
    ;;
  enroll)
    exec "$node" "$app/out/main/enroll.js" "$@"
    ;;
  *)
    echo "usage: pi-lab-server serve | pi-lab-server enroll --name <client name>" >&2
    exit 2
    ;;
esac
`
}

/**
 * Size of a folder in bytes.
 * @param {string} dir
 * @returns {number}
 */
function folderSize(dir) {
  let total = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    total += entry.isDirectory() ? folderSize(path) : statSync(path).size
  }
  return total
}

/** The bundle for this Mac. */
function hostTarget() {
  if (process.platform !== "darwin") throw new Error("server bundle: packed on macOS only")
  return `${process.platform}-${process.arch}`
}

/**
 * True for a target this machine can pack: its own, or linux-x64.
 * @param {string} target
 * @returns {target is Target}
 */
function isTarget(target) {
  return Object.hasOwn(NODE_SHA256, target) && (target === hostTarget() || target === "linux-x64")
}

/**
 * Build the bundle for `version` and `target` into `release/server/`,
 * replacing the target's bundles of earlier runs there (the packaged app ships
 * every macOS bundle in that folder).
 * @param {string} version
 * @param {string} target
 * @param {string[] | null} signingArgs Apple code signing, for a macOS target.
 * @returns {string} The tarball path.
 */
function buildServerBundle(version, target, signingArgs) {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`server bundle: invalid version ${version}`)
  }
  if (!isTarget(target)) throw new Error(`server bundle: cannot pack ${target} here`)
  const [platform, arch] = target.split("-")
  mkdirSync(RELEASE_DIR, { recursive: true })
  for (const old of readdirSync(RELEASE_DIR)) {
    if (old.startsWith("pi-lab-server-") && old.includes(`-${target}.tar.gz`))
      rmSync(join(RELEASE_DIR, old), { force: true })
  }

  const name = `pi-lab-server-${version}-${target}`
  const stage = join(RELEASE_DIR, `.stage-${target}`)
  const root = join(stage, name)
  rmSync(stage, { recursive: true, force: true })
  const appDir = join(root, "app")

  // Built files: the reachable ones, plus the migrations next to server.js.
  const { files, packages } = builtFilesAndPackages()
  for (const file of files) {
    const dest = join(appDir, "out", relative(OUT_DIR, file))
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(file, dest)
  }
  for (const folder of ["drizzle", "drizzle-chats"]) {
    cpSync(join(OUT_DIR, "main", folder), join(appDir, "out", "main", folder), {
      recursive: true,
    })
  }
  // Not reached by a require: the module marker, and the code fingerprint the daemon reports.
  for (const file of ["package.json", "fingerprint.txt"]) {
    cpSync(join(OUT_DIR, "pty-daemon", file), join(appDir, "out", "pty-daemon", file))
  }

  copyPackages(packages, DESKTOP_DIR, appDir, target)
  if (platform === "darwin") {
    chmodSync(join(appDir, "node_modules", "node-pty", "build", "Release", "spawn-helper"), 0o755)
  }
  // Apple checks the archive contents. Sign only the staged native files before tar and SHA-256.
  if (signingArgs) {
    for (const [name, entries] of Object.entries(nativeFiles(target))) {
      for (const entry of entries.flat()) {
        if (!entry.endsWith(".node") && !entry.endsWith("/spawn-helper")) continue
        const file = join(appDir, "node_modules", name, entry)
        execFileSync("/usr/bin/codesign", [...signingArgs, file], { stdio: "inherit" })
      }
    }
  }

  cpSync(join(DESKTOP_DIR, "resources", "skills"), join(appDir, "resources", "skills"), {
    recursive: true,
  })

  cpSync(
    join(DESKTOP_DIR, "out", "pi-lab-routine"),
    join(appDir, "resources", "skills", "pi-lab-routine"),
    { recursive: true },
  )

  const nodeDir = nodeBinary(target)
  mkdirSync(join(root, "node", "bin"), { recursive: true })
  copyFileSync(join(nodeDir, "bin", "node"), join(root, "node", "bin", "node"))
  chmodSync(join(root, "node", "bin", "node"), 0o755)
  copyFileSync(join(nodeDir, "LICENSE"), join(root, "node", "LICENSE"))

  // Same build id as the desktop app computes (`serverBuildId`): server.js and the daemon code.
  const build = createHash("sha256")
    .update(readFileSync(join(OUT_DIR, "main", "server.js")))
    .update("\0")
    .update(readFileSync(join(OUT_DIR, "pty-daemon", "fingerprint.txt"), "utf8").trim())
    .digest("hex")
    .slice(0, 16)
  mkdirSync(join(root, "bin"))
  writeFileSync(join(root, "bin", "pi-lab-server"), launcherScript(build, version), { mode: 0o755 })
  copyFileSync(INSTALLER, join(root, "bin", "install.sh"))
  chmodSync(join(root, "bin", "install.sh"), 0o755)
  writeFileSync(
    join(root, "bundle.json"),
    `${JSON.stringify({ version, build, platform, arch }, null, 2)}\n`,
  )

  const tarball = join(RELEASE_DIR, `${name}.tar.gz`)
  // Without macOS extended attributes: GNU tar warns about each one on Linux.
  execFileSync("/usr/bin/tar", ["--no-xattrs", "-czf", tarball, "-C", stage, name], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  })
  writeFileSync(`${tarball}.sha256`, `${sha256(tarball)}  ${name}.tar.gz\n`)
  // Published next to the bundles, for the one-line install command.
  copyFileSync(INSTALLER, join(RELEASE_DIR, "install.sh"))
  const unpackedMb = (folderSize(root) / 1024 / 1024).toFixed(1)
  const packedMb = (statSync(tarball).size / 1024 / 1024).toFixed(1)
  rmSync(stage, { recursive: true, force: true })
  console.error(`server bundle: ${packedMb} MB packed, ${unpackedMb} MB unpacked`)
  return tarball
}

/**
 * electron-builder `beforePack`: build the server bundles for the app's version.
 * Every app carries the macOS one in `Resources/server-bundle/` ("Add machine"
 * installs it). The Linux one is a file of the public release; only builds
 * without a release (Alpha) carry it (see electron-builder.config.cjs).
 * @param {{ electronPlatformName: string, arch: number, packager: { appInfo: { version: string }, codeSigningInfo: {value: Promise<{keychainFile: string | null}>} } }} context
 * @param {boolean} sign
 */
async function prepareForPack(context, sign) {
  if (context.electronPlatformName !== "darwin") return
  const arch = ["ia32", "x64", "armv7l", "arm64", "universal"][context.arch]
  if (arch !== process.arch) {
    throw new Error(
      `server bundle: packaging for ${arch} on a ${process.arch} Mac is not supported`,
    )
  }
  let signingArgs = null
  if (sign) {
    const { keychainFile } = await context.packager.codeSigningInfo.value
    const builder = createRequire(require.resolve("electron-builder"))
    const { findIdentity } = builder("app-builder-lib/out/codeSign/macCodeSign")
    const identity = await findIdentity("Developer ID Application", null, keychainFile)
    if (!identity?.hash) throw new Error("server bundle: missing Developer ID Application identity")
    signingArgs = ["--force", "--timestamp", "--options", "runtime", "--sign", identity.hash]
    if (keychainFile) signingArgs.push("--keychain", keychainFile)
  }
  buildServerBundle(context.packager.appInfo.version, hostTarget(), signingArgs)
  buildServerBundle(context.packager.appInfo.version, "linux-x64", null)
}

module.exports = { buildServerBundle, checkPtyTermiosPrebuild, prepareForPack, RELEASE_DIR }

if (require.main === module) {
  const version = process.argv[2]
  if (!version) throw new Error("usage: package-server-bundle.cjs <version> [target]")
  console.log(buildServerBundle(version, process.argv[3] ?? hostTarget(), null))
}
