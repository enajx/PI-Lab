import { existsSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

/** A server bundle on this Mac, which "Add machine" copies to a machine without PI Lab. */
export interface ServerBundleFiles {
  tarball: string
  sha256File: string
  installer: string
  version: string
}

/**
 * The GitHub release of this app's version. A Linux machine gets its server
 * from here, since the app carries only the macOS bundle.
 */
export interface ServerRelease {
  version: string
  /** Address of the release's files, without a slash at the end. */
  url: string
  /** The install.sh this app carries. */
  installer: string
}

/**
 * The server bundle for `target` (`<platform>-<arch>`) in `dir`
 * (`pi-lab-server-<version>-<target>.tar.gz` and its `.sha256`), the
 * newest when there are several; null when there is none.
 * Packaged app: `Resources/server-bundle/` (with install.sh), macOS only.
 * Source runs: `apps/desktop/release/server/` from `package-server-bundle.cjs`.
 */
export function findServerBundle(
  dir: string,
  installer: string,
  target: string,
): ServerBundleFiles | null {
  if (!existsSync(dir) || !existsSync(installer)) return null
  const suffix = `-${target}.tar.gz`
  const found = readdirSync(dir)
    .filter((name) => name.startsWith("pi-lab-server-") && name.endsWith(suffix))
    .filter((name) => existsSync(join(dir, `${name}.sha256`)))
    .map((name) => join(dir, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  const tarball = found[0]
  if (tarball === undefined) return null
  const name = tarball.split("/").at(-1) ?? ""
  return {
    tarball,
    sha256File: `${tarball}.sha256`,
    installer,
    version: name.slice("pi-lab-server-".length, -suffix.length),
  }
}
