import { WindowNotice } from "../notifications/WindowNotice"

/** Show the current update message in the window notice area. */
export function UpdateNotice({ message, isError }: { message: string; isError?: boolean }) {
  return (
    <WindowNotice
      message={message}
      role={isError ? "alert" : "status"}
      testId="update-notice"
      dismissLabel="Dismiss update notification"
    />
  )
}
