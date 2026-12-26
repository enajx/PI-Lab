import { randomUUID } from "node:crypto"
import type { Dirent } from "node:fs"
import { constants } from "node:fs"
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises"
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path"
import type { Project } from "@pi-lab/local-db"
import { TRPCError } from "@trpc/server"
import { resolveInsideDir } from "../../files/files"
import {
  addListResource,
  type ParsedTask,
  type ParsedTaskDocument,
  parseTaskDocument,
  reindentBlock,
  renderNewTask,
  renderUpdatedTask,
  selectTask,
  type TaskFields,
  taskRevision,
} from "./markdown"
import type {
  ScienceTask,
  TaskListing,
  TaskResourceStyle,
  TaskSelector,
  TaskSource,
  TaskStatus,
} from "./model"

const TODO_MARKDOWN_NAME = /todo.*\.md$/i
/** Whether a root TODO Markdown filename is one of the default names. */
export function isCanonicalTaskFile(name: string): boolean {
  return name.toLowerCase() === "todo.md" || name.toLowerCase() === "todos.md"
}

export interface DiscoveredTaskFile {
  state: TaskSource["state"]
  relPath: string | null
  candidates: string[]
  error?: string
}

/** Default TODO files can link to shared Markdown outside the project. */
async function checkLinkedTaskFile(target: string): Promise<void> {
  if (extname(target).toLowerCase() !== ".md" || !(await stat(target)).isFile()) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "The TODO link must point to a Markdown file",
    })
  }
}

/** Discover a project's human-owned root TODO Markdown document. */
export async function discoverTaskFile(repoPath: string): Promise<DiscoveredTaskFile> {
  let entries: Dirent[]
  try {
    entries = await readdir(repoPath, { withFileTypes: true })
  } catch (error) {
    return { state: "error", relPath: null, candidates: [], error: errorMessage(error) }
  }

  const candidates = entries
    .filter(
      (entry) =>
        (entry.isFile() && TODO_MARKDOWN_NAME.test(entry.name)) ||
        (entry.isSymbolicLink() && isCanonicalTaskFile(entry.name)),
    )
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
  if (candidates.length === 0) return { state: "missing", relPath: null, candidates }

  const canonical = candidates.filter(isCanonicalTaskFile)
  if (canonical.length === 1) {
    const relPath = canonical[0]
    if (!relPath) throw new Error("Canonical TODO candidate is missing")
    if (entries.some((entry) => entry.name === relPath && entry.isSymbolicLink())) {
      try {
        await checkLinkedTaskFile(await realpath(join(repoPath, relPath)))
      } catch (error) {
        return { state: "error", relPath: null, candidates, error: errorMessage(error) }
      }
    }
    return { state: "ready", relPath, candidates }
  }
  if (canonical.length > 1 || candidates.length > 1) {
    return { state: "ambiguous", relPath: null, candidates }
  }
  const relPath = candidates[0]
  if (!relPath) throw new Error("TODO candidate is missing")
  return { state: "ready", relPath, candidates }
}

/** Aggregate each project's selected or discovered Markdown task source. */
export async function listProjectTasks(projectRows: Project[]): Promise<TaskListing> {
  const sources: TaskSource[] = []
  const tasks: ScienceTask[] = []

  for (const project of [...projectRows].sort((a, b) => a.name.localeCompare(b.name))) {
    const discovered = project.taskRelPath
      ? { state: "ready" as const, relPath: project.taskRelPath, candidates: [project.taskRelPath] }
      : await discoverTaskFile(project.repoPath)
    if (discovered.state !== "ready" || !discovered.relPath) {
      sources.push({
        projectId: project.id,
        projectName: project.name,
        state: discovered.state,
        relPath: discovered.relPath,
        path: discovered.relPath ? join(project.repoPath, discovered.relPath) : null,
        candidates: discovered.candidates,
        revision: null,
        headings: [],
        boardHeadings: [],
        ...(discovered.error ? { error: discovered.error } : {}),
      })
      continue
    }

    try {
      await validateTaskRelPath(project, discovered.relPath)
      const content = await readFile(join(project.repoPath, discovered.relPath), "utf8")
      const document = parseTaskDocument(content, project, discovered.relPath)
      sources.push({
        projectId: project.id,
        projectName: project.name,
        state: "ready",
        relPath: discovered.relPath,
        path: join(project.repoPath, discovered.relPath),
        candidates: discovered.candidates,
        revision: document.revision,
        headings: document.headings.map((heading) => ({
          key: heading.key,
          label: heading.label,
          path: heading.path,
        })),
        boardHeadings: document.boardHeadings,
      })
      tasks.push(...document.tasks.map(toPublicTask))
    } catch (error) {
      sources.push({
        projectId: project.id,
        projectName: project.name,
        state: "error",
        relPath: discovered.relPath,
        path: join(project.repoPath, discovered.relPath),
        candidates: discovered.candidates,
        revision: null,
        headings: [],
        boardHeadings: [],
        error: errorMessage(error),
      })
    }
  }

  return { sources, tasks }
}

export interface MutationFile {
  project: Project
  relPath: string
  expectedRevision: string
}

export interface CreateTaskInput {
  project: Project
  relPath: string
  expectedRevision: string | null
  fields: TaskFields
  headingKey?: string
}

/** Create a task at the end of a document or heading section. */
export async function createTask(input: CreateTaskInput): Promise<{
  task: ScienceTask
  revision: string
}> {
  await validateTaskRelPath(input.project, input.relPath)
  const path = join(input.project.repoPath, input.relPath)
  const current = await readOptionalFile(path)
  assertRevision(current === null ? null : taskRevision(current), input.expectedRevision)
  const content = current ?? ""
  const document = parseTaskDocument(content, input.project, input.relPath)
  const rendered = renderNewTask(input.fields, document.newline)
  const insertion = resolveInsertion(document, input.headingKey)
  const next = insertBlock(content, insertion, rendered.block, document.newline)
  await atomicWrite(path, next, input.expectedRevision)
  const parsed = parseTaskDocument(next, input.project, input.relPath)
  const task = parsed.tasks.find((candidate) => candidate.id === rendered.id)
  if (!task) throw new Error("Created task could not be read back")
  return { task: toPublicTask(task), revision: parsed.revision }
}

export interface UpdateTaskInput extends MutationFile {
  selector: TaskSelector
  patch: Partial<TaskFields>
}

/** Update one exact task block and preserve all unrelated source bytes. */
export async function updateTask(input: UpdateTaskInput): Promise<{
  task: ScienceTask
  revision: string
}> {
  const { document, task, path } = await loadMutationTarget(input)
  const fields = mergeFields(task, input.patch)
  const rendered = renderUpdatedTask(task, fields, document.newline)
  const next = replaceRange(document.content, task.source.start, task.source.end, rendered.block)
  await atomicWrite(path, next, input.expectedRevision)
  return readBackTask(next, input.project, input.relPath, rendered.id)
}

export interface AddSubTaskInput extends MutationFile {
  /** The task the new sub-task goes under. */
  selector: TaskSelector
  title: string
}

/**
 * Add a planned sub-task as the last indented checkbox under a task. The task's
 * own bytes are not changed. A sub-task can't have sub-tasks (two levels).
 */
export async function addSubTask(input: AddSubTaskInput): Promise<{
  task: ScienceTask
  subTask: ScienceTask
  revision: string
}> {
  const { document, task, path } = await loadMutationTarget(input)
  if (task.parentKey !== null) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `${TWO_LEVELS} "${task.title}" is a sub-task and can't have sub-tasks.`,
    })
  }
  const rendered = renderNewTask(
    {
      title: input.title,
      details: "",
      status: "planned",
      priority: null,
      labels: [],
      owner: null,
      rq: null,
      review: null,
      blocks: [],
      blockedBy: [],
      related: [],
      resourceTags: [],
      issue: null,
    },
    document.newline,
  )
  const firstSubTask = document.tasks.find((candidate) => candidate.parentKey === task.key)
  const indent =
    firstSubTask?.indent ?? task.indent + " ".repeat(task.marker.length + task.spacing.length)
  const block = reindentBlock(rendered.block, "", indent)
  const next = insertBlock(document.content, task.subtreeEnd, block, document.newline)
  await atomicWrite(path, next, input.expectedRevision)
  const parsed = parseTaskDocument(next, input.project, input.relPath)
  const parent = selectTask(parsed, input.selector)
  const subTask = parsed.tasks.find((candidate) => candidate.id === rendered.id)
  if (!parent || !subTask) throw new Error("Added sub-task could not be read back")
  return { task: toPublicTask(parent), subTask: toPublicTask(subTask), revision: parsed.revision }
}

export interface AddResourceInput extends MutationFile {
  selector: TaskSelector
  /** A web link, or a file path relative to the TODO file's folder or absolute. */
  resource: { target: string; label: string }
  /** Settings > Tasks: a "Resources:" list item in the details, or a `#resource/` tag. */
  style: TaskResourceStyle
}

/**
 * Add a resource to a task, in the given style. A target the task already has
 * (in either style) is refused.
 */
export async function addResource(input: AddResourceInput): Promise<{
  task: ScienceTask
  revision: string
}> {
  const { document, task, path } = await loadMutationTarget(input)
  const fields = withResource(task, input.resource, input.style)
  const rendered = renderUpdatedTask(task, fields, document.newline)
  const next = replaceRange(document.content, task.source.start, task.source.end, rendered.block)
  await atomicWrite(path, next, input.expectedRevision)
  return readBackTask(next, input.project, input.relPath, rendered.id)
}

/** The task's fields with one more resource; an image in a list is embedded. */
function withResource(
  task: ParsedTask,
  resource: { target: string; label: string },
  style: TaskResourceStyle,
): TaskFields {
  if (task.resources.some((existing) => existing.target === resource.target)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `${resource.target} is already a resource of this task`,
    })
  }
  if (style === "tag") {
    return mergeFields(task, { resourceTags: [...task.resourceTags, resource.target] })
  }
  const embed = IMAGE_EXTENSION.test(resource.target.split(/[?#]/, 1)[0] ?? "")
  return mergeFields(task, { details: addListResource(task.details, { ...resource, embed }) })
}

export interface AttachFileInput extends MutationFile {
  selector: TaskSelector
  /** Full path of the file to copy into the project. */
  sourcePath: string
  /** Attachments folder, relative to the project root. */
  folder: string
  /** How the copied file is added to the task's resources (Settings > Tasks). */
  style: TaskResourceStyle
}

/**
 * Copy a file into the project's attachments folder and add it to the task's
 * resources, as a "Resources:" list item (an image is embedded, `![name](path)`)
 * or a `#resource/` tag. A taken file name gets a number (`name-1.ext`); an
 * existing file is never replaced. The path is relative to the TODO file.
 */
export async function attachFile(input: AttachFileInput): Promise<{
  task: ScienceTask
  revision: string
  attachedRelPath: string
}> {
  const { document, task, path } = await loadMutationTarget(input)
  const source = await stat(input.sourcePath)
  if (!source.isFile()) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `Not a file: ${input.sourcePath}` })
  }
  const folder = resolveInsideDir(input.project.repoPath, input.folder)
  await mkdir(folder, { recursive: true })
  const target = await copyToFreeName(input.sourcePath, folder)
  const attachedRelPath = relative(input.project.repoPath, target).split(sep).join("/")
  const linkPath = posix.relative(posix.dirname(input.relPath), attachedRelPath)
  const fields = withResource(
    task,
    { target: linkPath, label: basename(input.sourcePath) },
    input.style,
  )
  const rendered = renderUpdatedTask(task, fields, document.newline)
  const next = replaceRange(document.content, task.source.start, task.source.end, rendered.block)
  // A refused write (a conflict) removes the copy, so a retry gets the same name.
  await atomicWrite(path, next, input.expectedRevision).catch(async (error: unknown) => {
    await unlink(target)
    throw error
  })
  const result = await readBackTask(next, input.project, input.relPath, rendered.id)
  return { ...result, attachedRelPath }
}

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|svg|bmp)$/i

/** Copy `sourcePath` into `folder` under its own name, or `name-N.ext` when that is taken. */
async function copyToFreeName(sourcePath: string, folder: string): Promise<string> {
  const extension = extname(sourcePath)
  const stem = basename(sourcePath, extension)
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const name = attempt === 0 ? `${stem}${extension}` : `${stem}-${attempt}${extension}`
    const target = join(folder, name)
    const copied = await copyFile(sourcePath, target, constants.COPYFILE_EXCL).then(
      () => true,
      (error: unknown) => {
        if (isAlreadyExists(error)) return false
        throw error
      },
    )
    if (copied) return target
  }
  throw new Error(`No free file name for ${basename(sourcePath)} in ${folder}`)
}

function isAlreadyExists(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "EEXIST"
  )
}

/** The whole TODO Markdown and its revision, for editing it as Markdown. */
export async function readTaskMarkdown(
  project: Project,
  relPath: string,
): Promise<{ content: string; revision: string }> {
  await validateTaskRelPath(project, relPath)
  const content = await readRequiredFile(join(project.repoPath, relPath))
  return { content, revision: taskRevision(content) }
}

/**
 * Replace the whole TODO Markdown with text edited as Markdown. Like every task
 * edit, it is refused as a conflict when the file no longer has `expectedRevision`.
 */
export async function writeTaskMarkdown(
  input: MutationFile & { content: string },
): Promise<{ revision: string }> {
  await validateTaskRelPath(input.project, input.relPath)
  await atomicWrite(
    join(input.project.repoPath, input.relPath),
    input.content,
    input.expectedRevision,
  )
  return { revision: taskRevision(input.content) }
}

export interface DeleteTaskInput extends MutationFile {
  selector: TaskSelector
}

/**
 * Delete one task block with its sub-tasks, leaving the rest of the
 * human-authored file untouched.
 */
export async function deleteTask(input: DeleteTaskInput): Promise<{ revision: string }> {
  const { document, task, path } = await loadMutationTarget(input)
  const next = replaceRange(document.content, task.source.start, task.subtreeEnd, "")
  await atomicWrite(path, next, input.expectedRevision)
  return { revision: taskRevision(next) }
}

/**
 * Where a moved task goes: a status, the end of a heading's own tasks (as a
 * top-level task, with a new status when `status` is given), or next to
 * another task: `before`/`after` it at its level, or as its last sub-task (`child`).
 */
export type TaskDestination =
  | { mode: "status"; status: TaskStatus }
  | { mode: "heading"; headingKey: string; status?: TaskStatus }
  | { mode: "place"; anchor: TaskSelector; position: "before" | "after" | "child" }

export type MoveTaskInput = MutationFile & {
  selector: TaskSelector
  destination: TaskDestination
}

/**
 * Move a task by status metadata or by relocating its complete Markdown block,
 * sub-tasks included. Moves that would make a third level are refused.
 */
export async function moveTask(input: MoveTaskInput): Promise<{
  task: ScienceTask
  revision: string
}> {
  const { document, task, path } = await loadMutationTarget(input)
  if (input.destination.mode === "status") {
    const rendered = renderUpdatedTask(
      task,
      mergeFields(task, { status: input.destination.status }),
      document.newline,
    )
    const next = replaceRange(document.content, task.source.start, task.source.end, rendered.block)
    await atomicWrite(path, next, input.expectedRevision)
    return readBackTask(next, input.project, input.relPath, rendered.id)
  }

  const target =
    input.destination.mode === "heading"
      ? headingTarget(document, input.destination.headingKey)
      : placeTarget(document, task, input.destination)
  const status = input.destination.mode === "heading" ? input.destination.status : undefined
  const rendered = renderUpdatedTask(
    task,
    mergeFields(task, status ? { status } : {}),
    document.newline,
  )
  const subtree = rendered.block + document.content.slice(task.source.end, task.subtreeEnd)
  const moved = reindentBlock(subtree, task.indent, target.indent)
  const without = replaceRange(document.content, task.source.start, task.subtreeEnd, "")
  const insertion =
    target.offset > task.source.start
      ? target.offset - (task.subtreeEnd - task.source.start)
      : target.offset
  const next = insertBlock(without, insertion, moved, document.newline)
  await atomicWrite(path, next, input.expectedRevision)
  return readBackTask(next, input.project, input.relPath, rendered.id)
}

/** A moved task goes to `offset` in the original content, with `indent` before its checkbox. */
interface MoveTarget {
  offset: number
  indent: string
}

/** The end of a heading's own tasks, as a top-level task. */
function headingTarget(document: ParsedTaskDocument, headingKey: string): MoveTarget {
  const heading = document.headings.find((candidate) => candidate.key === headingKey)
  if (!heading) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Target heading no longer exists" })
  }
  return { offset: heading.directContentEnd, indent: "" }
}

const TWO_LEVELS = "Tasks have two levels (task and sub-task):"

/** Next to, or under, another task; refuses moves that would make a third level. */
function placeTarget(
  document: ParsedTaskDocument,
  task: ParsedTask,
  destination: Extract<TaskDestination, { mode: "place" }>,
): MoveTarget {
  const anchor = selectTask(document, destination.anchor)
  if (!anchor) throw new TRPCError({ code: "NOT_FOUND", message: "Target task no longer exists" })
  if (anchor.key === task.key || anchor.parentKey === task.key) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "A task can't be moved onto itself or its own sub-tasks",
    })
  }
  const hasSubTasks = document.tasks.some((candidate) => candidate.parentKey === task.key)
  const becomesSubTask = destination.position === "child" || anchor.parentKey !== null
  if (becomesSubTask && hasSubTasks) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `${TWO_LEVELS} "${task.title}" has sub-tasks, so it can't become a sub-task.`,
    })
  }
  if (destination.position === "child") {
    if (anchor.parentKey !== null) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `${TWO_LEVELS} "${anchor.title}" is a sub-task and can't have sub-tasks.`,
      })
    }
    const firstSubTask = document.tasks.find((candidate) => candidate.parentKey === anchor.key)
    const indent =
      firstSubTask?.indent ??
      anchor.indent + " ".repeat(anchor.marker.length + anchor.spacing.length)
    return { offset: anchor.subtreeEnd, indent }
  }
  return {
    offset: destination.position === "before" ? anchor.source.start : anchor.subtreeEnd,
    indent: anchor.indent,
  }
}

function resolveInsertion(document: ParsedTaskDocument, headingKey?: string): number {
  if (!headingKey) return document.content.length
  const heading = document.headings.find((candidate) => candidate.key === headingKey)
  if (!heading) throw new TRPCError({ code: "NOT_FOUND", message: "Target heading not found" })
  return heading.directContentEnd
}

function insertBlock(
  content: string,
  offset: number,
  block: string,
  newline: "\n" | "\r\n",
): string {
  const before = content.slice(0, offset)
  const after = content.slice(offset)
  const prefix =
    before.length > 0 && !before.endsWith("\n") && !before.endsWith("\r") ? newline : ""
  const suffix = after.length > 0 && !block.endsWith("\n") && !block.endsWith("\r") ? newline : ""
  return before + prefix + block + suffix + after
}

function mergeFields(task: ParsedTask, patch: Partial<TaskFields>): TaskFields {
  return {
    title: patch.title ?? task.title,
    details: patch.details ?? task.details,
    status: patch.status ?? task.status,
    priority: patch.priority === undefined ? task.priority : patch.priority,
    labels: patch.labels ?? task.labels,
    owner: patch.owner === undefined ? task.owner : patch.owner,
    rq: patch.rq === undefined ? task.rq : patch.rq,
    review: patch.review === undefined ? task.review : patch.review,
    blocks: patch.blocks ?? task.blocks,
    blockedBy: patch.blockedBy ?? task.blockedBy,
    related: patch.related ?? task.related,
    resourceTags: patch.resourceTags ?? task.resourceTags,
    issue: patch.issue === undefined ? task.issue : patch.issue,
  }
}

async function loadMutationTarget(input: MutationFile & { selector: TaskSelector }): Promise<{
  document: ParsedTaskDocument
  task: ParsedTask
  path: string
}> {
  await validateTaskRelPath(input.project, input.relPath)
  const path = join(input.project.repoPath, input.relPath)
  const content = await readRequiredFile(path)
  const revision = taskRevision(content)
  assertRevision(revision, input.expectedRevision)
  const document = parseTaskDocument(content, input.project, input.relPath)
  if ("id" in input.selector) {
    const selectedId = input.selector.id
    const matches = document.tasks.filter((task) => task.id === selectedId)
    if (matches.length > 1) {
      throw new TRPCError({
        code: "CONFLICT",
        message: `Task id ${selectedId} is duplicated in ${input.relPath}`,
      })
    }
  }
  const task = selectTask(document, input.selector)
  if (!task) throw new TRPCError({ code: "NOT_FOUND", message: "Task no longer exists" })
  return { document, task, path }
}

async function readBackTask(
  content: string,
  project: Project,
  relPath: string,
  id: string,
): Promise<{ task: ScienceTask; revision: string }> {
  const parsed = parseTaskDocument(content, project, relPath)
  const matches = parsed.tasks.filter((task) => task.id === id)
  if (matches.length !== 1) throw new Error("Updated task could not be read back uniquely")
  const task = matches[0]
  if (!task) throw new Error("Updated task is missing")
  return { task: toPublicTask(task), revision: parsed.revision }
}

function toPublicTask(task: ParsedTask): ScienceTask {
  return {
    key: task.key,
    id: task.id,
    projectId: task.projectId,
    projectName: task.projectName,
    relPath: task.relPath,
    revision: task.revision,
    title: task.title,
    details: task.details,
    status: task.status,
    priority: task.priority,
    labels: task.labels,
    owner: task.owner,
    rq: task.rq,
    review: task.review,
    blocks: task.blocks,
    blockedBy: task.blockedBy,
    related: task.related,
    issue: task.issue,
    resources: task.resources,
    heading: task.heading,
    boardHeadingKey: task.boardHeadingKey,
    parentKey: task.parentKey,
    source: task.source,
  }
}

async function validateTaskRelPath(project: Project, relPath: string): Promise<void> {
  if (project.taskRelPath && project.taskRelPath !== relPath) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This is not the project's selected task source",
    })
  }
  if (!project.taskRelPath) {
    if (basename(relPath) !== relPath || !TODO_MARKDOWN_NAME.test(relPath)) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Select this Markdown file as the project's task source first",
      })
    }
    return
  }
  const root = await realpath(project.repoPath)
  const path = resolve(root, relPath)
  const lexical = relative(root, path)
  if (
    isAbsolute(relPath) ||
    lexical === "" ||
    lexical === ".." ||
    lexical.startsWith(`..${sep}`) ||
    isAbsolute(lexical)
  ) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Task file is outside this project" })
  }
  const target = await realpath(path)
  if (isCanonicalTaskFile(relPath) && path !== target) return checkLinkedTaskFile(target)
  const realRelative = relative(root, target)
  if (
    realRelative === "" ||
    realRelative === ".." ||
    realRelative.startsWith(`..${sep}`) ||
    isAbsolute(realRelative)
  ) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Task file is outside this project" })
  }
}

function assertRevision(actual: string | null, expected: string | null): void {
  if (actual !== expected) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "TODO Markdown changed since it was loaded",
      cause: { expectedRevision: expected, actualRevision: actual },
    })
  }
}

async function readOptionalFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8")
  } catch (error) {
    if (isNotFound(error)) return null
    throw error
  }
}

async function readRequiredFile(path: string): Promise<string> {
  const content = await readOptionalFile(path)
  if (content === null) throw new TRPCError({ code: "NOT_FOUND", message: "TODO file not found" })
  return content
}

function replaceRange(content: string, start: number, end: number, replacement: string): string {
  return content.slice(0, start) + replacement + content.slice(end)
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  )
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Replace a source atomically so interruption cannot leave a partial Markdown file. */
type BeforeAtomicRevisionCheck = (path: string) => Promise<void>
let beforeAtomicRevisionCheck: BeforeAtomicRevisionCheck | null = null
const taskWrites = new Map<string, Promise<void>>()

/** Test-only seam for an out-of-band edit before the final revision check. */
export function setBeforeTaskRevisionCheckForTest(hook: BeforeAtomicRevisionCheck | null): void {
  beforeAtomicRevisionCheck = hook
}

async function atomicWrite(
  path: string,
  content: string,
  expectedRevision: string | null,
): Promise<void> {
  const canonical = await canonicalTaskPath(path)
  const previous = taskWrites.get(canonical) ?? Promise.resolve()
  const pending = previous.then(() => replaceTaskFile(canonical, content, expectedRevision))
  const settled = pending.then(
    () => {},
    () => {},
  )
  taskWrites.set(canonical, settled)
  try {
    await pending
  } finally {
    if (taskWrites.get(canonical) === settled) taskWrites.delete(canonical)
  }
  const revision = taskRevision(content)
  for (const listener of taskWriteListeners) listener(path, revision)
}

/** Told the full path and new revision of each task file PI Lab has written. */
export type TaskWriteListener = (path: string, revision: string) => void
const taskWriteListeners = new Set<TaskWriteListener>()

/** Call `listener` after each write of a task file; returns the function that stops it. */
export function onTaskFileWritten(listener: TaskWriteListener): () => void {
  taskWriteListeners.add(listener)
  return () => {
    taskWriteListeners.delete(listener)
  }
}

/** Resolve aliases to one write queue, including files that have not been created yet. */
async function canonicalTaskPath(path: string): Promise<string> {
  return realpath(path).catch(async (error: unknown) => {
    if (!isNotFound(error)) throw error
    return join(await realpath(dirname(path)), basename(path))
  })
}

async function replaceTaskFile(
  path: string,
  content: string,
  expectedRevision: string | null,
): Promise<void> {
  const temporaryPath = `${path}.pi-lab-${randomUUID()}.tmp`
  await writeFile(temporaryPath, content, "utf8")
  try {
    if (beforeAtomicRevisionCheck) await beforeAtomicRevisionCheck(path)
    const current = await readOptionalFile(path)
    assertRevision(current === null ? null : taskRevision(current), expectedRevision)
    await rename(temporaryPath, path)
  } catch (error) {
    await removeTemporary(temporaryPath)
    throw error
  }
  await removeTemporary(temporaryPath)
}

async function removeTemporary(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (error) {
    if (!isNotFound(error)) throw error
  }
}
