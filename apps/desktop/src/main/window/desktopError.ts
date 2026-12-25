import { randomUUID } from "node:crypto"
import { app, BrowserWindow, dialog, type IpcMainEvent } from "electron"
import {
  DESKTOP_ERROR_CHANNEL,
  DESKTOP_ERROR_SHOWN_CHANNEL,
  type DesktopError,
} from "../../shared/desktopError"

const ACK_TIMEOUT_MS = 2_000

/** A minimized window or one still loading cannot reliably display an error. */
function canShowNotice(window: BrowserWindow): boolean {
  return (
    (process.platform !== "darwin" || !app.isHidden()) &&
    !window.isDestroyed() &&
    window.isVisible() &&
    !window.isMinimized() &&
    !window.webContents.isDestroyed() &&
    !window.webContents.isCrashed() &&
    !window.webContents.isLoadingMainFrame()
  )
}

/** Ask one visible window and wait for its main frame to render the notice. */
export async function sendDesktopError(
  message: string,
  releaseLinkLabel: string | null,
): Promise<boolean> {
  const focused = BrowserWindow.getFocusedWindow()
  const target =
    focused && canShowNotice(focused) ? focused : BrowserWindow.getAllWindows().find(canShowNotice)
  if (!target) return false
  const notice: DesktopError = {
    id: randomUUID(),
    message,
    releaseLinkLabel,
    deadline: Date.now() + ACK_TIMEOUT_MS,
  }
  return new Promise<boolean>((resolve) => {
    const ipc = target.webContents.mainFrame.ipc
    const timer = setTimeout(() => finish(false), ACK_TIMEOUT_MS)
    function finish(shown: boolean): void {
      clearTimeout(timer)
      ipc.removeListener(DESKTOP_ERROR_SHOWN_CHANNEL, receive)
      resolve(shown)
    }
    const receive = (_event: IpcMainEvent, id: unknown): void => {
      if (id === notice.id) finish(canShowNotice(target))
    }
    ipc.on(DESKTOP_ERROR_SHOWN_CHANNEL, receive)
    target.webContents.send(DESKTOP_ERROR_CHANNEL, notice)
  }).catch((error: unknown) => {
    console.error("[pi-lab] could not send the error to the window:", error)
    return false
  })
}

/** Keep a native fallback when the app runs in the background or the renderer is stuck. */
export function showDesktopError(title: string, detail: string): void {
  void sendDesktopError(`${title}\n${detail}`, null).then((shown) => {
    if (!shown) dialog.showErrorBox(title, detail)
  })
}
