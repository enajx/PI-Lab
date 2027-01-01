import { execFile } from "node:child_process"
import { statSync } from "node:fs"
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { gunzipSync } from "node:zlib"
import { waitForAgentReady } from "./fixtures/chatProfile"
import { expectLowerRight } from "./fixtures/notices"
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "./fixtures/playwright"
import { savedItems } from "./fixtures/savedChat"
import { connectServer, installChatHooks } from "./fixtures/serverClient"

const execFileAsync = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, "..", "..", "apps", "desktop")
const electronPath = createRequire(join(desktop, "package.json"))("electron") as string
const standInScript = join(here, "fixtures", "chatStandIn.cjs")

const PROVIDERS = [
  {
    format: "claude",
    agentId: "claude-code",
    label: "Claude Code",
    tool: "Bash",
    readStep: "Read: notes.md",
    approve: "Yes, and auto-accept edits",
  },
  {
    format: "codex",
    agentId: "codex",
    label: "Codex",
    tool: "shell",
    readStep: "shell: cat notes.md",
    approve: "Yes, implement this plan",
  },
] as const

/**
 * Chat view of a terminal agent session, for each provider format. Real built
 * app (hidden windows, own data folder, daemon socket, Claude config folder
 * and Codex home in a temp folder). The agent's executable is pinned in
 * Settings to a stand-in (fixtures/chatStandIn.cjs, run by this test's Node)
 * that draws a TUI-like screen, writes a transcript in the provider's format,
 * runs the hooks installed through setup and answers keypresses. No
 * real agent starts and no API key is used.
 */
for (const provider of PROVIDERS) {
  test(`${provider.label}: names and manages a terminal chat from its Project tab`, async () => {
    test.skip(process.platform === "win32", "Stand-in agent and daemon cleanup are POSIX")
    test.setTimeout(240_000)
    const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-cv-")))
    const repoDir = join(dataDir, "repo")
    const standIn = join(dataDir, "stand-in")
    let app: ElectronApplication | null = null
    try {
      await execFileAsync("git", ["init", "-b", "main", repoDir])
      await writeFile(join(repoDir, "notes.md"), "# Notes\n")
      await execFileAsync("git", ["-C", repoDir, "add", "."])
      await execFileAsync("git", [
        "-C",
        repoDir,
        "-c",
        "user.name=PI Lab Test",
        "-c",
        "user.email=test@pi-lab.local",
        "commit",
        "-m",
        "fixture",
      ])
      await writeFile(
        standIn,
        `#!/bin/sh\nprintf '%s\\n' "$@" > '${dataDir}/argv.log'\nexec '${process.execPath}' '${standInScript}' ${provider.format} "$@"\n`,
      )
      await chmod(standIn, 0o755)

      const launch = (retain: boolean) =>
        electron.launch({
          executablePath: electronPath,
          args: [join(desktop, "out", "main", "index.js")],
          env: {
            ...process.env,
            PI_LAB_TEST_MODE: "1",
            PI_LAB_TEST_RETAIN_DAEMON: retain ? "1" : "0",
            PI_LAB_TEST_HIDE_WINDOWS: "1",
            PI_LAB_DATA_DIR: dataDir,
            PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
            PI_LAB_TEST_OPEN_PROJECT: repoDir,
            CLAUDE_CONFIG_DIR: join(dataDir, "claude-config"),
            CODEX_HOME: join(dataDir, "codex-home"),
            STAND_IN_KEY_LOG: join(dataDir, "keys.log"),
          },
        })
      app = await launch(true)
      const window = await app.firstWindow()
      await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
      const pinned = connectServer(dataDir)
      await installChatHooks(pinned.client, dataDir, provider.agentId)
      await pinned.client.settings.updateAgents.mutate({
        executableOverrides: { [provider.agentId]: standIn },
      })
      await pinned.client.settings.updateEditor.mutate({ structuredChat: true })
      pinned.close()

      await window.getByTestId("project-item").click()
      await startAgent(window, provider.label, "chat")
      await expect(window.getByTestId("session-view-chat")).toHaveCount(0)
      await expect(window.getByText("Switch to structured chat")).toHaveCount(0)
      const terminal = window.locator('[data-testid="terminal"]:visible')
      await waitForAgentReady(terminal, provider.label)

      const argv = (await readFile(join(dataDir, "argv.log"), "utf8")).trim().split("\n")
      expect(argv).not.toContain("--settings")
      expect(argv.some((arg) => arg.startsWith("hooks="))).toBe(false)
      if (provider.format === "codex") expect(argv).toContain("--no-daemon")

      const sessionId = (await terminal.getAttribute("data-session-id")) ?? ""
      const connection = connectServer(dataDir)
      await connection.client.terminal.write.mutate({ sessionId, data: "hello" })
      await window.waitForTimeout(600)
      await connection.client.terminal.write.mutate({ sessionId, data: "\r" })
      connection.close()
      await expect(terminal).toContainText("Hello from the stand-in")
      const tab = window.locator('[data-testid="central-tab"][data-tab-kind="agent"]')
      await expect(tab).toContainText("hello")
      const sidebarSession = window.getByTestId("project-session")
      await expect(sidebarSession).toContainText("hello")
      await sidebarSession.click({ button: "right" })
      await expect(window.getByRole("menu", { name: "Session actions" })).toBeVisible()
      await window.getByRole("menuitem", { name: "Rename" }).click()
      const sidebarName = window.getByTestId("project-sessions").getByLabel("Session name")
      await expect(sidebarName).toBeFocused()
      await sidebarName.fill("Weather report")
      await sidebarName.press("Enter")
      await expect(sidebarSession).toContainText("Weather report")
      await expect(tab).toContainText("Weather report")
      await tab.getByTestId("central-tab-select").press("Shift+F10")
      await window.getByRole("menuitem", { name: "Rename" }).click()
      const name = tab.getByRole("textbox", { name: "Session name" })
      await expect(name).toBeFocused()
      await name.fill("Weather station")
      await name.press("Enter")
      await expect(tab).toContainText("Weather station")
      const file = join(dataDir, "chats.db")
      const saved = () => savedItems(dataDir)
      expect(statSync(file).mode & 0o777).toBe(0o600)
      await expect.poll(() => saved().length).toBe(4)
      const items = saved()
      expect(items.map((row: { kind: string }) => row.kind)).toEqual([
        "user",
        "thinking",
        "tool-call",
        "assistant",
      ])
      expect(items[0]?.text).toBe("hello")
      expect(gunzipSync(items[2]?.tool_result ?? Buffer.alloc(0)).toString()).toBe(
        "# Notes".repeat(12000),
      )
      expect(items[3]?.text).toBe("Hello from the stand-in")
      const [folder] = await readdir(join(dataDir, "agent-hooks"))
      await expect(sidebarSession).toContainText("Weather station")
      if (provider.format === "claude") {
        await window.getByTestId("nav-dashboard").click()
        await expect(tab).toHaveCount(0)
        await sidebarSession.click({ button: "right" })
        await expect(window.getByRole("menu", { name: "Session actions" })).toBeVisible()
      } else await tab.click({ button: "right" })
      const fork = window.getByRole("menuitem", { name: "Fork with saved context" })
      await expect(fork).toBeVisible()
      await fork.click()
      const agentTabs = window.locator('[data-testid="central-tab"][data-tab-kind="agent"]')
      await expect(agentTabs).toHaveCount(2)
      await waitForAgentReady(terminal, provider.label)
      expect(await terminal.getAttribute("data-session-id")).not.toBe(sessionId)
      const forkFolder = (await readdir(join(dataDir, "agent-hooks"))).find(
        (name) => name !== folder,
      )
      expect(
        await readFile(
          join(dataDir, "agent-hooks", forkFolder ?? "", "handoff", "excerpt.txt"),
          "utf8",
        ),
      ).toContain("You: hello")
      await sidebarSession.filter({ hasText: "Weather station" }).click()
      await expect(terminal).toHaveAttribute("data-session-id", sessionId)
      const rows = provider.format === "claude" ? sidebarSession : agentTabs
      await rows.filter({ hasNotText: "Weather station" }).click({ button: "right" })
      await window.getByRole("menuitem", { name: "Close" }).click()
      await expect(window.getByTestId("close-session-prompt")).not.toContainText("Weather station")
      await expect(window.getByTestId("close-session-confirm")).toBeVisible()
      await window.getByTestId("close-session-confirm").click()
      await expect(agentTabs).toHaveCount(1)
      await expect(agentTabs).toContainText("Weather station")
      const path = await readFile(join(dataDir, "agent-hooks", folder ?? "", "transcript"), "utf8")
      await app.close()
      const last =
        provider.format === "claude"
          ? { type: "assistant", uuid: "offline", message: { content: "offline" } }
          : {
              type: "event_msg",
              payload: {
                type: "item_completed",
                item: {
                  type: "AgentMessage",
                  id: "offline",
                  content: [{ type: "Text", text: "offline" }],
                },
              },
            }
      await appendFile(path, `${JSON.stringify(last)}\n`)
      app = await launch(false)
      const reopened = await app.firstWindow()
      await expect(reopened.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
      await reopened.getByTestId("project-item").click()
      await expect(reopened.getByTestId("project-session")).toContainText("Weather station")
      await expect(
        reopened.getByRole("button", { name: "Weather station", exact: true }),
      ).toBeVisible()
      await expect
        .poll(() => saved().map((row) => row.text))
        .toEqual(["hello", items[1]?.text, null, "Hello from the stand-in", "offline"])
      const complete = saved()
      await app.close()
      await rm(join(dataDir, provider.format === "claude" ? "claude-config" : "codex-home"), {
        recursive: true,
      })
      app = await launch(false)
      await expect((await app.firstWindow()).getByTestId("app-ready")).toBeVisible({
        timeout: 30000,
      })
      expect(saved()).toEqual(complete)
    } finally {
      await app?.close()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
  test(`${provider.label}: the chat view shows replies, work and prompts, and answers go into the same terminal`, async () => {
    test.skip(process.platform === "win32", "Stand-in agent and daemon cleanup are POSIX")
    test.setTimeout(240_000)
    const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-cv-")))
    const repoDir = join(dataDir, "repo")
    const standIn = join(dataDir, "stand-in")
    let app: ElectronApplication | null = null
    try {
      await execFileAsync("git", ["init", "-b", "main", repoDir])
      await writeFile(join(repoDir, "notes.md"), "# Notes\n")
      await execFileAsync("git", ["-C", repoDir, "add", "."])
      await execFileAsync("git", [
        "-C",
        repoDir,
        "-c",
        "user.name=PI Lab Test",
        "-c",
        "user.email=test@pi-lab.local",
        "commit",
        "-m",
        "fixture",
      ])
      await writeFile(
        standIn,
        `#!/bin/sh\nexec '${process.execPath}' '${standInScript}' ${provider.format} "$@"\n`,
      )
      await chmod(standIn, 0o755)

      app = await electron.launch({
        executablePath: electronPath,
        args: [join(desktop, "out", "main", "index.js")],
        env: {
          ...process.env,
          PI_LAB_TEST_MODE: "1",
          PI_LAB_TEST_HIDE_WINDOWS: "1",
          PI_LAB_DATA_DIR: dataDir,
          PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
          PI_LAB_TEST_OPEN_PROJECT: repoDir,
          CLAUDE_CONFIG_DIR: join(dataDir, "claude-config"),
          CODEX_HOME: join(dataDir, "codex-home"),
          STAND_IN_KEY_LOG: join(dataDir, "keys.log"),
        },
      })
      const window = await app.firstWindow()
      await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
      const pinned = connectServer(dataDir)
      await installChatHooks(pinned.client, dataDir, provider.agentId)
      await pinned.client.settings.updateAgents.mutate({
        executableOverrides: { [provider.agentId]: standIn },
      })
      pinned.close()

      await window.evaluate(() => localStorage.setItem("pi-lab.terminalChat", "true"))
      await window.getByTestId("project-item").click()
      await startAgent(window, provider.label, "terminal")
      const terminal = window.locator('[data-testid="terminal"]:visible')
      await waitForAgentReady(terminal, provider.label)

      // 1. Chat view: a reply shows, the work before it is one collapsed line.
      await window.getByTestId("session-view-chat").click()
      const chat = window.getByTestId("chat-view")
      await expect(chat).toBeVisible()
      await send(window, "hello")
      await expect(chat.getByTestId("chat-assistant").last()).toHaveText("Hello from the stand-in")
      await expect(chat.getByTestId("chat-state")).toHaveText("Done")
      await expect(chat.getByTestId("chat-user").last()).toHaveText("hello")
      const work = chat.getByTestId("chat-work").last()
      await expect(work).toContainText("Worked for 2m 14s")
      await expect(chat.getByText(provider.readStep)).toHaveCount(0)
      await work.getByRole("button").click()
      await expect(chat.getByText(provider.readStep)).toBeVisible()

      // 2. A permission card; Allow sends the right key and the agent goes on.
      await send(window, "run tool")
      const card = chat.getByTestId("chat-prompt-card")
      await expect(card).toContainText(`Allow ${provider.tool}?`)
      await expect(card).toContainText("touch build.log")
      await expect(chat.getByTestId("chat-state")).toHaveText("Waiting for you")
      // The 3 s the card waits for an answer are not counted as work.
      await window.waitForTimeout(3_000)
      await card.getByRole("button", { name: "Allow", exact: true }).click()
      await expect(chat.getByTestId("chat-assistant").last()).toHaveText("Command done")
      await expect(chat.getByTestId("chat-work").last()).toContainText(/Worked for [0-2]s/)
      await expect(card).toHaveCount(0)

      // 3. A plan card: approve options in the agent's own words, Keep planning for no.
      await send(window, "make a plan")
      await expect(card).toContainText("Plan")
      await expect(card).toContainText("Read the data")
      await expect(card.getByRole("button", { name: "Keep planning" })).toBeVisible()
      await card.getByRole("button", { name: provider.approve, exact: true }).click()
      await expect(chat.getByTestId("chat-assistant").last()).toHaveText("Plan approved")
      // A second plan: Keep planning (Escape for Claude, "No, stay in Plan mode" for Codex).
      const keysBeforePlan = (await readFile(join(dataDir, "keys.log"), "utf8")).length
      await send(window, "make a plan")
      await card.getByRole("button", { name: "Keep planning", exact: true }).click()
      await expect(chat.getByTestId("chat-assistant").last()).toHaveText("Still planning")
      await expect(card).toHaveCount(0)
      const planKeys = (await readFile(join(dataDir, "keys.log"), "utf8"))
        .slice(keysBeforePlan)
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => (JSON.parse(line) as { data: string }).data)
      expect(planKeys.at(-1)).toBe(provider.format === "claude" ? "\u001b" : "\r")
      if (provider.format === "claude") {
        // Feedback typed through "Tell Claude what to change" shows as the user's message.
        await send(window, "make a plan")
        await card.getByRole("button", { name: "Tell Claude what to change", exact: true }).click()
        await card.getByRole("textbox").fill("Name the file hello.txt instead")
        await card.getByRole("button", { name: "Send", exact: true }).click()
        await expect(chat.getByTestId("chat-assistant").last()).toHaveText("Changing the plan")
        await expect(chat.getByTestId("chat-user").last()).toHaveText(
          "Name the file hello.txt instead",
        )
      }

      // 4. Settings > Agents & worktrees: prompts in the bar above the input box.
      await window.getByTestId("nav-settings").click()
      await window.getByTestId("settings-nav-agents").click()
      await window.getByTestId("settings-chat-prompts").selectOption("bar")
      await window.getByTestId("settings-back").click()
      await expect(chat).toBeVisible()
      // Right after a Settings visit a send is as quick as any other (it once
      // waited the 5 s cap for the text to show in the agent's input line).
      const keysBefore = (await readFile(join(dataDir, "keys.log"), "utf8")).split("\n").length - 1
      const sentAt = Date.now()
      await send(window, "run tool")
      const bar = chat.getByTestId("chat-prompt-bar")
      await expect(bar).toContainText(`Allow ${provider.tool}?`)
      expect(Date.now() - sentAt).toBeLessThan(3_000)
      // Only the message and its Enter reached the agent: no stray keys.
      const received = (await readFile(join(dataDir, "keys.log"), "utf8"))
        .split("\n")
        .filter((line) => line.length > 0)
        .slice(keysBefore)
        .map((line) => (JSON.parse(line) as { data: string }).data)
        .join("")
        // Terminal reports (focus, cursor position) are the terminal's answers, not keys.
        // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal reports.
        .replace(/\u001b\[[IO]|\u001b\[\d+;\d+R/g, "")
      expect(received).toBe("run tool\r")
      await expect(card).toHaveCount(0)
      // A message while the agent asks would answer its menu: nothing is sent.
      await send(window, "not now")
      const notice = window.getByTestId("chat-error")
      await expect(notice).toContainText("Answer it above")
      await expect(notice).toHaveRole("alert")
      await expectLowerRight(notice)
      await expect(chat.getByTestId("chat-error")).toHaveCount(0)
      await notice.getByRole("button", { name: "Dismiss" }).click()
      await expect(notice).toHaveCount(0)
      await send(window, "not now")
      await expect(notice).toContainText("Answer it above")
      await expect(bar).toBeVisible()
      await bar.getByRole("button", { name: "Allow", exact: true }).click()
      await expect(bar).toHaveCount(0)
      await expect(
        chat.getByTestId("chat-assistant").filter({ hasText: "Command done" }),
      ).toHaveCount(2)

      // 5. Back to the terminal: the same live session, which still takes input.
      await window.getByTestId("session-view-terminal").click()
      await expect(terminal).toContainText("Command done")
      await terminal.locator(".xterm-helper-textarea").focus()
      await window.keyboard.insertText("typed in terminal")
      // A person's Enter comes later than a paste's (the stand-in, like Codex, joins a fast one).
      await window.waitForTimeout(600)
      await window.keyboard.press("Enter")
      await expect(terminal).toContainText("Echo: typed in terminal")
      await window.getByTestId("session-view-chat").click()
      await expect(chat.getByTestId("chat-assistant").last()).toHaveText("Echo: typed in terminal")
      // The tab opens in the chat view (after a reload), and the window is
      // resized while the chat shows: the PTY follows the pane's size.
      await window.reload()
      await expect(chat).toBeVisible({ timeout: 30_000 })
      await expect(chat.getByTestId("chat-assistant").last()).toHaveText("Echo: typed in terminal")
      /** The PTY size the stand-in reports, waiting for this send's own reply. */
      const ptySize = async (): Promise<[number, number]> => {
        const replies = chat.getByTestId("chat-assistant")
        // The chat (shown again after a toggle) has loaded the conversation.
        await expect(replies.first()).toBeVisible()
        const count = await replies.count()
        await send(window, "size")
        await expect(replies).toHaveCount(count + 1)
        const reply = replies.nth(count)
        await expect(reply).toHaveText(/^Size: \d+x\d+$/)
        const match = /Size: (\d+)x(\d+)/.exec((await reply.textContent()) ?? "")
        return [Number(match?.[1]), Number(match?.[2])]
      }
      const resizeWindow = (width: number, height: number) =>
        app?.evaluate(
          ({ BrowserWindow }, size) =>
            BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height),
          { width, height },
        )
      await resizeWindow(1000, 700)
      const before = await ptySize()
      expect(before[0]).toBeGreaterThan(40)
      expect(before[1]).toBeGreaterThan(10)
      await resizeWindow(1500, 1000)
      await expect
        .poll(async () => (await ptySize())[0], { timeout: 15_000 })
        .toBeGreaterThan(before[0])
      // Back in the terminal view the PTY has the terminal pane's size.
      await window.getByTestId("session-view-terminal").click()
      await window.getByTestId("session-view-chat").click()
      const after = await ptySize()
      expect(after[0]).toBeGreaterThan(before[0])

      // A draft typed in the terminal and not sent: the chat does not type over it.
      await window.getByTestId("session-view-terminal").click()
      await terminal.locator(".xterm-helper-textarea").focus()
      await window.keyboard.insertText("half typed")
      await expect(terminal).toContainText("half typed")
      await window.getByTestId("session-view-chat").click()
      await send(window, "from chat")
      await expect(notice).toContainText("did not send")
      await expect(chat.getByTestId("chat-user").last()).toHaveText("size")

      // A chat message whose Enter the agent does not take: the chat says so, and
      // the text left in the agent's input line counts as a draft.
      await window.getByTestId("session-view-terminal").click()
      await terminal.locator(".xterm-helper-textarea").focus()
      for (let index = 0; index < "half typed".length; index += 1) {
        await window.keyboard.press("Backspace")
      }
      await window.getByTestId("session-view-chat").click()
      if (provider.format === "codex") {
        // Codex completes `@notes` to a file name, and the Enter picks the file:
        // the text changed and stayed in the input line, so nothing was sent.
        await send(window, "Summarize @notes")
        await expect(notice).toContainText("was not sent", {
          timeout: 15_000,
        })
        await send(window, "next message")
        await expect(notice).toContainText("did not send")
        await window.getByTestId("session-view-terminal").click()
        await terminal.locator(".xterm-helper-textarea").focus()
        for (let index = 0; index < "Summarize notes.md".length; index += 1) {
          await window.keyboard.press("Backspace")
        }
        await window.getByTestId("session-view-chat").click()
      }
      await send(window, "ignore enter")
      await expect(notice).toContainText("was not sent", {
        timeout: 15_000,
      })
      // The send did not start a turn: the agent is not shown as working.
      await expect(chat.getByTestId("chat-state")).toHaveText("Done")
      await send(window, "another")
      await expect(notice).toContainText("did not send")

      // The installed hooks ran. The server read the transcript
      // path from their events and kept it in the launch's hook folder.
      const [launch] = await readdir(join(dataDir, "agent-hooks"))
      expect(
        await readFile(join(dataDir, "agent-hooks", launch ?? "", "transcript"), "utf8"),
      ).toContain(provider.format === "claude" ? "claude-config" : "codex-home")
    } finally {
      await app?.close()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
}

async function startAgent(
  window: Page,
  label: string,
  initial: "chat" | "terminal",
): Promise<void> {
  await window.getByTestId("central-add-menu").click()
  await window.getByTestId("central-add-agent").click()
  const chooser = window.getByTestId("new-agent-dialog")
  await chooser.getByLabel(label).locator("..").click()
  await expect(chooser.getByTestId(`start-${initial}`)).toBeChecked()
  await chooser.getByTestId("start-terminal").check()
  await chooser.getByRole("button", { name: "Start agent" }).click()
  await expect(chooser).toBeHidden()
}

async function send(window: Page, text: string): Promise<void> {
  const input = window.getByTestId("chat-input")
  await input.fill(text)
  await input.press("Enter")
}

/**
 * agy (Gemini) chat view: hooks installed once from Settings into
 * agy's hooks file (here in a temp GEMINI_HOME, never the user's ~/.gemini),
 * then a session shown as a chat with messages and replies only. The stand-in
 * (format "agy") runs PI Lab's entry from that file and writes agy's
 * transcript steps.
 */
test("Antigravity: hooks installed from Settings, the chat shows messages and replies", async () => {
  test.skip(process.platform === "win32", "Stand-in agent and daemon cleanup are POSIX")
  test.setTimeout(240_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "pl-cv-")))
  const repoDir = join(dataDir, "repo")
  const geminiHome = join(dataDir, "gemini-home")
  const hooksFile = join(geminiHome, "config", "hooks.json")
  const standIn = join(dataDir, "stand-in")
  let app: ElectronApplication | null = null
  try {
    await execFileAsync("git", ["init", "-b", "main", repoDir])
    await writeFile(join(repoDir, "notes.md"), "# Notes\n")
    await mkdir(join(geminiHome, "config"), { recursive: true })
    const mine = { "my-hooks": { Stop: [{ type: "command", command: "true" }] } }
    await writeFile(hooksFile, JSON.stringify(mine))
    await writeFile(standIn, `#!/bin/sh\nexec '${process.execPath}' '${standInScript}' agy "$@"\n`)
    await chmod(standIn, 0o755)
    app = await electron.launch({
      executablePath: electronPath,
      args: [join(desktop, "out", "main", "index.js")],
      env: {
        ...process.env,
        PI_LAB_TEST_MODE: "1",
        PI_LAB_TEST_HIDE_WINDOWS: "1",
        PI_LAB_DATA_DIR: dataDir,
        PI_LAB_SOCKET_PATH: join(dataDir, "daemon.sock"),
        PI_LAB_TEST_OPEN_PROJECT: repoDir,
        GEMINI_HOME: geminiHome,
      },
    })
    const window = await app.firstWindow()
    await expect(window.getByTestId("app-ready")).toBeVisible({ timeout: 30_000 })
    const pinned = connectServer(dataDir)
    await pinned.client.settings.updateAgents.mutate({ executableOverrides: { gemini: standIn } })
    pinned.close()

    // Install PI Lab's entry only on request in Gemini settings.
    await window.getByTestId("nav-settings").click()
    await window.getByTestId("settings-nav-agents").click()
    await expect(window.getByTestId("settings-agy-hooks-row")).toContainText(hooksFile, {
      timeout: 30_000,
    })
    await window.getByTestId("settings-agy-hooks").click()
    await expect(window.getByTestId("settings-agy-hooks-installed")).toBeVisible()
    const hooks = JSON.parse(await readFile(hooksFile, "utf8"))
    expect(hooks["my-hooks"]).toEqual(mine["my-hooks"])
    // agy validates each command directly under the event name.
    for (const event of ["SessionStart", "PreInvocation", "Stop"]) {
      expect(hooks["pi-lab"][event]).toMatchObject([
        { type: "command", command: expect.stringContaining("PI_LAB_HOOK_DIR") },
      ])
    }
    await window.getByTestId("settings-back").click()

    await window.evaluate(() => localStorage.setItem("pi-lab.terminalChat", "true"))
    await window.getByTestId("project-item").click()
    await startAgent(window, "Gemini", "terminal")
    const terminal = window.locator('[data-testid="terminal"]:visible')
    await waitForAgentReady(terminal, "Gemini")
    await window.getByTestId("session-view-chat").click()
    const chat = window.getByTestId("chat-view")
    await send(window, "hello")
    await expect(chat.getByTestId("chat-assistant").last()).toHaveText("Hello from the stand-in")
    await expect
      .poll(() => savedItems(dataDir).map((row) => row.text))
      .toContain("Hello from the stand-in")
    await expect(chat.getByTestId("chat-user").last()).toHaveText("hello")
    await expect(chat.getByTestId("chat-state")).toHaveText("Done")
    // agy's transcript has no tool steps: no work line.
    await expect(chat.getByTestId("chat-work")).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
