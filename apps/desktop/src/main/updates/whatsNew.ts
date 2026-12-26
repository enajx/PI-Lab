import { dialog, shell } from "electron"
import { RELEASES_PAGE } from "../../shared/desktopError"
import { nativeText } from "../i18n/nativeLanguage"
import { sendDesktopError } from "../window/desktopError"

const releasesApi = "https://api.github.com/repos/enajx/PI-Lab/releases"

interface ReleaseNotes {
  tag_name: string
  name: string | null
  body: string | null
}

/** Fetch notes for this version, falling back to the most recent published release. */
async function fetchReleaseNotes(version: string): Promise<ReleaseNotes | null> {
  const options = {
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(5000),
  }
  if (version !== "0.0.0") {
    const installed = await fetch(`${releasesApi}/tags/v${encodeURIComponent(version)}`, options)
    if (installed.ok) return installed.json()
    if (installed.status !== 404) throw new Error(`GitHub returned ${installed.status}`)
  }
  const newest = await fetch(`${releasesApi}?per_page=1`, options)
  if (!newest.ok) throw new Error(`GitHub returned ${newest.status}`)
  const releases: ReleaseNotes[] = await newest.json()
  return releases[0] ?? null
}

/** Adapt the release summary to the plain-text native dialog. */
function summarize(body: string): string {
  const sections = body.split(/^#{1,6}\s+(.+)$/m)
  const heading = sections.findIndex(
    (section, index) => index % 2 === 1 && /^what['’]s new\s*$/i.test(section),
  )
  const summary = heading >= 0 ? (sections[heading + 1] ?? body) : body
  const text = summary
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/^[-*] +/gm, "• ")
    .trim()
  return text.length > 1200 ? `${text.slice(0, 1199).trimEnd()}…` : text
}

/** Show release highlights and offer a link to the complete notes. */
export async function showWhatsNew(version: string): Promise<void> {
  const release = await fetchReleaseNotes(version).catch(() => null)
  const unavailable = nativeText("Could not load release notes from GitHub.")
  const link = nativeText("View on GitHub")
  if (!release && (await sendDesktopError(unavailable, link))) return
  const result = await dialog.showMessageBox({
    type: "info",
    title: nativeText("What’s New"),
    message: release ? release.name || release.tag_name : unavailable,
    detail: release?.body ? summarize(release.body) : undefined,
    buttons: [link, nativeText("Close")],
    defaultId: 1,
    cancelId: 1,
  })
  if (result.response === 0) {
    const url = release
      ? `${RELEASES_PAGE}/tag/${encodeURIComponent(release.tag_name)}`
      : RELEASES_PAGE
    await shell.openExternal(url)
  }
}
