import { randomInt } from "node:crypto"
import { delimiter, dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { resolveDataDir } from "@pi-lab/local-db"
import { isPortInUse } from "@pi-lab/port-scanner"
import { observable } from "@trpc/server/observable"
import { z } from "zod"
import { findDocumentTool, WELL_KNOWN_TOOL_DIRS } from "../../../documents/tools"
import { ProcessGroup } from "../../../runtime/processGroup"
import { bundledTemplate } from "../../../slides/template"
import type { AppContext } from "../../context"
import { publicProcedure } from "../../trpc"
import { resolveDeck } from "./files"

const host = "127.0.0.1"
const inputSchema = z.object({ projectId: z.string().min(1), relPath: z.string().min(1) })

/** The editor expects its helper on the next port after the preview. */
async function previewPort(): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const port = randomInt(10000, 24000) * 2
    if (!(await isPortInUse(port, host)) && !(await isPortInUse(port + 1, host))) return port
  }
  throw new Error("No free ports for the Slides preview and editor.")
}

/** Start only while the renderer subscribes. Quarto refreshes after the helper writes slides.qmd. */
function preview(ctx: AppContext, input: z.infer<typeof inputSchema>) {
  return observable<{ url: string }, Error>((emit) => {
    const groups: ProcessGroup[] = []
    let closed = false
    let log = ""
    const stop = (): void => {
      if (closed) return
      closed = true
      for (const group of groups) void group.stop(3000)
    }
    const fail = (error: Error): void => {
      if (closed) return
      stop()
      emit.error(error)
    }
    async function start(): Promise<void> {
      const cwd = dirname(await resolveDeck(ctx.db, input.projectId, input.relPath))
      const login = await ctx.getAgentLaunchEnvironment()
      const quarto = await findDocumentTool(
        "quarto",
        join(resolveDataDir(), "tools"),
        login,
        WELL_KNOWN_TOOL_DIRS,
      )
      if (!quarto) throw new Error("Install Quarto in Settings > Document tools to preview slides.")
      if (quarto.error) throw new Error(quarto.error)
      // An empty string is truthy in Lua, suppressing the detached file editor,
      // and false in Python, keeping edits in this subscription’s own helper.
      const env = {
        ...login,
        SLIDES_FILE_EDITOR: "",
        PATH: [dirname(quarto.path), login.PATH].join(delimiter),
      }
      const port = await previewPort()
      if (closed) return
      const assets = dirname(bundledTemplate())
      const url = `http://${host}:${port}/`
      const helper = `http://${host}:${port + 1}/ping`
      const launch = (command: string, args: string[], label: string): void => {
        const group = new ProcessGroup(command, args, { cwd, env })
        groups.push(group)
        const output = (chunk: Buffer): void => {
          log = (log + chunk.toString()).slice(-8192)
        }
        group.child.stdout.on("data", output)
        group.child.stderr.on("data", output)
        group.child.once("error", fail)
        void group.exited.then(() => fail(new Error(`${label} stopped.\n${log.trim()}`)))
      }
      launch(
        "python3",
        [join(assets, "scripts", "deck-server.py"), String(port + 1), String(port)],
        "Slides editor (Python 3)",
      )
      launch(
        quarto.path,
        [
          "preview",
          "slides.qmd",
          "--to",
          "revealjs",
          "--no-browser",
          "--host",
          host,
          "--port",
          String(port),
          "--include-before-body",
          join(assets, "pilab-editor.html"),
        ],
        "Quarto preview",
      )
      const deadline = Date.now() + 15 * 60_000
      while (!closed && Date.now() < deadline) {
        if (log.includes(`:${port}/`) && (await readPage(helper)) === "ok") {
          const html = await readPage(url)
          if (html !== null) {
            if (!/window\.EDIT_SRC\s*=\s*\{\s*hash:\s*"[^"]+"/.test(html)) {
              throw new Error(
                "This deck has no slides-reveal editor metadata. Add .slides-reveal/theme/edit-map.lua to the filters in slides.qmd or create a new deck from the template.",
              )
            }

            if (!closed) emit.next({ url })
            return
          }
        }
        await delay(150)
      }
      if (!closed) throw new Error(`Slides preview timed out.\n${log.trim()}`)
    }
    void start().catch(fail)
    return stop
  })
}

/** Quarto can print its URL before it begins accepting requests. */
async function readPage(url: string): Promise<string | null> {
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) }).catch(() => null)
  if (!response) return null
  if (!response.ok) throw new Error(`Slides preview failed (HTTP ${response.status}).`)
  return response.text()
}

export const previewProcedures = {
  preview: publicProcedure.input(inputSchema).subscription(({ ctx, input }) => preview(ctx, input)),
}
