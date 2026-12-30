import { BrowserWindow } from "electron"
import { UPDATE_CHANGED_CHANNEL, type UpdateSnapshot } from "../../shared/updates"
import type { PublicUpdateController, UpdateStatus } from "./controller"

let snapshot: UpdateSnapshot = {
  available: false,
  checking: false,
  message: null,
  isError: false,
  download: null,
  revision: 0,
}
let controller: PublicUpdateController | null = null
let manual = false
let noticeUntil = 0

/** Current state also reaches renderers that mounted after an update event. */
export function updateSnapshot(): UpdateSnapshot {
  return snapshot.download || Date.now() < noticeUntil ? snapshot : { ...snapshot, message: null }
}

function sendSnapshot(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(UPDATE_CHANGED_CHANNEL, snapshot)
  }
}

/** Publish short update feedback to every app window. */
export function publishUpdateMessage(
  message: string | null,
  checking: boolean,
  isError?: boolean,
): void {
  noticeUntil = Date.now() + 3000
  snapshot = {
    ...snapshot,
    message,
    checking,
    isError: isError === true,
    revision: snapshot.revision + 1,
  }
  sendSnapshot()
}

/** Move the bar of the download notice. The revision stays, so a dismissed notice stays closed. */
export function publishDownloadProgress(percent: number): void {
  if (!snapshot.download) return
  snapshot = { ...snapshot, download: { percent } }
  sendSnapshot()
}

/** Expose the initialized controller to explicit Settings and palette checks. */
export function connectUpdateFeedback(value: PublicUpdateController): void {
  controller = value
  snapshot = { ...snapshot, available: true }
}

/**
 * Automatic checks stay quiet unless an update is found (downloading) or ready; explicit
 * checks and a started download report every outcome.
 */
export function publishUpdateStatus(status: UpdateStatus): void {
  const { download } = snapshot
  snapshot = {
    ...snapshot,
    download: status.kind === "downloading" ? (download ?? { percent: null }) : null,
  }
  if (status.kind === "ready") {
    manual = false
    publishUpdateMessage(`PI Lab ${status.version} is ready to install on restart.`, false)
  } else if (status.kind === "downloading") {
    manual = false
    publishUpdateMessage(
      `Downloading PI Lab ${status.version} in the background. It installs when you restart PI Lab.`,
      false,
    )
  } else if (manual || download) {
    const message =
      status.kind === "checking"
        ? "Checking for updates…"
        : status.kind === "idle"
          ? "PI Lab is up to date."
          : status.kind === "error"
            ? `Could not ${download ? "download the update" : "check for updates"}: ${status.message}`
            : status.kind === "restart-required"
              ? "Restart PI Lab to use the selected update channel."
              : `Waiting for a compatible update: ${status.reason}`
    publishUpdateMessage(message, status.kind === "checking", status.kind === "error")
    if (status.kind !== "checking") manual = false
  } else {
    snapshot = { ...snapshot, checking: status.kind === "checking" }
  }
}

/** Reuse an ongoing check and never replace a downloaded update. */
export async function checkForUpdates(): Promise<void> {
  if (!controller) {
    publishUpdateMessage(
      "Updates are available in public macOS releases. This build does not auto-update.",
      false,
    )
    return
  }
  manual = true
  const current = controller.current()
  if (
    current.kind === "ready" ||
    current.kind === "downloading" ||
    current.kind === "restart-required" ||
    current.kind === "checking"
  ) {
    publishUpdateStatus(current)
    return
  }
  await controller.checkAgain()
}
