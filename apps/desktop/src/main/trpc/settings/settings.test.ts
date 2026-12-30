import {
  DEFAULT_CAFFEINE_SETTINGS,
  DEFAULT_EDITOR_SETTINGS,
  DEFAULT_NOTIFICATION_SETTINGS,
  DEFAULT_PROJECT_TEMPLATE_SETTINGS,
  DEFAULT_TASK_PRIORITY_FORMAT,
  type EditorSettings,
  settings,
} from "@pi-lab/local-db"
import { sql } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { onPublicUpdateChannelChanged } from "../../updates/selection"
import { createHarness, type Harness } from "../testHarness"

// Integration tests for the settings router over a real migrated SQLite DB
// A `get` against a fresh DB yields the editor defaults, and
// `updateEditor` upserts + merges the singleton row.

let harness: Harness

beforeEach(async () => {
  harness = await createHarness([], { git: false, daemon: "lazy" })
})

afterEach(async () => {
  await harness.dispose()
})

describe("settings.get", () => {
  it("returns the editor defaults on a fresh database", async () => {
    const result = await harness.caller.settings.get()
    expect(result.editor).toEqual(DEFAULT_EDITOR_SETTINGS)
    expect(result.notifications).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
    expect(result.notifications.muted).toBe(false)
    expect(result.notifications.agentInput.enabled).toBe(true)
    expect(result.notifications.agentTurnCompletion.enabled).toBe(true)
    expect(result.notifications.terminalCompletion.enabled).toBe(true)
    expect(result.notifications.workflowStart.enabled).toBe(false)
    expect(result.notifications.workflowCompletion.enabled).toBe(true)
    expect(result.notifications.workflowFailure.enabled).toBe(true)
    expect(result.caffeine).toEqual(DEFAULT_CAFFEINE_SETTINGS)
    expect(result.caffeine.mode).toBe("off")
    expect(result.caffeine.scope).toBe("system-only")
    expect(result.projectTemplate).toEqual(DEFAULT_PROJECT_TEMPLATE_SETTINGS)
  })

  it("deep-defaults diagnostics off for a legacy editor JSON blob", async () => {
    const legacyEditor = {
      autosave: true,
      vim: false,
      typeChecker: "pyrefly" as const,
      formatOnSave: true,
      editorTheme: "one-dark",
    }
    harness.db
      .insert(settings)
      .values({ id: 1, editor: legacyEditor as EditorSettings, updatedAt: 1 })
      .onConflictDoUpdate({
        target: settings.id,
        set: { editor: legacyEditor as EditorSettings, updatedAt: 1 },
      })
      .run()

    const result = await harness.caller.settings.get()
    expect(result.editor).toEqual({
      ...legacyEditor,
      diagnosticsEnabled: false,
      customEditorThemes: [],
      pythonRunDestination: "central",
      chatPromptStyle: "cards",
      chatReactionShortcuts: ["👍", "👎", "❓", "🫣", "👀"],
      agentChatReactions: true,
      saveAgentChats: true,
      limitChatToolOutput: false,
      chatCleanupPeriod: "month",
      agentChatSearchEnabled: false,
      agentChatSearchScope: "project",
      structuredChat: false,
      latexProvider: "auto",
      latexOutputDir: "build",
      showHiddenFiles: true,
      pagesReadHiddenFiles: false,
      confirmFileDelete: true,
      confirmOverleafCommit: true,
      papersFolder: "~/Papers",
      askPapersFolder: true,
      notesFolder: "~/Notes",
      taskAttachmentsFolder: "md/attachments",
      taskResourceStyle: "list",
      taskPriorityFormat: DEFAULT_TASK_PRIORITY_FORMAT,
      confirmSubtaskDelete: true,
      reviewApprover: "user",
      reviewParts: { summary: true, code: true, artefacts: true },
      reviewerAgentId: "",
      specCheckStrictness: "normal",
      specCheckChecklist: [],
      specCheckAuto: false,
      specCheckAutoProjects: [],
      taskViewMode: "panel",
      showTasksWindowButton: false,
      overleafCloneLocation: "ask",
      overleafCloneFolder: "",
      researchDiaryFormat: "md",
      analysisFormat: "md",
      experimentWrapper: false,
      experimentRunsFile: "EXPERIMENTS.md",
      experimentResultsFolder: "results",
      reportSkill: "experiment-report",
      planResearchSkill: "",
      autoResearchSkill: "",
    })
  })
})

describe("settings review approver", () => {
  it.each([
    [true, "user"],
    [false, "none"],
  ] as const)("maps an old saved reviewRequired %s to the approver %s", async (saved, approver) => {
    const oldEditor = { ...DEFAULT_EDITOR_SETTINGS, reviewRequired: saved } as Record<
      string,
      unknown
    >
    delete oldEditor.reviewApprover
    harness.db
      .insert(settings)
      .values({ id: 1, editor: oldEditor as unknown as EditorSettings, updatedAt: 1 })
      .onConflictDoUpdate({
        target: settings.id,
        set: { editor: oldEditor as unknown as EditorSettings, updatedAt: 1 },
      })
      .run()

    const editor = (await harness.caller.settings.get()).editor
    expect(editor.reviewApprover).toBe(approver)
    expect(editor).not.toHaveProperty("reviewRequired")
  })

  it("saves who approves agent work", async () => {
    const updated = await harness.caller.settings.updateEditor({ reviewApprover: "none" })
    expect(updated.reviewApprover).toBe("none")
    expect((await harness.caller.settings.get()).editor.reviewApprover).toBe("none")
  })
})

describe("settings.updateProjectTemplate", () => {
  it("persists the default Markdown selection and template parent independently", async () => {
    await harness.caller.settings.updateProjectTemplate({
      initializationMarkdownFiles: ["AGENTS.md", "TODO.md"],
    })
    const updated = await harness.caller.settings.updateProjectTemplate({
      defaultTemplateParentPath: "/Users/example/projects",
    })

    expect(updated).toMatchObject({
      initializationMarkdownFiles: ["AGENTS.md", "TODO.md"],
      defaultTemplateParentPath: "/Users/example/projects",
    })
    expect((await harness.caller.settings.get()).projectTemplate).toEqual(updated)
  })
})

describe("project types", () => {
  it("starts with Research, Software, and Manuscript and stores editable guidance", async () => {
    const initial = (await harness.caller.settings.get()).projectTemplate.projectTypes
    expect(initial.map((type) => type.id)).toEqual(["research", "software", "manuscript"])

    await harness.caller.settings.updateProjectTypeGuidance({
      id: "manuscript",
      guidance: "Focus on the manuscript and its evidence.",
    })

    expect((await harness.caller.settings.get()).projectTemplate.projectTypes).toEqual([
      initial[0],
      initial[1],
      { ...initial[2], guidance: "Focus on the manuscript and its evidence." },
    ])
  })

  it("keeps unknown saved type data without exposing it as a choice", async () => {
    harness.db
      .insert(settings)
      .values({
        id: 1,
        projectTemplate: {
          ...DEFAULT_PROJECT_TEMPLATE_SETTINGS,
          projectTypes: [
            ...DEFAULT_PROJECT_TEMPLATE_SETTINGS.projectTypes,
            { id: "custom-old", name: "Old custom", guidance: "Keep this data" },
          ],
        },
      })
      .run()

    expect((await harness.caller.settings.get()).projectTemplate.projectTypes).toHaveLength(3)
    await harness.caller.settings.updateProjectTypeGuidance({ id: "research", guidance: "Edited" })
    const stored = harness.db.select().from(settings).get()
    expect(
      stored?.projectTemplate.projectTypes.find((type) => type.id === "custom-old")?.guidance,
    ).toBe("Keep this data")
  })
})

describe("settings.updateNotifications", () => {
  it("persists a complete notification settings group", async () => {
    const updated = await harness.caller.settings.updateNotifications({
      muted: true,
      agentInput: { enabled: false, sound: "silent" },
      agentTurnCompletion: { enabled: true, sound: "success" },
      terminalCompletion: { enabled: false, sound: "alert" },
      workflowStart: { enabled: true, sound: "chime" },
      workflowCompletion: { enabled: false, sound: "pulse" },
      workflowFailure: { enabled: false, sound: "success" },
    })

    expect(updated).toEqual({
      muted: true,
      agentInput: { enabled: false, sound: "silent" },
      agentTurnCompletion: { enabled: true, sound: "success" },
      terminalCompletion: { enabled: false, sound: "alert" },
      workflowStart: { enabled: true, sound: "chime" },
      workflowCompletion: { enabled: false, sound: "pulse" },
      workflowFailure: { enabled: false, sound: "success" },
    })
    expect((await harness.caller.settings.get()).notifications).toEqual(updated)
  })

  it("deep-merges event patches without clobbering enablement or other events", async () => {
    await harness.caller.settings.updateNotifications({
      agentInput: { enabled: false },
      workflowStart: { enabled: true },
    })
    const updated = await harness.caller.settings.updateNotifications({
      agentInput: { sound: "alert" },
    })

    expect(updated.agentInput).toEqual({ enabled: false, sound: "alert" })
    expect(updated.agentTurnCompletion).toEqual(DEFAULT_NOTIFICATION_SETTINGS.agentTurnCompletion)
    expect(updated.workflowStart).toEqual({ enabled: true, sound: "pulse" })
    expect(updated.terminalCompletion).toEqual(DEFAULT_NOTIFICATION_SETTINGS.terminalCompletion)
    expect(updated.workflowCompletion).toEqual(DEFAULT_NOTIFICATION_SETTINGS.workflowCompletion)
  })

  it("rejects unknown sound ids", async () => {
    await expect(
      harness.caller.settings.updateNotifications({
        agentInput: { sound: "system-default" as "silent" },
      }),
    ).rejects.toThrow()
  })
})

describe("settings.updateEditor", () => {
  it("keeps Basic tracking until the user enables the experiment wrapper", async () => {
    const api = harness.caller.settings
    expect((await api.get()).editor.experimentWrapper).toBe(false)
    await api.updateEditor({
      experimentWrapper: true,
      experimentRunsFile: "notes/runs.md",
      experimentResultsFolder: "my/runs",
    })
    expect((await api.get()).editor).toMatchObject({
      experimentWrapper: true,
      experimentRunsFile: "notes/runs.md",
      experimentResultsFolder: "my/runs",
    })
    await expect(api.updateEditor({ experimentRunsFile: "../runs.md" })).rejects.toThrow()
    await api.updateEditor({ experimentWrapper: false })
    expect((await api.get()).editor.experimentWrapper).toBe(false)
  })

  it("saves whether the Tasks window button is shown", async () => {
    const result = await harness.caller.settings.updateEditor({ showTasksWindowButton: true })
    expect(result.showTasksWindowButton).toBe(true)
  })

  it("upserts the singleton row and returns the merged editor settings", async () => {
    const result = await harness.caller.settings.updateEditor({ vim: true, typeChecker: "pyrefly" })
    expect(result).toEqual({
      autosave: false,
      vim: true,
      diagnosticsEnabled: false,
      typeChecker: "pyrefly",
      formatOnSave: false,
      editorTheme: "default",
      customEditorThemes: [],
      pythonRunDestination: "central",
      chatPromptStyle: "cards",
      chatReactionShortcuts: ["👍", "👎", "❓", "🫣", "👀"],
      agentChatReactions: true,
      saveAgentChats: true,
      limitChatToolOutput: false,
      chatCleanupPeriod: "month",
      agentChatSearchEnabled: false,
      agentChatSearchScope: "project",
      structuredChat: false,
      latexProvider: "auto",
      latexOutputDir: "build",
      showHiddenFiles: true,
      pagesReadHiddenFiles: false,
      confirmFileDelete: true,
      confirmOverleafCommit: true,
      papersFolder: "~/Papers",
      askPapersFolder: true,
      notesFolder: "~/Notes",
      taskAttachmentsFolder: "md/attachments",
      taskResourceStyle: "list",
      taskPriorityFormat: DEFAULT_TASK_PRIORITY_FORMAT,
      confirmSubtaskDelete: true,
      reviewApprover: "user",
      reviewParts: { summary: true, code: true, artefacts: true },
      reviewerAgentId: "",
      specCheckStrictness: "normal",
      specCheckChecklist: [],
      specCheckAuto: false,
      specCheckAutoProjects: [],
      taskViewMode: "panel",
      showTasksWindowButton: false,
      overleafCloneLocation: "ask",
      overleafCloneFolder: "",
      researchDiaryFormat: "md",
      analysisFormat: "md",
      experimentWrapper: false,
      experimentRunsFile: "EXPERIMENTS.md",
      experimentResultsFolder: "results",
      reportSkill: "experiment-report",
      planResearchSkill: "",
      autoResearchSkill: "",
    })

    // The patch persisted and `get` reflects it.
    const after = await harness.caller.settings.get()
    expect(after.editor).toEqual(result)
  })

  it("saves the project card buttons only once changed and rejects unknown buttons", async () => {
    // Never changed: nothing stored, so the renderer derives the current default.
    expect((await harness.caller.settings.get()).editor.projectCardButtons).toBeUndefined()
    await harness.caller.settings.updateEditor({ projectCardButtons: ["latex", "auto-research"] })
    expect((await harness.caller.settings.get()).editor.projectCardButtons).toEqual([
      "latex",
      "auto-research",
    ])
    await expect(
      harness.caller.settings.updateEditor({ projectCardButtons: ["summary" as "latex"] }),
    ).rejects.toThrow()
  })

  it("saves the Tasks fields shown on rows and cards: a default and one choice per project", async () => {
    const before = (await harness.caller.settings.get()).editor
    expect(before.taskDisplayFields).toBeUndefined()
    expect(before.taskDisplayFieldsByProject).toBeUndefined()
    await harness.caller.settings.updateEditor({ taskDisplayFields: ["id", "status"] })
    await harness.caller.settings.updateEditor({
      taskDisplayFieldsForProject: { projectId: "p1", fields: ["priority"] },
    })
    await harness.caller.settings.updateEditor({
      taskDisplayFieldsForProject: { projectId: "p2", fields: ["labels", "owner"] },
    })
    let editor = (await harness.caller.settings.get()).editor
    expect(editor.taskDisplayFields).toEqual(["id", "status"])
    expect(editor.taskDisplayFieldsByProject).toEqual({
      p1: ["priority"],
      p2: ["labels", "owner"],
    })
    // null puts the project back on the default.
    await harness.caller.settings.updateEditor({
      taskDisplayFieldsForProject: { projectId: "p1", fields: null },
    })
    editor = (await harness.caller.settings.get()).editor
    expect(editor.taskDisplayFieldsByProject).toEqual({ p2: ["labels", "owner"] })
    expect(editor).not.toHaveProperty("taskDisplayFieldsForProject")
    await expect(
      harness.caller.settings.updateEditor({ taskDisplayFields: ["nope" as "id"] }),
    ).rejects.toThrow()
  })

  it("saves Split by state of the Tasks board by headings", async () => {
    expect((await harness.caller.settings.get()).editor.taskSplitByState).toBeUndefined()
    await harness.caller.settings.updateEditor({ taskSplitByState: true })
    expect((await harness.caller.settings.get()).editor.taskSplitByState).toBe(true)
    await harness.caller.settings.updateEditor({ taskSplitByState: false })
    expect((await harness.caller.settings.get()).editor.taskSplitByState).toBe(false)
  })

  it("saves the Tasks swimlanes of the board by status", async () => {
    expect((await harness.caller.settings.get()).editor.taskSwimlanes).toBeUndefined()
    const swimlanes = {
      on: true,
      projects: "chosen" as const,
      chosen: ["p1", "p2"],
      hidden: ["p2"],
      folded: ["p1"],
    }
    await harness.caller.settings.updateEditor({ taskSwimlanes: swimlanes })
    expect((await harness.caller.settings.get()).editor.taskSwimlanes).toEqual(swimlanes)
    await expect(
      harness.caller.settings.updateEditor({
        taskSwimlanes: { ...swimlanes, projects: "some" as "all" },
      }),
    ).rejects.toThrow()
  })

  it("merges successive patches without clobbering untouched fields", async () => {
    await harness.caller.settings.updateEditor({ autosave: true })
    const merged = await harness.caller.settings.updateEditor({ formatOnSave: true })
    expect(merged).toEqual({
      autosave: true,
      vim: false,
      diagnosticsEnabled: false,
      typeChecker: "ty",
      formatOnSave: true,
      editorTheme: "default",
      customEditorThemes: [],
      pythonRunDestination: "central",
      chatPromptStyle: "cards",
      chatReactionShortcuts: ["👍", "👎", "❓", "🫣", "👀"],
      agentChatReactions: true,
      saveAgentChats: true,
      limitChatToolOutput: false,
      chatCleanupPeriod: "month",
      agentChatSearchEnabled: false,
      agentChatSearchScope: "project",
      structuredChat: false,
      latexProvider: "auto",
      latexOutputDir: "build",
      showHiddenFiles: true,
      pagesReadHiddenFiles: false,
      confirmFileDelete: true,
      confirmOverleafCommit: true,
      papersFolder: "~/Papers",
      askPapersFolder: true,
      notesFolder: "~/Notes",
      taskAttachmentsFolder: "md/attachments",
      taskResourceStyle: "list",
      taskPriorityFormat: DEFAULT_TASK_PRIORITY_FORMAT,
      confirmSubtaskDelete: true,
      reviewApprover: "user",
      reviewParts: { summary: true, code: true, artefacts: true },
      reviewerAgentId: "",
      specCheckStrictness: "normal",
      specCheckChecklist: [],
      specCheckAuto: false,
      specCheckAutoProjects: [],
      taskViewMode: "panel",
      showTasksWindowButton: false,
      overleafCloneLocation: "ask",
      overleafCloneFolder: "",
      researchDiaryFormat: "md",
      analysisFormat: "md",
      experimentWrapper: false,
      experimentRunsFile: "EXPERIMENTS.md",
      experimentResultsFolder: "results",
      reportSkill: "experiment-report",
      planResearchSkill: "",
      autoResearchSkill: "",
    })
  })

  it("persists diagnostics enablement without clobbering other editor settings", async () => {
    await harness.caller.settings.updateEditor({ vim: true })
    const updated = await harness.caller.settings.updateEditor({ diagnosticsEnabled: true })

    expect(updated.diagnosticsEnabled).toBe(true)
    expect(updated.vim).toBe(true)
    expect((await harness.caller.settings.get()).editor.diagnosticsEnabled).toBe(true)
  })

  it("persists copied custom themes and the Run Python destination", async () => {
    const theme = {
      id: "custom:ocean:abc",
      name: "Ocean",
      mode: "dark" as const,
      colors: { background: "#102030", foreground: "#ddeeff" },
      tokenColors: [{ scopes: ["comment"], foreground: "#778899", fontStyle: "italic" }],
    }
    const updated = await harness.caller.settings.updateEditor({
      customEditorThemes: [theme],
      editorTheme: theme.id,
      pythonRunDestination: "below-editor",
    })

    expect(updated).toMatchObject({
      customEditorThemes: [theme],
      editorTheme: theme.id,
      pythonRunDestination: "below-editor",
    })
    expect(JSON.stringify((await harness.caller.settings.get()).editor)).not.toContain("sourcePath")
  })
  it("agent chat search defaults to off and revokes running tools only after disabling succeeds", async () => {
    const api = harness.caller.settings
    const revokeAll = vi.fn(() => {
      expect(harness.db.select().from(settings).get()?.editor.agentChatSearchEnabled).toBe(false)
    })
    Object.assign(harness.context, { agentChatSearch: { revokeAll } })
    expect((await api.get()).editor).toMatchObject({
      agentChatSearchEnabled: false,
      agentChatSearchScope: "project",
    })
    await api.updateEditor({ agentChatSearchEnabled: true })
    expect((await api.get()).editor.agentChatSearchScope).toBe("project")
    await api.updateEditor({ agentChatSearchScope: "all" })
    await api.updateEditor({ saveAgentChats: false })
    expect((await api.get()).editor).toMatchObject({
      agentChatSearchEnabled: true,
      agentChatSearchScope: "all",
    })
    // Refuse writes on this test connection to check that a failed update cannot revoke a tool.
    harness.db.run(sql`PRAGMA query_only = ON`)
    await expect(api.updateEditor({ agentChatSearchEnabled: false })).rejects.toThrow()
    harness.db.run(sql`PRAGMA query_only = OFF`)
    expect((await api.get()).editor.agentChatSearchEnabled).toBe(true)
    expect(revokeAll).not.toHaveBeenCalled()
    await api.updateEditor({ agentChatSearchEnabled: false })
    expect(revokeAll).toHaveBeenCalledOnce()
    expect((await api.get()).editor).toMatchObject({
      agentChatSearchEnabled: false,
      agentChatSearchScope: "all",
    })
  })

  it("agent chat search rejects an unknown scope", async () => {
    await expect(
      harness.caller.settings.updateEditor({ agentChatSearchScope: "machine" as never }),
    ).rejects.toThrow()
  })

  it("limits tool output only by choice and keeps the clean up period on this server", async () => {
    const api = harness.caller.settings
    expect((await api.get()).editor).toMatchObject({
      limitChatToolOutput: false,
      chatCleanupPeriod: "month",
    })
    await api.updateEditor({ limitChatToolOutput: true, chatCleanupPeriod: "year" })
    await api.updateEditor({ saveAgentChats: false })
    await expect(api.updateEditor({ chatCleanupPeriod: "today" as never })).rejects.toThrow()
    expect((await api.get()).editor).toMatchObject({
      limitChatToolOutput: true,
      chatCleanupPeriod: "year",
    })
  })

  it("saves agent chats by default and keeps the switch off across other changes", async () => {
    const api = harness.caller.settings
    expect((await api.get()).editor.saveAgentChats).toBe(true)
    await api.updateEditor({ saveAgentChats: false })
    await api.updateEditor({ chatPromptStyle: "bar" })
    expect((await api.get()).editor.saveAgentChats).toBe(false)
  })

  it("uses terminal-based chat by default and persists the structured chat choice", async () => {
    const api = harness.caller.settings
    expect((await api.get()).editor.structuredChat).toBe(false)
    await api.updateEditor({ structuredChat: true })
    await api.updateEditor({ chatPromptStyle: "bar" })
    expect((await api.get()).editor.structuredChat).toBe(true)
  })
  it("blocks enabling structured chat when saving is off", async () => {
    await expect(
      harness.caller.settings.updateEditor({ structuredChat: true, saveAgentChats: false }),
    ).rejects.toThrow(/saving/i)
    const editor = { ...DEFAULT_EDITOR_SETTINGS, saveAgentChats: false }
    harness.db
      .insert(settings)
      .values({ id: 1, editor, updatedAt: 1 })
      .onConflictDoUpdate({ target: settings.id, set: { editor } })
      .run()
    await expect(harness.caller.settings.updateEditor({ structuredChat: true })).rejects.toThrow(
      /saving/i,
    )
  })
  it("keeps where chat views show prompts on the server, cards by default", async () => {
    expect((await harness.caller.settings.get()).editor.chatPromptStyle).toBe("cards")
    await harness.caller.settings.updateEditor({ chatPromptStyle: "bar" })
    expect((await harness.caller.settings.get()).editor.chatPromptStyle).toBe("bar")
  })
})

describe("settings.updateGeneral", () => {
  it("moves a saved Nightly choice to Stable before starting updates", async () => {
    harness.db
      .insert(settings)
      .values({ id: 1, publicUpdateChannel: "nightly" as "beta", updatedAt: 1 })
      .run()
    expect((await harness.caller.settings.get()).publicUpdateChannel).toBe("stable")
    await harness.caller.settings.updateGeneral({ confirmOnQuit: false })
    expect(harness.db.select().from(settings).get()?.publicUpdateChannel).toBe("stable")
  })

  it("notifies the running updater only when the selected channel changes", async () => {
    const changed = vi.fn()
    const unsubscribe = onPublicUpdateChannelChanged(changed)
    await harness.caller.settings.updateGeneral({ confirmOnQuit: false })
    await harness.caller.settings.updateGeneral({ publicUpdateChannel: "stable" })
    expect(changed).not.toHaveBeenCalled()
    await harness.caller.settings.updateGeneral({ publicUpdateChannel: "beta" })
    expect(changed).toHaveBeenCalledExactlyOnceWith("beta")
    unsubscribe()
  })

  it("defaults to Stable and persists a public update channel without changing other settings", async () => {
    expect((await harness.caller.settings.get()).publicUpdateChannel).toBe("stable")
    await harness.caller.settings.updateGeneral({ confirmOnQuit: false })
    const updated = await harness.caller.settings.updateGeneral({ publicUpdateChannel: "beta" })
    expect(updated.publicUpdateChannel).toBe("beta")
    expect(updated.confirmOnQuit).toBe(false)
    expect((await harness.caller.settings.get()).publicUpdateChannel).toBe("beta")
    await expect(
      harness.caller.settings.updateGeneral({ publicUpdateChannel: "nightly" as "stable" }),
    ).rejects.toThrow()
    await expect(
      harness.caller.settings.updateGeneral({ publicUpdateChannel: "preview" as "stable" }),
    ).rejects.toThrow()
  })

  it("keeps the app running after window close by default and persists an opt-out", async () => {
    expect((await harness.caller.settings.get()).keepRunningAfterClose).toBe(true)
    const updated = await harness.caller.settings.updateGeneral({ keepRunningAfterClose: false })
    expect(updated.keepRunningAfterClose).toBe(false)
    expect((await harness.caller.settings.get()).keepRunningAfterClose).toBe(false)
    await harness.caller.settings.updateGeneral({ confirmOnQuit: false })
    expect((await harness.caller.settings.get()).keepRunningAfterClose).toBe(false)
  })

  it("asks on quit by default, persists a remembered quit choice, and resets it", async () => {
    expect((await harness.caller.settings.get()).quitChoice).toBe("ask")
    const updated = await harness.caller.settings.updateGeneral({ quitChoice: "background" })
    expect(updated.quitChoice).toBe("background")
    await harness.caller.settings.updateGeneral({ confirmOnQuit: false })
    expect((await harness.caller.settings.get()).quitChoice).toBe("background")
    await expect(
      harness.caller.settings.updateGeneral({ quitChoice: "quit" as "ask" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await harness.caller.settings.updateGeneral({ quitChoice: "ask" })
    expect((await harness.caller.settings.get()).quitChoice).toBe("ask")
    await expect(
      harness.caller.settings.updateGeneral({ quitChoice: "never" as "ask" }),
    ).rejects.toThrow()
  })

  it("round-trips worktreePerAgent and confirmOnQuit", async () => {
    const updated = await harness.caller.settings.updateGeneral({
      worktreePerAgent: true,
      confirmOnQuit: false,
    })
    expect(updated.worktreePerAgent).toBe(true)
    expect(updated.confirmOnQuit).toBe(false)

    // The patch persisted and `get` reflects it.
    const after = await harness.caller.settings.get()
    expect(after.worktreePerAgent).toBe(true)
    expect(after.confirmOnQuit).toBe(false)
  })

  it("patches one field without clobbering the other", async () => {
    await harness.caller.settings.updateGeneral({ worktreePerAgent: true })
    const merged = await harness.caller.settings.updateGeneral({ confirmOnQuit: false })
    // worktreePerAgent stays on (default confirmOnQuit was true, now flipped off).
    expect(merged.worktreePerAgent).toBe(true)
    expect(merged.confirmOnQuit).toBe(false)
  })
})

describe("settings.updateAgents", () => {
  it("persists the project-config storage policy and executable overrides", async () => {
    const result = await harness.caller.settings.updateAgents({
      projectConfigStorage: "both",
      executableOverrides: { codex: "/opt/homebrew/bin/codex" },
    })
    expect(result).toEqual({
      projectConfigStorage: "both",
      launchDefaults: {},
      defaultAgentId: null,
      executableOverrides: { codex: "/opt/homebrew/bin/codex" },
      setupCompleted: false,
    })
    expect((await harness.caller.settings.get()).agents).toEqual(result)
  })

  it("has no agent quit setting and rejects one", async () => {
    expect((await harness.caller.settings.get()).agents).not.toHaveProperty("quitBehavior")
    await expect(
      harness.caller.settings.updateAgents({ quitBehavior: "keep-running" } as never),
    ).rejects.toThrow()
  })

  it("persists first-run setup completion without clobbering launch settings", async () => {
    await harness.caller.settings.updateAgents({
      projectConfigStorage: "project",
      executableOverrides: { codex: "/usr/local/bin/codex" },
    })
    const result = await harness.caller.settings.updateAgents({ setupCompleted: true })
    expect(result).toEqual({
      projectConfigStorage: "project",
      launchDefaults: {},
      defaultAgentId: null,
      executableOverrides: { codex: "/usr/local/bin/codex" },
      setupCompleted: true,
    })
  })
})

describe("show hidden files", () => {
  it("persists turning hidden files off and back on", async () => {
    await harness.caller.settings.updateEditor({ showHiddenFiles: false })
    expect((await harness.caller.settings.get()).editor.showHiddenFiles).toBe(false)
    await harness.caller.settings.updateEditor({ showHiddenFiles: true })
    expect((await harness.caller.settings.get()).editor.showHiddenFiles).toBe(true)
  })
})

describe("confirm file delete", () => {
  it("persists turning delete confirmation off and back on", async () => {
    expect((await harness.caller.settings.get()).editor.confirmFileDelete).toBe(true)
    await harness.caller.settings.updateEditor({ confirmFileDelete: false })
    expect((await harness.caller.settings.get()).editor.confirmFileDelete).toBe(false)
    await harness.caller.settings.updateEditor({ confirmFileDelete: true })
    expect((await harness.caller.settings.get()).editor.confirmFileDelete).toBe(true)
  })
})

describe("global LaTeX provider", () => {
  it("persists system and bundled choices while retaining saved settings", async () => {
    await harness.caller.settings.updateEditor({ autosave: true, vim: true })
    await harness.caller.settings.updateGeneral({ confirmOnQuit: false })
    await harness.caller.settings.updateEditor({ latexProvider: "system" })
    expect((await harness.caller.settings.get()).editor).toMatchObject({
      latexProvider: "system",
      autosave: true,
      vim: true,
    })
    expect((await harness.caller.settings.get()).confirmOnQuit).toBe(false)
    await harness.caller.settings.updateEditor({ latexProvider: "bundled" })
    expect((await harness.caller.settings.get()).editor.latexProvider).toBe("bundled")
    await harness.caller.settings.updateEditor({ latexProvider: "auto" })
    expect((await harness.caller.settings.get()).editor.latexProvider).toBe("auto")
    await expect(
      harness.caller.settings.updateEditor({ latexProvider: "managed" as never }),
    ).rejects.toThrow()
  })
})

describe("confirm Overleaf commit", () => {
  it("defaults on and persists turning it off and back on", async () => {
    expect((await harness.caller.settings.get()).editor.confirmOverleafCommit).toBe(true)
    await harness.caller.settings.updateEditor({ confirmOverleafCommit: false })
    expect((await harness.caller.settings.get()).editor.confirmOverleafCommit).toBe(false)
    await harness.caller.settings.updateEditor({ confirmOverleafCommit: true })
    expect((await harness.caller.settings.get()).editor.confirmOverleafCommit).toBe(true)
  })
})
