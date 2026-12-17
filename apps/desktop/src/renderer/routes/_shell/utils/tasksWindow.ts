/**
 * True in the Tasks window (the Tasks tab's "Open in new window"): Electron main
 * loads that window's page with `?window=tasks` (main/window/mainWindow.ts).
 */
export function isTasksWindow(): boolean {
  if (typeof window === "undefined") return false
  return new URLSearchParams(window.location.search).get("window") === "tasks"
}
