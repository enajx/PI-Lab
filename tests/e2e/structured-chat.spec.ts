import { execFile, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  test,
} from "./fixtures/playwright"
import { connectServer, processAlive, readServerDiscovery } from "./fixtures/serverClient"

const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string
// biome-ignore lint/suspicious/noUndeclaredEnvVars: Optional packaged Alpha verification.
const packagedBinary = process.env.PI_LAB_PACKAGED_BINARY
const script = join(here, "fixtures", "structuredStandIn.cjs")

/** Hidden Electron, the real server and chat database, and a local ACP stand-in over pipes. */
for (const scenario of ["stream", "restart", "reactions", "steer", "models", "plots", "goal"])
  test(
    scenario === "goal"
      ? "Chat sets a goal from the Mode menu, pauses and resumes it, and shows when it is met"
      : scenario === "plots"
        ? "Chat plot menu copies, saves and reveals the displayed file"
        : scenario === "models"
          ? "Chat picks a recent model, remembers changes and opens the agent picker"
          : scenario === "steer"
            ? "Structured chat steers with Cmd+Enter or the delivery selector while keeping queued messages"
            : scenario === "reactions"
              ? "Chat sends emoji reactions immediately and displays the agent reaction"
              : scenario === "restart"
                ? "Structured chat recovers an unanswered request and queue after server crash"
                : "Structured chat streams and queues through agy ACP without a PTY",
    async () => {
      const restart = scenario === "restart"
      test.skip(process.platform === "win32", "The stand-in uses a POSIX executable")
      test.setTimeout(120_000)
      const root = await realpath(await mkdtemp(join(tmpdir(), "pi-lab-sc-")))
      const dataDir = join(root, "data")
      await mkdir(dataDir)
      const repo = join(root, "repo")
      const standIn = join(root, "agy")
      const log = join(dataDir, "messages")
      const gate = join(dataDir, "continue")
      let replacement: ReturnType<typeof spawn> | undefined
      let app: ElectronApplication | null = null
      let server: ReturnType<typeof connectServer> | undefined
      try {
        await promisify(execFile)("git", ["init", "-b", "main", repo])
        await writeFile(join(repo, "notes.md"), "# Notes\n")
        await writeFile(
          standIn,
          `#!/bin/sh\n${scenario === "models" ? 'if [ "$1" = models ]; then printf "gemini-4.1-pro\\ngemini-4.3-pro\\ngemini-4.3-neon-low\\ngemini-4.3-neon-high\\n"; exit 0; fi\n' : ""}exec '${process.execPath}' '${script}' '${log}' '${gate}' "$@"\n`,
          { mode: 0o755 },
        )
        app = await electron.launch({
          executablePath: packagedBinary ?? electronPath,
          args: packagedBinary ? [] : [join(desktop, "out", "main", "index.js")],
          env: {
            ...process.env,
            PI_LAB_TEST_MODE: "1",
            PI_LAB_TEST_HIDE_WINDOWS: "1",
            PI_LAB_DATA_DIR: dataDir,
            PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
            PI_LAB_TEST_OPEN_PROJECT: repo,
            GEMINI_HOME: join(dataDir, "gemini"),
            CODEX_HOME: join(dataDir, "codex"),
            CLAUDE_CONFIG_DIR: join(dataDir, "claude"),
          },
        })
        const window = await app.firstWindow()
        await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30000 })
        server = connectServer(dataDir)
        const { client } = server
        await client.settings.updateAgents.mutate({ executableOverrides: { gemini: standIn } })
        await window.getByTestId("project-item").click()
        if (scenario === "models") {
          const [project] = await client.projects.list.query()
          if (!project) throw new Error("Missing test project")
          await window.evaluate(
            (id) =>
              localStorage.setItem(
                `pi-lab.agentStart.local.${id}.gemini.structured`,
                JSON.stringify({ model: null }),
              ),
            project.id,
          )
        }
        await window.getByTestId("central-add-menu").click()
        await window.getByTestId("central-add-agent").click()
        const chooser = window.getByTestId("new-agent-dialog")
        await chooser.getByLabel("Gemini").locator("..").click()
        await expect(chooser.getByTestId("start-terminal")).toBeChecked()
        await chooser.getByTestId("start-chat").check()
        if (scenario === "models") {
          await expect(chooser.getByTestId("start-model")).toHaveValue("gemini-4.3-pro")
        }
        await chooser.getByRole("button", { name: "Start agent" }).click()
        const chat = window.getByTestId("chat-view")
        await expect(chat).toBeVisible({ timeout: 20000 })
        await expect(window.getByTestId("terminal")).toHaveCount(0)
        expect(await client.terminal.list.query()).toHaveLength(0)
        if (scenario === "models") {
          const model = chat.getByRole("combobox", { name: "Model", exact: true })
          await expect(model.locator("..").locator("img")).toBeVisible()
          await expect(chat.getByTitle("Change agent")).toHaveCount(0)
          await expect(model).toHaveValue("gemini-4.3-pro")
          await expect(model.locator("option:checked")).toHaveText("Gemini 4.3 Pro")
          const effort = chat.getByRole("combobox", { name: "Reasoning effort", exact: true })
          await expect(effort).toHaveCount(0)
          await model.selectOption({ label: "Gemini Neon" })
          await expect(effort.locator("option")).toHaveText(["low", "high"])
          await expect(effort.locator("option:checked")).toHaveText("low")
          await effort.selectOption({ label: "high" })
          await expect(effort.locator("option:checked")).toHaveText("high")
          await expect(model.locator("option:checked")).toHaveText("Gemini Neon")
          await window.getByTestId("central-add-menu").click()
          await window.getByTestId("central-add-agent").click()
          await chooser.getByLabel("Gemini").locator("..").click()
          await chooser.getByTestId("start-chat").check()
          await expect(chooser.getByTestId("start-effort")).toHaveValue("high")
          await expect(chooser.getByTestId("start-model").locator("option:checked")).toHaveText(
            "Gemini 4.3 Neon",
          )
          await chooser.getByRole("button", { name: "Cancel" }).click()
          await model.selectOption("gemini-4.1-pro")
          await expect(model).toHaveValue("gemini-4.1-pro")
          await expect(effort).toHaveCount(0)
          await chat.getByTestId("chat-input").fill("Unsent draft")
          await window.getByTestId("central-add-menu").click()
          await window.getByTestId("central-add-agent").click()
          await expect(chooser).toBeVisible()
          await chooser.getByLabel("Gemini").locator("..").click()
          await chooser.getByTestId("start-chat").check()
          await expect(chooser.getByTestId("start-model")).toHaveValue("gemini-4.1-pro")
          await chooser.getByRole("button", { name: "Cancel" }).click()
          await expect(chat.getByTestId("chat-input")).toHaveValue("Unsent draft")
          return
        }
        const selector = chat.getByRole("combobox", { name: "Mode", exact: true })
        await selector.selectOption("plan")
        await expect(selector).toHaveValue("plan")
        const input = chat.getByTestId("chat-input")
        if (scenario === "stream") {
          await expect(chat.getByRole("combobox", { name: "Model", exact: true })).toHaveValue(
            "gemini-4.3-pro",
          )
          await expect(chat.getByText("No messages yet.")).toHaveCount(0)
          await expect(chat.getByRole("button", { name: "Start dictation" })).toBeVisible()
          const pane = await chat.boundingBox()
          const box = await input.boundingBox()
          if (!pane || !box) throw new Error("Missing chat layout")
          const center = (box.y + box.height / 2 - pane.y) / pane.height
          expect(center).toBeGreaterThan(0.45)
          expect(center).toBeLessThan(0.65)
          await expect(chat.getByTestId("chat-state")).toHaveAccessibleName("Ready")
          await expect(chat.getByTestId("chat-state").locator("svg")).toHaveCount(0)
          await expect(chat.getByTestId("chat-state")).toHaveCSS("position", "absolute")
          const { engine } = await client.dictation.status.query()
          await chat.getByRole("button", { name: "Start dictation" }).click()
          if (engine.bundled) {
            await expect(window.getByTestId("dictation-pill")).toHaveAttribute(
              "data-phase",
              "prompt",
            )
          } else {
            await expect(window.getByTestId("dictation-error")).toBeVisible()
          }
          await window.keyboard.press("Escape")
          await expect(input).toBeFocused()
        }
        if (scenario === "plots") {
          const path = join(repo, "results", "my plot.png")
          await mkdir(dirname(path))
          const bytes = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            "base64",
          )
          await writeFile(path, bytes)
          const saved = join(root, "saved.png")
          // Intercept native UI and clipboard writes in this process only.
          await app.evaluate(({ clipboard, dialog, shell }, target) => {
            const record = (value: string) => Reflect.set(globalThis, "plotAction", value)
            clipboard.writeImage = (image) => {
              record(`image-${image.getSize().width}`)
            }
            clipboard.writeText = (text) => {
              record(`path-${text}`)
            }
            shell.showItemInFolder = (file) => {
              record(`show-${file}`)
            }
            dialog.showSaveDialog = async () => ({ canceled: false, filePath: target })
          }, saved)
          await input.fill("Plot")
          await input.press("Enter")
          const plot = chat.getByRole("img", { name: "A plot" })
          await expect(plot).toHaveJSProperty("naturalWidth", 1)
          const instance = app
          const action = async (name: string) => {
            await plot.click({ button: "right" })
            if (process.platform === "darwin")
              await expect(window.getByRole("menuitem", { name: "Open in Preview" })).toBeVisible()
            await window.getByRole("menuitem", { name, exact: true }).click()
          }
          for (const [name, expected] of [
            ["Copy Image", "image-1"],
            ["Copy Path", `path-${path}`],
            ["Reveal in Finder", `show-${path}`],
          ] as const) {
            await action(name)
            await expect
              .poll(() => instance.evaluate(() => Reflect.get(globalThis, "plotAction")))
              .toBe(expected)
          }
          await writeFile(path, "changed after rendering")
          await action("Save As…")
          await expect
            .poll(() => readFile(saved, "base64").catch(() => ""))
            .toBe(bytes.toString("base64"))
          return
        }
        if (scenario === "goal") {
          await selector.selectOption("goal")
          await expect(input).toHaveAttribute(
            "placeholder",
            "Describe the goal. The agent works until it is met.",
          )
          await input.fill("Tests pass")
          await chat.getByRole("button", { name: "Set goal" }).click()
          const row = chat.getByTestId("chat-goal")
          await expect(row).toContainText("Tests pass")
          await expect(row).toContainText("active")
          await expect(input).toHaveValue("")
          await expect(selector).toHaveValue("default")
          await expect(selector.locator('option[value="goal"]')).toHaveJSProperty("disabled", true)
          await expect.poll(() => readFile(log, "utf8")).toBe("/goal Tests pass\n")
          await row.getByRole("button", { name: "Pause" }).click()
          await expect(row).toContainText("paused")
          await expect(chat.getByTestId("chat-state")).toHaveText("Ready")
          await row.getByRole("button", { name: "Resume" }).click()
          await expect(row).toContainText("active")
          await writeFile(gate, "done")
          await expect(row).toContainText("complete")
          await expect(chat.getByTestId("chat-assistant")).toHaveText("All tests pass.")
          await row.getByRole("button", { name: "Clear" }).click()
          await expect(row).toHaveCount(0)
          await expect(selector.locator('option[value="goal"]')).toHaveJSProperty("disabled", false)
          expect(await readFile(log, "utf8")).toBe("/goal Tests pass\n/goal Tests pass\n")
          return
        }
        if (scenario === "steer") {
          await input.fill("First")
          await input.press("Enter")
          await expect(chat.getByTestId("chat-assistant")).toHaveText("Reading")
          await input.fill("Second")
          await input.press("Enter")
          const queued = chat.getByRole("list", { name: "Queued messages" })
          await expect(queued).toHaveText("Second")
          await input.fill("Steer now")
          await input.press("Meta+Enter")
          await expect.poll(() => readFile(log, "utf8")).toBe("First\nSteer now\n")
          const delivery = chat.getByRole("combobox", { name: "Message delivery" })
          await expect(delivery).toHaveValue("queue")
          const queue = chat.getByRole("button", { name: "Queue", exact: true })
          const steer = chat.getByRole("button", { name: "Steer", exact: true })
          await input.fill("Steer by click")
          await window.keyboard.down("Meta")
          await expect(steer).toBeVisible()
          await expect(delivery).toHaveValue("steer")
          await window.keyboard.up("Meta")
          await expect(queue).toBeVisible()
          await expect(delivery).toHaveValue("queue")
          await expect(input).toHaveValue("Steer by click")
          await window.keyboard.down("Meta")
          await steer.click({ timeout: 5000 })
          await window.keyboard.up("Meta")
          await expect(queue).toBeVisible()
          await expect.poll(() => readFile(log, "utf8")).toBe("First\nSteer now\nSteer by click\n")
          await delivery.selectOption("steer")
          await input.fill("Steer again")
          await window.keyboard.press("Meta")
          await expect(steer).toBeVisible()
          await steer.click({ timeout: 5000 })
          await expect
            .poll(() => readFile(log, "utf8"))
            .toBe("First\nSteer now\nSteer by click\nSteer again\n")
          await expect(queued).toHaveText("Second")
          return
        }
        if (scenario === "reactions") {
          await input.fill("React")
          await input.press("Enter")
          const question = chat.getByTestId("chat-assistant").first()
          await expect(question).toHaveText("Is the plot ready?")
          const shortcut = chat.getByRole("button", { name: "React with 👀" })
          await chat.getByTestId("chat-user").hover()
          await expect(shortcut).toHaveCSS("pointer-events", "none")
          await question.hover()
          await expect(shortcut).toHaveCSS("pointer-events", "auto")
          const replyBottom = await question.evaluate((node) => node.getBoundingClientRect().bottom)
          const shortcutTop = await shortcut.evaluate((node) => node.getBoundingClientRect().top)
          expect(shortcutTop).toBeGreaterThanOrEqual(replyBottom)
          await shortcut.click({ timeout: 5000 })
          await expect.poll(() => readFile(log, "utf8")).toBe("React\n👀\n")
          await expect(chat.getByTestId("chat-user")).toHaveText(["React"])
          await expect(chat.getByTestId("chat-assistant").last()).toHaveText("Received")
          await expect(chat.getByTestId("chat-reactions")).toHaveText(["🚀", "👀"])
          const reactionGap = await question.evaluate((reply) => {
            const reaction = reply.parentElement?.querySelector('[data-testid="chat-reactions"]')
            if (!reaction) throw new Error("Missing reaction under reply")
            return reaction.getBoundingClientRect().top - reply.getBoundingClientRect().bottom
          })
          expect(reactionGap).toBeGreaterThanOrEqual(0)
          expect(reactionGap).toBeLessThanOrEqual(8)
          await expect(chat.getByTestId("chat-work")).toHaveCount(0)
          await expect(chat.getByTestId("chat-state")).toHaveText("Working")
          const latest = chat.getByTestId("chat-assistant").last()
          await latest.hover()
          await chat.getByLabel("Edit shortcuts").last().click()
          await window.getByLabel("Replace 👎").click()
          await window.getByLabel("Search emoji").fill("octopus")
          await window.getByRole("dialog").getByText("🐙", { exact: true }).click()
          await expect(chat.getByLabel("React with 🐙")).toHaveCount(2)
          expect((await client.settings.get.query()).editor.chatReactionShortcuts).toEqual([
            "👍",
            "🐙",
            "❓",
            "🫣",
            "👀",
          ])
          await latest.hover()
          await chat.getByLabel("React with 🐙").last().click()
          await expect.poll(() => readFile(log, "utf8")).toBe("React\n👀\n🐙\n")
          await expect(chat.getByTestId("reaction-pending")).toHaveText("🐙")
          await writeFile(gate, "done")
          await expect(chat.getByTestId("chat-state")).toHaveText("Ready")
          await expect(chat.getByTestId("reaction-pending")).toHaveCount(0)
          await expect(chat.getByTestId("chat-reactions")).toHaveText(["🚀", "👀", "🐙"])
          return
        }
        await input.fill("First")
        const height = () => input.evaluate((box) => box.clientHeight)
        const singleLine = await height()
        await input.press("Shift+Enter")
        await expect(input).toHaveValue("First\n")
        expect.soft(await height()).toBeGreaterThan(singleLine)
        await input.press("Backspace")
        expect(await height()).toBe(singleLine)
        await input.press("Enter")
        const replies = chat.getByTestId("chat-assistant")
        await expect(replies).toHaveText(["Reading"])
        if (scenario === "stream") {
          await expect(chat.getByTestId("chat-state")).toHaveAccessibleName("Working")
          await expect(chat.getByTitle("Change agent")).toHaveCount(0)
          await expect(chat.getByText("Gemini", { exact: true })).toHaveCount(0)
          await expect(window.getByTestId("session-continue-with")).toHaveCount(0)
          await expect(chat.getByTestId("chat-state").locator("svg")).toHaveCount(0)
          await expect(chat.getByTestId("chat-state")).toHaveCSS("position", "absolute")
          const transcript = await replies.evaluate((reply) => {
            const { width, x } = reply.getBoundingClientRect()
            const pane = reply.closest('[data-testid="chat-view"]')?.getBoundingClientRect()
            if (!pane) throw new Error("Missing chat layout")
            const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
            return { width: width / rem, offset: x + width / 2 - (pane.x + pane.width / 2) }
          })
          expect(transcript.width).toBeLessThanOrEqual(36)
          expect(Math.abs(transcript.offset)).toBeLessThan(10)
        }
        await writeFile(gate, "resume")
        await expect(replies).toHaveText(["Reading notes"])
        const card = chat.getByTestId("chat-prompt-card")
        await expect(card).toContainText("Read notes?")
        await input.fill("Second")
        await chat.getByRole("button", { name: "Queue", exact: true }).click()
        await expect(chat.getByRole("list", { name: "Queued messages" })).toHaveText("Second")
        expect(await readFile(log, "utf8")).toBe("First\n")
        if (restart) {
          server.close()
          const before = readServerDiscovery(dataDir)
          if (!before) throw new Error("no server.json")

          // A crash, then a restart as launchd would do it (same environment, new port).
          process.kill(before.pid, "SIGKILL")
          await expect.poll(() => processAlive(before.pid), { timeout: 10_000 }).toBe(false)
          const serverEntry = join(desktop, "out", "main", "server.js")
          replacement = spawn(electronPath, [serverEntry], {
            detached: false,
            stdio: ["ignore", "ignore", "inherit"],
            env: {
              ...process.env,
              ELECTRON_RUN_AS_NODE: "1",
              PI_LAB_TEST_MODE: "1",
              PI_LAB_CHANNEL: "alpha",
              PI_LAB_DATA_DIR: dataDir,
              PI_LAB_PROFILE_DIR: dataDir,
              PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
              PI_LAB_PACKAGED: "0",
              PI_LAB_RESOURCES_DIR: join(desktop, "resources"),
              PI_LAB_BUILD: createHash("sha256")
                .update(readFileSync(serverEntry))
                .digest("hex")
                .slice(0, 16),
              PI_LAB_VERSION: "0.0.0",
              PI_LAB_SERVER_PORT: "0",
            },
          })

          await expect
            .poll(() => readServerDiscovery(dataDir)?.pid, { timeout: 15000 })
            .toBe(replacement.pid)
          server = connectServer(dataDir)
          await expect(chat).toContainText("PI Lab restarted before you answered", {
            timeout: 20000,
          })
          await expect(card).toContainText("Read notes again?")
          await expect(chat.getByRole("list", { name: "Queued messages" })).toHaveText("Second")
        }
        if (!restart) {
          await client.settings.updateEditor.mutate({ saveAgentChats: false })
          const [project] = await client.projects.list.query()
          if (!project) throw Error("Missing test project")
          await expect(
            client.sessions.start.mutate({
              agentId: "gemini",
              projectId: project.id,
              origin: "project",
              sessionMode: "chat",
            }),
          ).rejects.toThrow(/requires chat saving/)
        }
        await card.getByRole("button", { name: "Allow once" }).click()
        await expect(replies).toHaveText(["Reading notes", "Allowed", "Queued reply"])
        await expect(chat.getByTestId("chat-user")).toHaveText(
          restart ? ["First", /PI Lab restarted during/, "Second"] : ["First", "Second"],
        )
        await expect(chat.getByTestId("chat-state")).toHaveText("Ready")
        // The window footer shows the usage, without the agent's name or a second Dictation.
        const windowFooter = window.getByTestId("window-status-bar")
        const footer = window.getByTestId("editor-status-bar")
        await expect(windowFooter).toContainText("Context 3% used")
        await expect(windowFooter.getByTestId("chat-usage")).toBeInViewport({ ratio: 1 })
        // A narrow window still has room for it.
        for (const width of [900, 1000, 1280]) {
          await app.evaluate(({ BrowserWindow }, width) => {
            BrowserWindow.getAllWindows()[0]?.setSize(width, 800)
          }, width)
          await expect.poll(() => window.evaluate(() => innerWidth)).toBe(width)
          const room = await windowFooter.getByTestId("chat-usage").evaluate((usage) => {
            const next = usage.closest("footer")?.lastElementChild?.getBoundingClientRect()
            const { left, right } = usage.getBoundingClientRect()
            const branch = document.querySelector('[data-testid="status-bar-branch"]')
            if (!next || !branch) throw new Error("Missing footer items")
            return {
              cut: usage.scrollWidth > usage.clientWidth,
              beforeControls: right <= next.left,
              afterBranch: left >= branch.getBoundingClientRect().right,
            }
          })
          expect.soft(room, `${width}px`).toEqual({
            cut: false,
            beforeControls: true,
            afterBranch: true,
          })
        }
        await expect(windowFooter).not.toContainText("Gemini")
        await expect(footer).toHaveCount(0)
        await expect(window.getByTestId("agent-session-dictation")).toHaveCount(0)
        await expect(chat).not.toContainText("30540")
        await expect(windowFooter).not.toContainText("weekly")
        const muted = await windowFooter
          .getByTestId("status-bar-version")
          .evaluate((button) => getComputedStyle(button).color)
        await window.getByRole("button", { name: "Hide status bar" }).click()
        await expect(footer.getByTestId("editor-status-label")).toContainText("Gemini")
        await expect(footer).toContainText("Context 3% used")
        if (process.platform === "darwin") {
          const agentColor = await footer
            .getByTestId("editor-status-label")
            .evaluate((label) => getComputedStyle(label).color)
          expect(agentColor).not.toBe(muted)
          await expect(footer.getByTestId("chat-usage")).toHaveCSS("color", agentColor)
          await expect(footer.getByTestId("agent-session-dictation")).toHaveCSS("color", agentColor)
          await footer.getByTestId("agent-session-dictation").click()
          await expect(footer.getByRole("dialog", { name: "Dictation" })).toBeVisible()
          await window.keyboard.press("Escape")
        }
        await expect(card).toHaveCount(0)
        await expect(chat.getByRole("list", { name: "Queued messages" })).toHaveCount(0)
        expect(await readFile(log, "utf8")).toBe(
          restart ? "First\nResume\nSecond\n" : "First\nSecond\n",
        )
        expect(await server.client.terminal.list.query()).toHaveLength(0)
        if (!restart) {
          await client.settings.updateEditor.mutate({ saveAgentChats: true })
          await expect(window.getByText("Switch to terminal mode")).toHaveCount(0)
          await window.getByTestId("nav-settings").click()
          await window.getByTestId("settings-nav-experimental").click()
          await window.getByTestId("settings-switch-chat").click()
          await window.getByTestId("settings-back").click()
          await window.getByRole("button", { name: "Switch to terminal mode" }).click()
          await expect(window.getByTestId("terminal")).toBeVisible()
          await expect(footer).not.toContainText("Context 3% used")
          if (process.platform === "darwin") {
            await expect(footer.getByTestId("agent-session-dictation")).toBeVisible()
          }
          await window.getByTestId("nav-settings").click()
          await window.getByTestId("settings-nav-appearance").click()
          await window.getByTestId("settings-status-bar").click()
          await window.getByTestId("settings-back").click()
          await expect(window.getByTestId("terminal")).toBeVisible()
          await expect(footer).toHaveCount(0)
          await expect
            .poll(async () => readFile(log, "utf8"))
            .toContain("Terminal synthetic-session")
          await expect.poll(async () => (await client.terminal.list.query()).length).toBe(1)
          await expect(window.getByTestId("terminal-compose-toggle")).toHaveCount(0)
          await expect(window.getByTestId("terminal-compose-input")).toHaveCount(0)
          await expect(window.getByTestId("session-view-chat")).toHaveCount(0)
          await window.getByRole("button", { name: "Switch to structured chat" }).click()
          await expect(replies).toHaveText(["Reading notes", "Allowed", "Queued reply"])
          await expect(chat.getByTestId("chat-user")).toHaveText(["First", "Second"])
          expect((await client.terminal.list.query()).filter((s) => s.alive)).toHaveLength(0)
        }
      } finally {
        await server?.close()
        await app?.close()
        if (replacement?.exitCode === null) replacement.kill()
        await rm(root, { recursive: true, force: true })
      }
    },
  )
