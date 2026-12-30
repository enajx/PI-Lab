import { mkdir, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { Unsubscribable } from "@trpc/server/observable"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { piLabToolPath } from "../../../documents/tools"
import { createHarness, type Harness } from "../../testHarness"

let h: Harness
let subscription: Unsubscribable | undefined
let input: { projectId: string; relPath: string }
vi.mock("../../../slides/template", () => ({ bundledTemplate: () => join(h.dataDir, "template") }))

/** Tiny HTTP servers stand in for Quarto and the deck editor. */
const server = `
const http = require("node:http")
const port = Number(process.argv[2])
const mapped = !require("node:fs").readFileSync("slides.qmd","utf8").includes("plain")
http.createServer((req, res) => res.end(req.url === "/ping" ? "ok" : mapped ? '<script>window.EDIT_SRC = {hash: "1234"}</script>' : "<h1>plain</h1>"))
  .listen(port,"127.0.0.1",()=>console.log("Listening on http://127.0.0.1:"+port+"/"))
`

/** Place a command in the harness with no dependency on a system Quarto installation. */
async function script(path: string, command: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `#!/bin/sh\n${command}\n`, { mode: 0o755 })
}

beforeEach(async () => {
  h = await createHarness([], {
    daemon: "lazy",
    getAgentLaunchEnvironment: async () => ({ PATH: `${h.dataDir}:/usr/bin:/bin` }),
  })
  const project = await h.caller.projects.open({ path: h.repoDir })
  input = { projectId: project.id, relPath: "slides/Talk/slides.qmd" }
  const deck = join(h.repoDir, input.relPath)
  await mkdir(dirname(deck), { recursive: true })
  await writeFile(deck, "# Hello")
  const file = join(h.dataDir, "server.cjs")
  await writeFile(file, server)
  await script(join(h.dataDir, "python3"), `exec "${process.execPath}" "${file}" "$2"`)
  await script(
    piLabToolPath(join(h.dataDir, "tools"), "quarto"),
    `
if [ "$1" = "--version" ]; then echo 1.11; exit; fi
if grep -q BAD slides.qmd; then echo "invalid source" >&2; exit 1; fi
while [ "$1" != "--port" ] && [ "$#" -gt 0 ]; do shift; done
exec "${process.execPath}" "${file}" "$2"`,
  )
})
afterEach(async () => {
  subscription?.unsubscribe()
  subscription = undefined
  await h.dispose()
})

async function openPreview(): Promise<string> {
  const preview = await h.caller.science.slides.preview(input)
  return new Promise((resolve, reject) => {
    subscription = preview.subscribe({ next: ({ url }) => resolve(url), error: reject })
  })
}

test("Slides preview starts both stand-ins and closes both when the user leaves", async () => {
  const url = await openPreview()
  const helper = `http://127.0.0.1:${Number(new URL(url).port) + 1}/ping`
  expect((await fetch(url)).ok).toBe(true)
  expect((await fetch(helper)).ok).toBe(true)
  subscription?.unsubscribe()
  await expect
    .poll(async () =>
      Promise.all(
        [url, helper].map((address) =>
          fetch(address).then(
            () => true,
            () => false,
          ),
        ),
      ),
    )
    .toEqual([false, false])
})

test("Slides preview exposes rendering errors from the stand-in Quarto", async () => {
  await writeFile(join(h.repoDir, input.relPath), "BAD")
  await expect(openPreview()).rejects.toThrow(/invalid source/)
})

test("Slides preview explains missing editor metadata in a plain deck rendered by the stand-in", async () => {
  await writeFile(join(h.repoDir, input.relPath), "# plain")
  await expect(openPreview()).rejects.toThrow(/edit-map.lua/)
})
