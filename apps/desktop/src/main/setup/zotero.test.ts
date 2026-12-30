import { describe, expect, test } from "vitest"
import { detectLocalZotero, type SetupFetch, type ZoteroFolder } from "./zotero"

const folder: ZoteroFolder = { dataDir: "/Users/test/Zotero", linkedFilesDir: null }
const closed: SetupFetch = async () => {
  throw new Error("connection refused")
}
/** Detection on a computer where only `paths` exist. */
const detect = (httpFetch: SetupFetch, platform: NodeJS.Platform, paths: string[]) =>
  detectLocalZotero(httpFetch, platform, "/Users/test", folder, async (path) =>
    paths.includes(path),
  )

describe("detectLocalZotero", () => {
  test("Zotero with its local API turned off is running", async () => {
    const apiOff: SetupFetch = async (input) =>
      String(input) === "http://localhost:23119/connector/ping"
        ? new Response("Zotero is running")
        : new Response("Local API is not enabled", { status: 403 })
    expect(await detect(apiOff, "darwin", [])).toBe("running")
  })

  test("tells a closed Zotero with a library, a bare app, and no Zotero apart", async () => {
    const app = "/Applications/Zotero.app"
    expect(await detect(closed, "darwin", [app, "/Users/test/Zotero/zotero.sqlite"])).toBe("ready")
    expect(await detect(closed, "darwin", [app])).toBe("installed")
    expect(await detect(closed, "linux", [])).toBe("not-found")
  })
})
