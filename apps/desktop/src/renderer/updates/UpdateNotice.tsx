import type { UpdateSnapshot } from "../../shared/updates"
import { WindowNotice } from "../notifications/WindowNotice"

/** Show the current update message in the window notice area. */
export function UpdateNotice({
  message,
  isError,
  download,
}: {
  message: string
  isError: boolean
  download: UpdateSnapshot["download"]
}) {
  return (
    <WindowNotice
      message={message}
      role={isError ? "alert" : "status"}
      testId="update-notice"
      dismissLabel="Dismiss update notification"
      progress={download ?? undefined}
    />
  )
}
