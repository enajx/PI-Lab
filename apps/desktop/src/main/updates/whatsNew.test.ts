import { EventEmitter } from "node:events"
import { afterEach, expect, test, vi } from "vitest"

import { showWhatsNew } from "./whatsNew"

const release = {
  tag_name: "v1.2.3-beta",
  name: "PI Lab 1.2.3 Beta",
  body: "Intro\n\n### What's new\n\n- Save **agent chats**.\n\n### Included changes\n- Internal fixes",
}
const getFocusedWindow = vi.hoisted(() => vi.fn())
const showMessageBox = vi.hoisted(() => vi.fn(async () => ({ response: 0 })))
const openExternal = vi.hoisted(() => vi.fn(async () => undefined))

vi.mock("electron", () => ({
  app: { isHidden: () => false },
  BrowserWindow: { getFocusedWindow, getAllWindows: () => [] },
  dialog: { showMessageBox },
  shell: { openExternal },
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

test("shows the installed release highlights and opens the full notes on request", async () => {
  const fetch = vi.fn(async () => Response.json(release))
  vi.stubGlobal("fetch", fetch)
  await showWhatsNew("1.2.3-beta")
  expect(fetch).toHaveBeenCalledWith(
    "https://api.github.com/repos/enajx/PI-Lab/releases/tags/v1.2.3-beta",
    expect.anything(),
  )
  expect(showMessageBox).toHaveBeenCalledWith(
    expect.objectContaining({ message: release.name, detail: "• Save agent chats." }),
  )
  expect(openExternal).toHaveBeenCalledWith(
    "https://github.com/enajx/PI-Lab/releases/tag/v1.2.3-beta",
  )
})

test("shows the latest public release when the version has no matching release", async () => {
  const fetch = vi.fn(async (url: string) =>
    url.includes("/tags/") ? new Response(null, { status: 404 }) : Response.json([release]),
  )
  vi.stubGlobal("fetch", fetch)
  await showWhatsNew("1.2.4")
  expect(fetch).toHaveBeenLastCalledWith(
    "https://api.github.com/repos/enajx/PI-Lab/releases?per_page=1",
    expect.anything(),
  )
  expect(showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: release.name }))
})

test("keeps the releases link available when GitHub cannot be reached", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Offline")))
  await showWhatsNew("1.2.3-beta")
  expect(showMessageBox).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Could not load release notes from GitHub." }),
  )
  expect(openExternal).toHaveBeenCalledWith("https://github.com/enajx/PI-Lab/releases")
})

test("uses the native fallback when a mocked visible renderer does not answer", async () => {
  vi.useFakeTimers()
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Offline")))
  const send = vi.fn()
  getFocusedWindow.mockReturnValueOnce({
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    webContents: {
      isDestroyed: () => false,
      isCrashed: () => false,
      isLoadingMainFrame: () => false,
      mainFrame: { ipc: new EventEmitter() },
      send,
    },
  })
  const request = showWhatsNew("1.2.3-beta")
  await vi.advanceTimersByTimeAsync(1)
  expect(send).toHaveBeenCalledOnce()
  expect(showMessageBox).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(3_000)
  await request
  expect(showMessageBox).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Could not load release notes from GitHub." }),
  )
})
