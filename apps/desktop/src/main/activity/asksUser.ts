/**
 * Whether an agent's message asks the user something: its last line ends with
 * a question mark (Markdown marks and quotes after it aside), or it has the
 * "NEED FROM YOU" marker.
 */
export function asksUser(message: string): boolean {
  if (/NEED FROM YOU/i.test(message)) return true
  const lastLine = message.trim().split("\n").at(-1) ?? ""
  return /[?？؟][\s*_`'"»”)\]]*$/.test(lastLine)
}
