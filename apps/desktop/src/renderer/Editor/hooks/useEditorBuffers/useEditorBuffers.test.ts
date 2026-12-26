import { act, renderHook, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { createFakeTrpcClient, type FakeHandlers } from "../../../test/fakeTrpcClient"
import { DEFAULT_EDITOR_SETTINGS, type OpenBuffer, useEditorBuffers } from "./useEditorBuffers"

/** Deferred mocked IPC boundaries make response ordering deterministic. */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const initial: OpenBuffer = {
  relPath: "notes.txt",
  content: "old",
  savedContent: "old",
  baseline: { mtimeMs: 1, size: 3 },
  externalChange: false,
  epoch: 0,
}

function setup(handlers: FakeHandlers, buffer: OpenBuffer, formatOnSave: boolean) {
  const stat = handlers["files.stat"] ?? (() => ({ exists: true, mtimeMs: 1, size: 3 }))
  const read = handlers["files.read"] ?? (() => ({ exists: true, content: "disk" }))
  const write = handlers["files.write"] ?? (() => ({ bytes: 3 }))
  const client = createFakeTrpcClient({
    "python.resolve": () => null,
    ...handlers,
    "files.stat": stat,
    "files.read": async (input) => {
      const result = (await read(input)) as Record<string, unknown>
      return {
        status: result.status ?? (result.exists ? "text" : "missing"),
        ...result,
        baseline: result.baseline ?? (await stat(input)),
      }
    },
    "files.write": async (input) => {
      const result = (await write(input)) as Record<string, unknown>
      return {
        status: "saved",
        ...result,
        baseline: result.baseline ?? (await stat(input)),
        matchesWrittenContent: result.matchesWrittenContent ?? true,
      }
    },
  })
  return renderHook(() =>
    useEditorBuffers({
      client,
      workspaceId: "race-test",
      initialBuffers: [buffer],
      initialActiveRelPath: buffer.relPath,
      settings: {
        ...DEFAULT_EDITOR_SETTINGS,
        diagnosticsEnabled: false,
        autosave: false,
        formatOnSave,
      },
    }),
  )
}

afterEach(() => vi.useRealTimers())

test("diagnostics exceptions surface through the editor error state (mocked IPC)", async () => {
  const client = createFakeTrpcClient({
    "python.resolve": () => null,
    "diagnostics.check": () => {
      throw new Error("checker crashed")
    },
  })
  const view = renderHook(() =>
    useEditorBuffers({
      client,
      workspaceId: "diagnostics-error",
      initialBuffers: [{ ...initial, relPath: "file.py" }],
      initialActiveRelPath: "file.py",
      settings: { ...DEFAULT_EDITOR_SETTINGS, diagnosticsEnabled: true },
    }),
  )
  await waitFor(() => expect(view.result.current.error).toContain("checker crashed"))
  expect(view.result.current.activeDiagnostics.checking).toBe(false)
})

describe("editor races (deferred mocked IPC)", () => {
  test.each([
    false,
    true,
  ])("save completion updates retained baselines across remount=%s", async (remount) => {
    const written = deferred<{ baseline: OpenBuffer["baseline"]; matchesWrittenContent: boolean }>()
    const write = vi.fn(() => written.promise)
    let diskBaseline = initial.baseline
    let retained: OpenBuffer[] = [initial]
    const retainedBuffers = {
      read: () => retained,
      update: (update: (buffers: OpenBuffer[]) => OpenBuffer[]) => {
        retained = update(retained)
      },
    }
    const client = createFakeTrpcClient({
      "files.stat": () => ({ exists: true, ...diskBaseline }),
      "files.write": write,
    })
    const mount = () =>
      renderHook(() =>
        useEditorBuffers({
          client,
          workspaceId: "retained-save",
          settings: DEFAULT_EDITOR_SETTINGS,
          initialBuffers: retained,
          initialActiveRelPath: "notes.txt",
          retainedBuffers,
          onBuffersChange: (buffers) => {
            retained = buffers
          },
        }),
      )
    const first = mount()
    act(() => first.result.current.onEdit("notes.txt", "written draft"))
    let saving!: Promise<boolean>
    act(() => {
      saving = first.result.current.saveFile("notes.txt")
    })
    await waitFor(() => expect(write).toHaveBeenCalledOnce())
    first.unmount()
    const second = remount ? mount() : null
    if (second)
      act(() => {
        second.result.current.onEdit("notes.txt", "newer draft")
        second.result.current.openUntitled("another.txt")
      })
    await act(async () => {
      diskBaseline = { mtimeMs: 2, size: 13 }
      written.resolve({ baseline: diskBaseline, matchesWrittenContent: true })
      await saving
    })
    const completed = retained[0]
    if (second) {
      expect(second.result.current.buffers[0]).toEqual(retained[0])
      expect(retained.map((buffer) => buffer.relPath)).toEqual(["notes.txt", "another.txt"])
      let saved = false
      await act(async () => {
        saved = await second.result.current.saveFile("notes.txt")
      })
      expect(saved).toBe(true)
      expect(second.result.current.buffers[0]).toMatchObject({
        content: "newer draft",
        savedContent: "newer draft",
        externalChange: false,
      })
      expect(write).toHaveBeenLastCalledWith({
        workspaceId: "retained-save",
        relPath: "notes.txt",
        content: "newer draft",
        expected: expect.objectContaining({ size: expect.any(Number) }),
      })
      second.unmount()
    }
    expect(completed).toMatchObject({
      content: remount ? "newer draft" : "written draft",
      savedContent: "written draft",
      baseline: { mtimeMs: 2, size: 13 },
      externalChange: false,
    })
  })
  test("late save records the exact written text and reports newer edits unsaved", async () => {
    const write = deferred<{ bytes: number }>()
    const view = setup({ "files.write": () => write.promise }, initial, false)
    act(() => view.result.current.onEdit("notes.txt", "first"))
    let saving!: Promise<boolean>
    act(() => {
      saving = view.result.current.saveFile("notes.txt")
    })
    await act(async () => {
      await Promise.resolve()
    })
    act(() => view.result.current.onEdit("notes.txt", "second"))
    let saved: boolean | undefined
    await act(async () => {
      write.resolve({ bytes: 5 })
      saved = await saving
    })
    expect(view.result.current.active).toMatchObject({ content: "second", savedContent: "first" })
    expect(saved).toBe(false)
  })

  test("Save As preserves edits made while saving and their dirty state", async () => {
    const write = deferred<{ bytes: number }>()
    const view = setup(
      {
        "files.write": () => write.promise,
        "files.stat": () => ({ exists: true, mtimeMs: 1, size: 0 }),
      },
      initial,
      false,
    )
    act(() => view.result.current.onEdit("notes.txt", "first"))
    let saving!: Promise<boolean>
    act(() => {
      saving = view.result.current.saveAs("notes.txt", "new.txt")
    })
    await act(async () => {
      await Promise.resolve()
    })
    act(() => view.result.current.onEdit("notes.txt", "second"))
    await act(async () => {
      write.resolve({ bytes: 5 })
      await saving
    })
    expect(view.result.current.active).toMatchObject({
      relPath: "new.txt",
      content: "second",
      savedContent: "first",
    })
  })

  test("late formatting preserves newer edits and exposes a conflict", async () => {
    const formatting = deferred<{ changed: boolean }>()
    const format = vi.fn(() => formatting.promise)
    const view = setup(
      {
        "diagnostics.format": format,
        "files.read": () => ({ exists: true, content: "formatted" }),
      },
      { ...initial, relPath: "main.py" },
      true,
    )
    act(() => view.result.current.onEdit("main.py", "first"))
    let saving!: Promise<boolean>
    act(() => {
      saving = view.result.current.saveFile("main.py")
    })
    await act(async () => {
      await vi.waitFor(() => expect(format).toHaveBeenCalled())
    })
    act(() => view.result.current.onEdit("main.py", "second"))
    await act(async () => {
      formatting.resolve({ changed: true })
      await saving
    })
    expect(view.result.current.active).toMatchObject({
      content: "second",
      savedContent: "formatted",
      externalChange: true,
    })
  })

  test("late external reload preserves a newer edit and exposes a conflict", async () => {
    vi.useFakeTimers()
    const read = deferred<{ exists: boolean; content: string }>()
    const readCall = vi.fn(() => read.promise)
    const view = setup(
      { "files.stat": () => ({ exists: true, mtimeMs: 2, size: 4 }), "files.read": readCall },
      initial,
      false,
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500)
    })
    expect(readCall).toHaveBeenCalled()
    act(() => view.result.current.onEdit("notes.txt", "second"))
    await act(async () => {
      read.resolve({ exists: true, content: "disk" })
      await Promise.resolve()
    })
    expect(view.result.current.active).toMatchObject({
      content: "second",
      savedContent: "old",
      externalChange: true,
    })
  })

  test("a completed save cannot alter a closed and reopened buffer", async () => {
    const stat = deferred<{ exists: boolean; mtimeMs: number; size: number }>()
    let calls = 0
    const view = setup(
      {
        "files.stat": () => (++calls === 1 ? { exists: true, mtimeMs: 1, size: 3 } : stat.promise),
      },
      initial,
      false,
    )
    act(() => view.result.current.onEdit("notes.txt", "first"))
    let saving!: Promise<boolean>
    act(() => {
      saving = view.result.current.saveFile("notes.txt")
    })
    await act(async () => {
      await Promise.resolve()
    })
    act(() => {
      view.result.current.closeFile("notes.txt")
      view.result.current.openUntitled("notes.txt")
      view.result.current.onEdit("notes.txt", "new instance")
    })
    await act(async () => {
      stat.resolve({ exists: true, mtimeMs: 2, size: 5 })
      await saving
    })
    expect(view.result.current.active).toMatchObject({ content: "new instance", savedContent: "" })
  })

  test("same-path saves wait for preceding writes including across hook remount", async () => {
    const write = deferred<{ bytes: number }>()
    const firstWrite = vi.fn(() => write.promise)
    const first = setup({ "files.write": firstWrite }, initial, false)
    act(() => first.result.current.onEdit("notes.txt", "first"))
    let saving!: Promise<boolean>
    act(() => {
      saving = first.result.current.saveFile("notes.txt")
    })
    await act(async () => {
      await vi.waitFor(() => expect(firstWrite).toHaveBeenCalled())
    })
    first.unmount()
    const secondWrite = vi.fn(() => ({ bytes: 6 }))
    const second = setup({ "files.write": secondWrite }, { ...initial, content: "second" }, false)
    let secondSaving!: Promise<boolean>
    act(() => {
      secondSaving = second.result.current.saveFile("notes.txt")
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(secondWrite).not.toHaveBeenCalled()
    await act(async () => {
      write.resolve({ bytes: 5 })
      await saving
      await secondSaving
    })
    expect(secondWrite).toHaveBeenCalledOnce()
  })

  test("conflicting saves remain blocked until an explicit resolution", async () => {
    const write = vi.fn(() => ({ bytes: 5 }))
    const view = setup(
      { "files.write": write },
      { ...initial, content: "local", externalChange: true },
      false,
    )
    let saved: boolean | undefined
    await act(async () => {
      saved = await view.result.current.saveFile("notes.txt")
    })
    expect(saved).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })
})

test("queued older saves cannot undo an explicit reload (deferred mocked IPC)", async () => {
  const read = deferred<{ exists: boolean; content: string }>()
  const readCall = vi.fn(() => read.promise)
  const write = vi.fn(() => ({ bytes: 3 }))
  const view = setup(
    { "files.read": readCall, "files.write": write },
    { ...initial, content: "local" },
    false,
  )
  let loading!: Promise<boolean>
  act(() => {
    loading = view.result.current.reloadFile("notes.txt")
  })
  await act(async () => {
    await vi.waitFor(() => expect(readCall).toHaveBeenCalled())
  })
  let saving!: Promise<boolean>
  act(() => {
    saving = view.result.current.saveFile("notes.txt")
  })
  await act(async () => {
    read.resolve({ exists: true, content: "disk" })
    await loading
    await saving
  })
  expect(write).not.toHaveBeenCalled()
  expect(view.result.current.active).toMatchObject({ content: "disk", savedContent: "disk" })
})

test.each([
  "saveAs",
  "format",
  "reload",
] as const)("late %s cannot change a reopened instance (deferred mocked IPC)", async (kind) => {
  const boundary = deferred<void>()
  const reached = vi.fn(async () => {
    await boundary.promise
    return { exists: true, content: "late disk", changed: true, bytes: 3 }
  })
  const relPath = kind === "format" ? "main.py" : "notes.txt"
  const view = setup(
    {
      "files.stat": (input) => ({
        exists: true,
        mtimeMs: 1,
        size: (input as { relPath: string }).relPath === "new.txt" ? 0 : 3,
      }),
      [kind === "saveAs" ? "files.write" : kind === "format" ? "diagnostics.format" : "files.read"]:
        reached,
    },
    { ...initial, relPath },
    kind === "format",
  )
  let operation!: Promise<boolean>
  act(() => {
    operation =
      kind === "saveAs"
        ? view.result.current.saveAs(relPath, "new.txt")
        : kind === "format"
          ? view.result.current.saveFile(relPath)
          : view.result.current.reloadFile(relPath)
  })
  await act(async () => {
    await vi.waitFor(() => expect(reached).toHaveBeenCalled())
  })
  act(() => view.result.current.closeFile(relPath))
  act(() => view.result.current.openUntitled(relPath))
  act(() => view.result.current.onEdit(relPath, "reopened edit"))
  let saved: boolean | undefined
  await act(async () => {
    boundary.resolve()
    saved = await operation
  })
  expect(saved).toBe(false)
  expect(view.result.current.active).toMatchObject({
    relPath,
    content: "reopened edit",
    savedContent: "",
    externalChange: false,
  })
})

test("writes wait for formatter completion on the same destination (deferred mocked IPC)", async () => {
  const formatting = deferred<{ changed: boolean }>()
  const format = vi.fn(() => formatting.promise)
  const write = vi.fn(() => ({ bytes: 3 }))
  const view = setup(
    { "files.write": write, "diagnostics.format": format },
    { ...initial, relPath: "main.py" },
    true,
  )
  let first!: Promise<boolean>
  act(() => {
    first = view.result.current.saveFile("main.py")
  })
  await act(async () => {
    await vi.waitFor(() => expect(format).toHaveBeenCalled())
  })
  act(() => view.result.current.onEdit("main.py", "second"))
  let second!: Promise<boolean>
  act(() => {
    second = view.result.current.saveFile("main.py")
  })
  await act(async () => {
    await Promise.resolve()
  })
  expect(write).toHaveBeenCalledTimes(1)
  await act(async () => {
    formatting.resolve({ changed: false })
    await first
    await second
  })
  expect(write).toHaveBeenCalledTimes(2)
  expect(view.result.current.active).toMatchObject({ content: "second", savedContent: "second" })
})

test.each([
  "save",
  "saveAs",
] as const)("%s detects an external replacement before post-write verification (mocked IPC)", async (kind) => {
  let disk = "old"
  let mtimeMs = 1
  const writes = vi.fn((input: unknown) => {
    const text = (input as { content: string }).content
    disk = "external replacement"
    mtimeMs += 1
    return {
      bytes: text.length,
      baseline: { mtimeMs, size: disk.length },
      matchesWrittenContent: false,
    }
  })
  const view = setup(
    {
      "files.stat": (input) => ({
        exists: true,
        mtimeMs,
        size:
          kind === "saveAs" && mtimeMs === 1 && (input as { relPath: string }).relPath === "new.txt"
            ? 0
            : disk.length,
      }),
      "files.write": writes,
    },
    initial,
    false,
  )
  act(() => view.result.current.onEdit("notes.txt", "local first"))
  let saved: boolean | undefined
  await act(async () => {
    saved =
      kind === "save"
        ? await view.result.current.saveFile("notes.txt")
        : await view.result.current.saveAs("notes.txt", "new.txt")
  })
  expect(saved).toBe(false)
  expect(view.result.current.active).toMatchObject({
    content: "local first",
    savedContent: "local first",
    externalChange: true,
  })
  const path = kind === "save" ? "notes.txt" : "new.txt"
  expect(view.result.current.tabs).toEqual([{ relPath: path, dirty: true, notSaved: false }])
  act(() => view.result.current.onEdit(path, "local second"))
  await act(async () => {
    await view.result.current.saveFile(path)
  })
  expect(writes).toHaveBeenCalledOnce()
  expect(disk).toBe("external replacement")
})

test("opening uses the fingerprint paired with the returned text (mocked IPC)", async () => {
  const write = vi.fn(() => ({ bytes: 3 }))
  const view = setup(
    {
      "files.read": () => ({
        exists: true,
        content: "read text",
        baseline: { mtimeMs: 2, size: 9 },
      }),
      "files.stat": () => ({ exists: true, mtimeMs: 3, size: 14 }),
      "files.write": write,
    },
    initial,
    false,
  )
  await act(async () => {
    await view.result.current.openFile("another.txt")
  })
  act(() => view.result.current.onEdit("another.txt", "local edit"))
  await act(async () => {
    await view.result.current.saveFile("another.txt")
  })
  expect(write).not.toHaveBeenCalled()
  expect(view.result.current.active?.externalChange).toBe(true)
})

test("Python typing preserves the diagnostics source until file identity or results change", async () => {
  const client = createFakeTrpcClient({
    "python.resolve": () => null,
    "diagnostics.check": () => ({ diagnostics: [], toolsAvailable: true, missing: [] }),
  })
  const view = renderHook(() =>
    useEditorBuffers({
      client,
      workspaceId: "diagnostics-stability",
      settings: { ...DEFAULT_EDITOR_SETTINGS, diagnosticsEnabled: true, autosave: false },
      initialBuffers: [{ ...initial, relPath: "module.py" }],
      initialActiveRelPath: "module.py",
    }),
  )
  await act(async () => {
    await Promise.resolve()
  })
  const source = view.result.current.diagnosticsSource
  expect(source).toBeTypeOf("function")
  act(() => view.result.current.onEdit("module.py", "new Python content"))
  expect(view.result.current.diagnosticsSource).toBe(source)
})

describe("bounded editor outcomes (mocked IPC)", () => {
  const rejected = {
    status: "oversized",
    exists: true,
    size: 10_000_001,
    limit: 10_000_000,
    baseline: { exists: true, mtimeMs: 9, size: 10_000_001 },
  }
  test("rejected open creates no buffer and preserves the active draft", async () => {
    const view = setup({ "files.read": () => rejected }, initial, false)
    act(() => view.result.current.onEdit(initial.relPath, "draft"))
    await act(async () => {
      await view.result.current.openFile("large.txt")
    })
    expect(view.result.current.buffers).toHaveLength(1)
    expect(view.result.current.active).toMatchObject({
      content: "draft",
      savedContent: "old",
      baseline: initial.baseline,
    })
    expect(view.result.current.rejectedRead).toMatchObject({
      relPath: "large.txt",
      size: 10_000_001,
    })
  })
  test.each([
    "oversized",
    "binary",
  ])("rejected %s reload preserves draft and baseline and pauses saving", async (status) => {
    const view = setup({ "files.read": () => ({ ...rejected, status }) }, initial, false)
    act(() => view.result.current.onEdit(initial.relPath, "draft"))
    let result: boolean | undefined
    await act(async () => {
      result = await view.result.current.reloadFile(initial.relPath)
    })
    expect(result).toBe(false)
    expect(view.result.current.active).toMatchObject({
      content: "draft",
      savedContent: "old",
      baseline: initial.baseline,
      externalChange: true,
    })
    expect(view.result.current.rejectedRead?.status).toBe(status)
  })
  test("rejected formatter reload preserves draft and old baseline after the write", async () => {
    const buffer = { ...initial, relPath: "main.py" }
    const view = setup(
      { "files.read": () => rejected, "diagnostics.format": () => ({ changed: true }) },
      buffer,
      true,
    )
    act(() => view.result.current.onEdit(buffer.relPath, "draft"))
    let result: boolean | undefined
    await act(async () => {
      result = await view.result.current.saveFile(buffer.relPath)
    })
    expect(result).toBe(false)
    expect(view.result.current.active).toMatchObject({
      content: "draft",
      savedContent: "old",
      baseline: initial.baseline,
      externalChange: true,
    })
  })
})

describe("diagnostics ordering and external edits (mocked IPC)", () => {
  const clean: import("../../utils/pythonDiagnostics").DiagnosticsRunResult = {
    diagnostics: [],
    toolsAvailable: true,
    missing: [],
  }
  function diagnosticsSetup() {
    const requests: ReturnType<typeof deferred<typeof clean>>[] = []
    const check = vi.fn(() => {
      const request = deferred<typeof clean>()
      requests.push(request)
      return request.promise
    })
    const client = createFakeTrpcClient({
      "python.resolve": () => null,
      "diagnostics.check": check,
      "files.stat": () => ({ exists: true, mtimeMs: 2, size: 4 }),
      "files.read": () => ({ status: "text", content: "new", baseline: { mtimeMs: 2, size: 4 } }),
    })
    const view = renderHook(() =>
      useEditorBuffers({
        client,
        workspaceId: "diagnostics-order",
        initialBuffers: [{ ...initial, relPath: "file.py" }],
        initialActiveRelPath: "file.py",
        settings: { ...DEFAULT_EDITOR_SETTINGS, diagnosticsEnabled: true, autosave: false },
      }),
    )
    const finish = (index: number, result: typeof clean): void => {
      const request = requests[index]
      if (!request) throw new Error(`Missing diagnostics request ${index}`)
      request.resolve(result)
    }
    return { view, finish, check }
  }
  test("only the latest request can set results, including after close and reopen", async () => {
    const { view, finish } = diagnosticsSetup()
    act(() => {
      void view.result.current.refreshDiagnostics()
    })
    await act(async () => {
      finish(1, clean)
    })
    await act(async () => {
      finish(0, { ...clean, missing: ["old checker"] })
    })
    expect(view.result.current.statusMissing).toEqual([])
    act(() => {
      void view.result.current.refreshDiagnostics()
    })
    act(() => view.result.current.closeFile("file.py"))
    await act(async () => {
      await view.result.current.openFile("file.py")
    })
    await act(async () => {
      finish(3, clean)
    })
    await act(async () => {
      finish(2, { ...clean, missing: ["closed buffer"] })
    })
    expect(view.result.current.statusMissing).toEqual([])
  })
  test("external reload invalidates a pending check without starting another, and explicit refresh recovers", async () => {
    vi.useFakeTimers()
    const { view, finish, check } = diagnosticsSetup()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500)
    })
    expect(view.result.current.active?.content).toBe("new")
    expect(check).toHaveBeenCalledTimes(1)
    expect(view.result.current.activeDiagnostics.outdated).toBe(true)
    await act(async () => {
      finish(0, clean)
    })
    expect(view.result.current.activeDiagnostics.hasRun).toBe(false)
    act(() => {
      void view.result.current.refreshDiagnostics()
    })
    await act(async () => {
      finish(1, clean)
    })
    expect(view.result.current.activeDiagnostics.outdated).toBe(false)
    expect(view.result.current.activeDiagnostics.hasRun).toBe(true)
  })
})

test("Python checks wait for a workspace during navigation", async () => {
  const resolve = vi.fn(() => null)
  const check = vi.fn(() => ({ diagnostics: [], toolsAvailable: true, missing: [] }))
  const client = createFakeTrpcClient({ "python.resolve": resolve, "diagnostics.check": check })
  const view = renderHook(
    ({ workspaceId }) =>
      useEditorBuffers({
        client,
        workspaceId,
        initialBuffers: [{ ...initial, relPath: "file.py" }],
        initialActiveRelPath: "file.py",
        settings: { ...DEFAULT_EDITOR_SETTINGS, diagnosticsEnabled: true, autosave: false },
      }),
    { initialProps: { workspaceId: "" } },
  )
  expect(resolve).not.toHaveBeenCalled()
  expect(check).not.toHaveBeenCalled()
  view.rerender({ workspaceId: "available" })
  await waitFor(() => expect(check).toHaveBeenCalledTimes(1))
  expect(resolve).toHaveBeenCalledTimes(1)
})

/** PDFs use viewer metadata and must never pass through editable text (mocked IPC). */
test("opens PDFs as read-only viewer tabs without reading or saving binary text", async () => {
  const read = vi.fn(() => ({
    status: "binary",
    exists: true,
    size: 100,
    baseline: { mtimeMs: 2, size: 100 },
  }))
  const write = vi.fn()
  const view = setup({ "files.read": read, "files.write": write }, initial, false)
  await act(() => view.result.current.openFile("build/main.pdf"))
  expect(view.result.current.active).toMatchObject({ relPath: "build/main.pdf", kind: "pdf" })
  expect(read).not.toHaveBeenCalled()
  await act(() => view.result.current.saveFile("build/main.pdf"))
  expect(write).not.toHaveBeenCalled()
})

/** A missing PDF must report failure instead of silently leaving the prior tab selected. */
test("reports missing PDFs without adding an unreadable tab (mocked IPC)", async () => {
  const view = setup(
    { "files.stat": () => ({ exists: false, mtimeMs: 0, size: 0 }) },
    initial,
    false,
  )
  await act(() => view.result.current.openFile("missing.pdf"))
  expect(view.result.current.error).toContain("File does not exist: missing.pdf")
  expect(view.result.current.buffers.map((buffer) => buffer.relPath)).toEqual(["notes.txt"])
})

/** Splits show several files at once, so a file without focus must also pick up disk edits. */
test("an open file without focus picks up changes on disk (mocked IPC)", async () => {
  vi.useFakeTimers()
  const changed = { exists: true, mtimeMs: 2, size: 4 }
  const unchanged = { exists: true, mtimeMs: 1, size: 3 }
  let diskContent = "first"
  const view = setup(
    {
      "files.stat": (input) =>
        (input as { relPath: string }).relPath === "other.txt" ? { ...changed } : unchanged,
      "files.read": () => ({ exists: true, content: diskContent }),
    },
    initial,
    false,
  )
  await act(async () => {
    await view.result.current.openFile("other.txt")
  })
  // openFile focuses the new file; focus the first file again so other.txt is in the background.
  act(() => view.result.current.setActiveRelPath("notes.txt"))
  changed.mtimeMs = 3
  diskContent = "disk"
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_500)
  })
  expect(
    view.result.current.buffers.find((buffer) => buffer.relPath === "other.txt"),
  ).toMatchObject({ content: "disk", savedContent: "disk" })
  expect(view.result.current.active?.relPath).toBe("notes.txt")
})

test("a save the server refuses as a conflict keeps the text and shows the conflict (mocked IPC)", async () => {
  const write = vi.fn(() => ({
    status: "conflict",
    baseline: { exists: true, mtimeMs: 9, size: 9 },
  }))
  const view = setup({ "files.write": write }, initial, false)
  act(() => view.result.current.onEdit("notes.txt", "my text"))
  let saved: boolean | undefined
  await act(async () => {
    saved = await view.result.current.saveFile("notes.txt")
  })
  expect(saved).toBe(false)
  expect(write).toHaveBeenCalledWith(expect.objectContaining({ expected: { mtimeMs: 1, size: 3 } }))
  expect(view.result.current.active).toMatchObject({
    content: "my text",
    savedContent: "old",
    externalChange: true,
  })
})

test("a save with no reply from the server marks the tab not saved and keeps the text (mocked IPC)", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const reply = deferred<Record<string, unknown>>()
  const view = setup({ "files.write": () => reply.promise }, initial, false)
  act(() => view.result.current.onEdit("notes.txt", "offline text"))
  let saving: Promise<boolean> | undefined
  act(() => {
    saving = view.result.current.saveFile("notes.txt")
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(6_000)
  })
  expect(view.result.current.tabs).toEqual([{ relPath: "notes.txt", dirty: true, notSaved: true }])
  expect(view.result.current.active?.content).toBe("offline text")
  // The server answers later: the save completes and the mark clears.
  await act(async () => {
    reply.resolve({})
    await saving
  })
  expect(view.result.current.tabs).toEqual([
    { relPath: "notes.txt", dirty: false, notSaved: false },
  ])
})

/** A restored tab waits for its workspace: a slow `ensureMain` (a project on another machine) must not reload with an empty id (mocked IPC). */
test("restored tabs reload their file once the workspace id arrives (mocked IPC)", async () => {
  vi.useFakeTimers()
  const stat = vi.fn((input: unknown) => {
    if (!(input as { workspaceId: string }).workspaceId) throw new Error("too_small workspaceId")
    return { exists: true, mtimeMs: 2, size: 4 }
  })
  const client = createFakeTrpcClient({
    "python.resolve": () => null,
    "files.stat": stat,
    "files.read": () => ({
      status: "text",
      exists: true,
      content: "disk",
      baseline: { mtimeMs: 2, size: 4 },
    }),
  })
  const view = renderHook(
    ({ workspaceId }) =>
      useEditorBuffers({
        client,
        workspaceId,
        initialBuffers: [initial],
        initialActiveRelPath: initial.relPath,
        settings: { ...DEFAULT_EDITOR_SETTINGS, diagnosticsEnabled: false, autosave: false },
      }),
    { initialProps: { workspaceId: "" } },
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3_000)
  })
  expect(view.result.current.error).toBeNull()
  expect(stat).not.toHaveBeenCalled()
  view.rerender({ workspaceId: "remote-main" })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_500)
  })
  expect(view.result.current.error).toBeNull()
  expect(view.result.current.active).toMatchObject({ content: "disk", savedContent: "disk" })
})

test("Project Watch checks only watched files more often until turned off (mocked IPC)", async () => {
  vi.useFakeTimers()
  const stat = vi.fn(() => ({ exists: true, mtimeMs: 1, size: 3 }))
  const view = setup({ "files.stat": stat }, initial, false)
  await act(async () => {
    await view.result.current.openFile("other.txt")
  })
  stat.mockClear()
  act(() => view.result.current.setWatching(initial.relPath, true))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500)
  })
  expect(stat).toHaveBeenCalledTimes(1)
  expect(stat).toHaveBeenCalledWith(expect.objectContaining({ relPath: initial.relPath }))
  stat.mockClear()
  act(() => view.result.current.setWatching(initial.relPath, false))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500)
  })
  expect(stat).not.toHaveBeenCalled()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
  expect(stat).toHaveBeenCalledTimes(2)
})

test("Project Watch keeps clean text while a file is missing and reads its replacement (mocked IPC)", async () => {
  vi.useFakeTimers()
  let missing = true
  const view = setup(
    {
      "files.stat": () =>
        missing ? { exists: false, mtimeMs: 0, size: 0 } : { exists: true, mtimeMs: 1, size: 3 },
      "files.read": () =>
        missing ? { exists: false, content: "" } : { exists: true, content: "new" },
    },
    { ...initial, watching: true },
    false,
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500)
  })
  expect(view.result.current.active).toMatchObject({ content: "old", waitingForFile: true })
  // A replacement may preserve the old file's size and timestamp.
  missing = false
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500)
  })
  expect(view.result.current.active).toMatchObject({ content: "new", savedContent: "new" })
  expect(view.result.current.active?.waitingForFile).toBeFalsy()
})
