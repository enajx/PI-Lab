import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  CLOSE_TAB_REQUEST_CHANNEL,
  CLOSE_TAB_RESPONSE_CHANNEL,
  type CloseTabBridge,
} from "../../shared/closeTab"
import { INTERFACE_LANGUAGE_CHANNEL } from "../../shared/interfaceLanguage"
import {
  SHUTDOWN_REQUEST_CHANNEL,
  SHUTDOWN_RESPONSE_CHANNEL,
  type ShutdownBridge,
} from "../../shared/shutdown"

const electron = vi.hoisted(() => ({
  expose: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
  send: vi.fn(),
  sendSync: vi.fn(() => false),
}))

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: electron.expose },
  ipcRenderer: {
    on: electron.on,
    removeListener: electron.removeListener,
    send: electron.send,
    sendSync: electron.sendSync,
  },
  webFrame: { setZoomFactor: vi.fn() },
}))
vi.mock("trpc-electron/main", () => ({ ELECTRON_TRPC_CHANNEL: "electron-trpc" }))

/** Import the real preload with mocked Electron; native isolation is covered by E2E. */
async function loadPreload(mainFrame: boolean): Promise<void> {
  vi.stubGlobal(
    "process",
    new Proxy(process, {
      get: (target, property) =>
        property === "isMainFrame" ? mainFrame : Reflect.get(target, property),
    }),
  )
  vi.stubGlobal("location", { pathname: "/index.html" })
  await import("../../preload/index")
}

describe("shutdown preload bridge with mocked Electron", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })
  afterEach(() => vi.unstubAllGlobals())

  test("subscriptions validate requests, hide Electron events, and remove their exact listener", async () => {
    await loadPreload(true)
    const exposed = electron.expose.mock.calls.find(([name]) => name === "piLab")?.[1] as {
      shutdown: ShutdownBridge
    }
    expect(exposed.shutdown).toBeDefined()
    const listener = vi.fn()
    const unsubscribe = exposed.shutdown.subscribe(listener)
    expect(electron.on.mock.calls[0]?.[0]).toBe(SHUTDOWN_REQUEST_CHANNEL)
    const receive = electron.on.mock.calls[0]?.[1] as (event: unknown, value: unknown) => void
    receive({ secret: "Electron event" }, { requestId: "one", intent: "quit", extra: "hidden" })
    receive({}, { requestId: "one", intent: "other" })
    receive({}, null)
    expect(listener).toHaveBeenCalledExactlyOnceWith({ requestId: "one", intent: "quit" })
    unsubscribe()
    expect(electron.removeListener).toHaveBeenCalledExactlyOnceWith(
      SHUTDOWN_REQUEST_CHANNEL,
      receive,
    )
  })

  test("responses use only the typed response channel and payload", async () => {
    await loadPreload(true)
    const exposed = electron.expose.mock.calls.find(([name]) => name === "piLab")?.[1] as {
      shutdown: ShutdownBridge
    }
    exposed.shutdown.respond({ requestId: "one", allow: true })
    exposed.shutdown.respond({ requestId: "one", allow: "invalid" } as unknown as Parameters<
      ShutdownBridge["respond"]
    >[0])
    expect(electron.send).toHaveBeenCalledExactlyOnceWith(SHUTDOWN_RESPONSE_CHANNEL, {
      requestId: "one",
      allow: true,
    })
  })

  test("close-tab bridge validates requests and sends only typed answers", async () => {
    await loadPreload(true)
    const exposed = electron.expose.mock.calls.find(([name]) => name === "piLab")?.[1] as {
      closeTab: CloseTabBridge
    }
    const listener = vi.fn()
    const unsubscribe = exposed.closeTab.subscribe(listener)
    const [channel, receive] = electron.on.mock.calls.find(
      ([name]) => name === CLOSE_TAB_REQUEST_CHANNEL,
    ) as [string, (event: unknown, value: unknown) => void]
    expect(channel).toBe(CLOSE_TAB_REQUEST_CHANNEL)
    receive({ secret: "Electron event" }, { requestId: "one", extra: "hidden" })
    receive({}, { requestId: "" })
    expect(listener).toHaveBeenCalledExactlyOnceWith({ requestId: "one" })
    unsubscribe()
    expect(electron.removeListener).toHaveBeenCalledWith(CLOSE_TAB_REQUEST_CHANNEL, receive)
    exposed.closeTab.respond({ requestId: "one", handled: true })
    exposed.closeTab.respond({ requestId: "one", handled: "yes" } as unknown as Parameters<
      CloseTabBridge["respond"]
    >[0])
    expect(electron.send).toHaveBeenCalledExactlyOnceWith(CLOSE_TAB_RESPONSE_CHANNEL, {
      requestId: "one",
      handled: true,
    })
  })

  test("child frames receive no preload bridge", async () => {
    await loadPreload(false)
    expect(electron.expose).not.toHaveBeenCalled()
  })

  test("interface language bridge sends only supported codes to main", async () => {
    await loadPreload(true)
    const exposed = electron.expose.mock.calls.find(([name]) => name === "piLab")?.[1] as {
      setInterfaceLanguage: (language: string) => void
    }
    exposed.setInterfaceLanguage("ar")
    exposed.setInterfaceLanguage("invalid")
    expect(electron.send).toHaveBeenCalledExactlyOnceWith(INTERFACE_LANGUAGE_CHANNEL, "ar")
  })
})
