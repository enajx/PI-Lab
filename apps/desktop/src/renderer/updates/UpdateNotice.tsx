import { WindowNotice } from "../notifications/WindowNotice"

/** Show the current update message in the window notice area. */
export function UpdateNotice({ message }: { message: string }) {
  return (
    <WindowNotice
      message={message}
      role="status"
      testId="update-notice"
      dismissLabel="Dismiss update notification"
    />
  )
}
