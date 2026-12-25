import { createHash, randomUUID } from "node:crypto"
import type { ScienceTask, TaskHeading, TaskResource, TaskSelector, TaskStatus } from "./model"

const RECOGNIZED_TAG =
  /(?:^|[ \t])#(id|status|priority|label|owner|rq|review|blocks|blocked-by|related|issue)\/([^\s#]+)/gi
/** `#resource/<url-or-path>`: the value runs to the next space, so a URL may hold `#`. */
const RESOURCE_TAG = /(?:^|[ \t])#resource\/(\S+)/gi
/** The line that starts a task's "Resources:" list (also in bold). */
const RESOURCES_LINE = /^(?:\*\*|__)?Resources(?:\*\*|__)?:(?:\*\*|__)?[ \t]*$/i
const LIST_ITEM = /^[ \t]{0,3}[-*+][ \t]+(.+)$/
const LINK_ITEM = /^(!?)\[((?:\\.|[^\]\\])*)\]\((<[^>]*>|[^)\s]*)(?:[ \t]+"[^"]*")?\)[ \t]*$/
const VALID_STATUS = new Set<TaskStatus>(["backlog", "planned", "wip", "review", "done"])

interface SourceLine {
  start: number
  contentEnd: number
  end: number
  number: number
  heading?: boolean
  text: string
  eol: string
}

interface HeadingRecord extends TaskHeading {
  start: number
  depth: number
  sectionEnd: number
  /** Start of the next heading at any depth, or EOF. */
  directContentEnd: number
}

/** Parser-only fields used to perform precise source edits. */
export interface ParsedTask extends ScienceTask {
  block: string
  /** End of the task with its sub-tasks and any deeper indented lines (UTF-16 offset). */
  subtreeEnd: number
  firstLineEnd: number
  checkbox: " " | "x" | "X" | "~" | null
  indent: string
  marker: string
  spacing: string
  eol: string
  /** Targets of the task's `#resource/` tags (its resources come from these and its details). */
  resourceTags: string[]
  metadata: {
    id: string | null
    status: TaskStatus | null
    priority: string | null
    labels: string[]
    owner: string | null
    rq: string | null
    review: string | null
    blocks: string[]
    blockedBy: string[]
    related: string[]
    /** Targets of the `#resource/` tags. */
    resourceTags: string[]
    /** Number of the linked GitHub issue (`#issue/<number>`). */
    issue: number | null
  }
}

export interface ParsedTaskDocument {
  content: string
  revision: string
  newline: "\n" | "\r\n"
  headings: HeadingRecord[]
  boardHeadings: TaskHeading[]
  tasks: ParsedTask[]
}

/** A strong content revision used for optimistic writes. */
export function taskRevision(content: string): string {
  return `sha256:${createHash("sha256").update(content, "utf8").digest("hex")}`
}

/** Parse checkboxes and plain dash tasks without imposing a machine-owned Markdown format. */
export function parseTaskDocument(
  content: string,
  project: { id: string; name: string },
  relPath: string,
): ParsedTaskDocument {
  const lines = splitLines(content)
  const headings = parseHeadings(lines, content.length)
  const selectedBoardHeadings = selectBoardHeadings(headings)
  const starts: Array<{
    lineIndex: number
    match: RegExpMatchArray
    heading: HeadingRecord | null
    /** Index in `starts` of the parent task, or null for a top-level task. */
    parentIndex: number | null
  }> = []
  // Open tasks that later, more indented lines belong to: a task, then maybe a sub-task.
  const taskStack: Array<{ indent: number; startIndex: number }> = []
  const headingStack: HeadingRecord[] = []
  let fenced = false
  let fenceMarker = ""
  let headingIndex = 0

  for (const [lineIndex, line] of lines.entries()) {
    if (line.text.trim() !== "") {
      const width = visualIndent(line.text.match(/^[ \t]*/)?.[0] ?? "")
      while ((taskStack.at(-1)?.indent ?? -1) >= width) taskStack.pop()
    }
    const fence = line.text.match(/^ {0,3}(`{3,}|~{3,})/)
    if (fence) {
      const marker = capture(fence, 1).charAt(0)
      if (!fenced) {
        fenced = true
        fenceMarker = marker
      } else if (marker === fenceMarker) {
        fenced = false
        fenceMarker = ""
      }
      continue
    }
    if (fenced) continue

    while (true) {
      const heading = headings[headingIndex]
      if (!heading || heading.start !== line.start) break
      headingStack.splice(heading.depth - 1)
      headingStack[heading.depth - 1] = heading
      headingIndex += 1
    }

    // A nested dash is detail (including resource lists) unless a task id
    // identifies it as a sub-task, as when dragging a plain task under another.
    if (taskStack.length >= 2) continue
    const match = line.text.match(/^([ \t]*)([-+*]|\d+[.)])([ \t]+)(?:\[([ xX~])\]([ \t]*))?(.*)$/)
    if (!match) continue
    if (!match[4]) {
      if (match[2] !== "-" || !match[6]?.trim() || /^\s*(?:-\s*){3,}$/.test(line.text)) continue
      if (taskStack.length > 0) {
        if (!parseMetadata(match[6]).id) continue
      } else if (visualIndent(capture(match, 1)) >= 4) continue
    }
    const heading = [...headingStack].reverse().find(Boolean) ?? null
    starts.push({ lineIndex, match, heading, parentIndex: taskStack.at(-1)?.startIndex ?? null })
    taskStack.push({ indent: visualIndent(capture(match, 1)), startIndex: starts.length - 1 })
  }

  const revision = taskRevision(content)
  const tasks = starts.map((start, index) => {
    const line = lines[start.lineIndex]
    if (!line) throw new Error("Task source line is missing")
    const nextTaskLineIndex = starts[index + 1]?.lineIndex ?? lines.length
    const indentWidth = visualIndent(capture(start.match, 1))
    const endLineIndex = blockEndLineIndex(lines, start.lineIndex, nextTaskLineIndex, indentWidth)
    const endLine = lines[endLineIndex]
    if (!endLine) throw new Error("Task block end line is missing")
    const blockEnd = endLine.end
    const subtreeEndLine =
      lines[blockEndLineIndex(lines, start.lineIndex, lines.length, indentWidth)]
    if (!subtreeEndLine) throw new Error("Task subtree end line is missing")
    const rawTail = capture(start.match, 6)
    const parsedMetadata = parseMetadata(rawTail)
    const title = removeRecognizedTags(rawTail).trim()
    const checkbox = (start.match[4] ?? null) as ParsedTask["checkbox"]
    const status = parsedMetadata.status ?? statusFromCheckbox(checkbox)
    const id = parsedMetadata.id
    const sourceStart = line.start
    const key = id
      ? `${project.id}:${relPath}:id:${id}`
      : `${project.id}:${relPath}:source:${sourceStart}`
    const detailLines = lines.slice(start.lineIndex + 1, endLineIndex + 1)
    const details = extractDetails(detailLines, indentWidth)

    return {
      key,
      id,
      projectId: project.id,
      projectName: project.name,
      relPath,
      revision,
      title,
      details,
      status,
      priority: parsedMetadata.priority,
      labels: parsedMetadata.labels,
      owner: parsedMetadata.owner,
      rq: parsedMetadata.rq,
      review: parsedMetadata.review,
      blocks: parsedMetadata.blocks,
      blockedBy: parsedMetadata.blockedBy,
      related: parsedMetadata.related,
      issue: parsedMetadata.issue,
      resources: [
        ...parsedMetadata.resourceTags.map(
          (target): TaskResource => ({ target, label: target, style: "tag" }),
        ),
        ...listResources(details),
      ],
      heading: start.heading
        ? { key: start.heading.key, label: start.heading.label, path: start.heading.path }
        : null,
      boardHeadingKey:
        selectedBoardHeadings.find(
          (heading) => sourceStart > heading.start && sourceStart < heading.sectionEnd,
        )?.key ?? null,
      parentKey: null as string | null,
      source: { start: sourceStart, end: blockEnd, line: line.number },
      block: content.slice(sourceStart, blockEnd),
      subtreeEnd: subtreeEndLine.end,
      firstLineEnd: line.end,
      checkbox,
      indent: capture(start.match, 1),
      marker: capture(start.match, 2),
      spacing: capture(start.match, 3),
      eol: line.eol,
      resourceTags: parsedMetadata.resourceTags,
      metadata: parsedMetadata,
    }
  })
  const idCounts = new Map<string, number>()
  for (const task of tasks) {
    if (task.id) idCounts.set(task.id, (idCounts.get(task.id) ?? 0) + 1)
  }
  for (const task of tasks) {
    if (task.id && (idCounts.get(task.id) ?? 0) > 1) {
      task.key = `${task.key}:source:${task.source.start}`
    }
  }
  for (const [index, start] of starts.entries()) {
    const task = tasks[index]
    const parent = start.parentIndex === null ? null : tasks[start.parentIndex]
    if (task && parent) task.parentKey = parent.key
  }

  return {
    content,
    revision,
    newline: content.includes("\r\n") ? "\r\n" : "\n",
    headings,
    boardHeadings: selectedBoardHeadings.map(toPublicHeading),
    tasks,
  }
}

/** Resolve a selector against one immutable document revision. */
export function selectTask(
  document: ParsedTaskDocument,
  selector: TaskSelector,
): ParsedTask | null {
  if ("id" in selector) {
    const matches = document.tasks.filter((task) => task.id === selector.id)
    return matches.length === 1 ? (matches.at(0) ?? null) : null
  }
  if ("key" in selector) {
    const matches = document.tasks.filter((task) => task.key === selector.key)
    return matches.length === 1 ? (matches.at(0) ?? null) : null
  }
  return document.tasks.find((task) => task.source.start === selector.sourceStart) ?? null
}

/** Return whether an id is duplicated and therefore unsafe as a mutation selector. */
export function hasDuplicateTaskId(document: ParsedTaskDocument, id: string): boolean {
  return document.tasks.filter((task) => task.id === id).length > 1
}

export interface TaskFields {
  title: string
  details: string
  status: TaskStatus
  priority: string | null
  labels: string[]
  owner: string | null
  rq: string | null
  review: string | null
  blocks: string[]
  blockedBy: string[]
  related: string[]
  /** Targets written as `#resource/` tags (resources in a "Resources:" list are in `details`). */
  resourceTags: string[]
  /** Number of the linked GitHub issue (`#issue/<number>`), or null. */
  issue: number | null
}

/**
 * Rewrite only one task block. Existing list indentation/marker and source EOL
 * are retained; an id is assigned on the first non-delete mutation.
 */
export function renderUpdatedTask(
  task: ParsedTask,
  fields: TaskFields,
  newline: "\n" | "\r\n",
): { block: string; id: string } {
  const id = task.id ?? shortTaskId()
  const checkbox = task.checkbox === null ? "" : `[${checkboxForStatus(fields.status)}] `
  const firstLineEol = task.eol || (fields.details ? newline : "")
  const firstLine = `${task.indent}${task.marker}${task.spacing}${checkbox}${renderTail(fields, id)}${firstLineEol}`
  // Reuse untouched details verbatim, including tabs, blank lines and mixed EOLs.
  const details =
    fields.details === task.details
      ? task.block.slice(task.firstLineEnd - task.source.start)
      : renderDetails(fields.details, task.indent, newline, task.block.endsWith("\n"))
  return { block: firstLine + details, id }
}

/** Render a newly created top-level Markdown task. */
export function renderNewTask(
  fields: TaskFields,
  newline: "\n" | "\r\n",
): { block: string; id: string } {
  const id = shortTaskId()
  const firstLine = `- [${checkboxForStatus(fields.status)}] ${renderTail(fields, id)}${newline}`
  return { block: firstLine + renderDetails(fields.details, "", newline, true), id }
}

function renderTail(fields: TaskFields, id: string): string {
  const tags = [`#id/${id}`, `#status/${fields.status}`]
  if (fields.priority) tags.push(`#priority/${fields.priority}`)
  for (const label of fields.labels) tags.push(`#label/${label}`)
  if (fields.owner) tags.push(`#owner/${fields.owner}`)
  if (fields.rq) tags.push(`#rq/${fields.rq}`)
  if (fields.review) tags.push(`#review/${fields.review}`)
  for (const id of fields.blocks) tags.push(`#blocks/${id}`)
  for (const id of fields.blockedBy) tags.push(`#blocked-by/${id}`)
  for (const id of fields.related) tags.push(`#related/${id}`)
  if (fields.issue !== null) tags.push(`#issue/${fields.issue}`)
  for (const target of fields.resourceTags) {
    tags.push(`#resource/${target.replaceAll(" ", "%20")}`)
  }
  return `${fields.title.trim()} ${tags.join(" ")}`.trim()
}

function renderDetails(
  details: string,
  indent: string,
  newline: "\n" | "\r\n",
  terminate: boolean,
): string {
  if (!details) return ""
  const normalized = details.replaceAll("\r\n", "\n").replace(/\n$/, "")
  const rendered = normalized
    .split("\n")
    .map((line) => `${indent}  ${line}`)
    .join(newline)
  return rendered + (terminate ? newline : "")
}

/**
 * Last line index of the indented block that starts at `startIndex`: following
 * lines up to `limit` that are blank or indented deeper than `indentWidth`,
 * stopping at a heading, without trailing blank lines.
 */
function blockEndLineIndex(
  lines: SourceLine[],
  startIndex: number,
  limit: number,
  indentWidth: number,
): number {
  let endLineIndex = startIndex
  for (let i = startIndex + 1; i < limit; i += 1) {
    const candidate = lines[i]
    if (!candidate) break
    if (candidate.heading) break
    if (candidate.text.trim() === "") {
      endLineIndex = i
      continue
    }
    const candidateIndent = visualIndent(candidate.text.match(/^[ \t]*/)?.[0] ?? "")
    if (candidateIndent <= indentWidth) break
    endLineIndex = i
  }
  while (endLineIndex > startIndex && lines[endLineIndex]?.text.trim() === "") {
    endLineIndex -= 1
  }
  return endLineIndex
}

/**
 * Move a block to another list depth: each non-blank line loses `fromIndent`
 * (the visual width of the block's first line indent) and gains `toIndent`.
 */
export function reindentBlock(block: string, fromIndent: string, toIndent: string): string {
  const width = visualIndent(fromIndent)
  return splitLines(block)
    .map((line) =>
      line.text.trim() === ""
        ? line.text + line.eol
        : toIndent + removeVisualIndent(line.text, width) + line.eol,
    )
    .join("")
}

function parseMetadata(tail: string): ParsedTask["metadata"] {
  let id: string | null = null
  let status: TaskStatus | null = null
  let priority: string | null = null
  const labels: string[] = []
  let owner: string | null = null
  let rq: string | null = null
  let review: string | null = null
  const blocks: string[] = []
  const blockedBy: string[] = []
  const related: string[] = []
  const resourceTags: string[] = []
  let issue: number | null = null

  for (const match of tail.matchAll(RESOURCE_TAG)) {
    const value = capture(match, 1)
    // A path can't hold a space in a tag, so it is written as %20.
    resourceTags.push(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : value.replaceAll("%20", " "))
  }
  for (const match of withoutResourceTags(tail).matchAll(RECOGNIZED_TAG)) {
    const kind = capture(match, 1).toLowerCase()
    const value = capture(match, 2)
    if (kind === "id" && id === null) id = value
    else if (kind === "status" && VALID_STATUS.has(value.toLowerCase() as TaskStatus)) {
      status = value.toLowerCase() as TaskStatus
    } else if (kind === "priority" && priority === null) priority = value
    else if (kind === "label") labels.push(value)
    else if (kind === "owner" && owner === null) owner = value
    else if (kind === "rq" && rq === null) rq = value
    else if (kind === "review" && review === null) review = value
    else if (kind === "blocks") blocks.push(value)
    else if (kind === "blocked-by") blockedBy.push(value)
    else if (kind === "related") related.push(value)
    else if (kind === "issue" && issue === null && /^[1-9]\d*$/.test(value)) issue = Number(value)
  }
  return {
    id,
    status,
    priority,
    labels,
    owner,
    rq,
    review,
    blocks,
    blockedBy,
    related,
    resourceTags,
    issue,
  }
}

function removeRecognizedTags(tail: string): string {
  return withoutResourceTags(tail).replace(RECOGNIZED_TAG, (match) =>
    match.startsWith("#") ? "" : match.charAt(0),
  )
}

function withoutResourceTags(tail: string): string {
  return tail.replace(RESOURCE_TAG, (match) => (match.startsWith("#") ? "" : match.charAt(0)))
}

/**
 * The items of each "Resources:" list in a task's details: a Markdown link or
 * image (its text is the label), or a URL or path written alone. The list ends
 * at the first line that is not a list item.
 */
export function listResources(details: string): TaskResource[] {
  const resources: TaskResource[] = []
  let inList = false
  let started = false
  for (const line of details.split("\n")) {
    if (RESOURCES_LINE.test(line.trim())) {
      inList = true
      started = false
      continue
    }
    if (!inList) continue
    const item = line.match(LIST_ITEM)
    if (!item) {
      // Blank lines may come between "Resources:" and its first item.
      if (line.trim() === "" && !started) continue
      inList = false
      continue
    }
    started = true
    const text = capture(item, 1).trim()
    const link = text.match(LINK_ITEM)
    if (link) {
      const target = capture(link, 3).replace(/^<|>$/g, "")
      const label = capture(link, 2).replace(/\\(.)/g, "$1")
      if (target) resources.push({ target, label: label || target, style: "list" })
      continue
    }
    const target = text.replace(/^`(.*)`$/, "$1").replace(/^<(.*)>$/, "$1")
    resources.push({ target, label: target, style: "list" })
  }
  return resources
}

/**
 * Details with one more item in the task's "Resources:" list: after the last
 * item of the last such list, or in a new list at the end of the details. An
 * image is embedded (`![label](target)`).
 */
export function addListResource(
  details: string,
  resource: { target: string; label: string; embed: boolean },
): string {
  // A destination with a space or a parenthesis (e.g. a DOI) is written as `<target>`.
  const destination = /[\s()]/.test(resource.target) ? `<${resource.target}>` : resource.target
  const label = resource.label.replace(/[\\[\]]/g, "\\$&")
  const item = `- ${resource.embed ? "!" : ""}[${label}](${destination})`
  const lines = details.replace(/\n+$/, "").split("\n")
  const listStart = lines.findLastIndex((line) => RESOURCES_LINE.test(line.trim()))
  if (listStart === -1) {
    return details.trim() ? [...lines, "Resources:", item].join("\n") : `Resources:\n${item}`
  }
  let end = listStart + 1
  while (end < lines.length && (lines[end] ?? "").trim() === "") end += 1
  if (end === lines.length || !LIST_ITEM.test(lines[end] ?? "")) end = listStart + 1
  while (end < lines.length && LIST_ITEM.test(lines[end] ?? "")) end += 1
  lines.splice(end, 0, item)
  return lines.join("\n")
}

function statusFromCheckbox(checkbox: ParsedTask["checkbox"]): TaskStatus {
  if (checkbox === "x" || checkbox === "X") return "done"
  if (checkbox === "~") return "wip"
  return "planned"
}

function checkboxForStatus(status: TaskStatus): string {
  if (status === "done") return "x"
  if (status === "wip" || status === "review") return "~"
  return " "
}

function extractDetails(lines: SourceLine[], parentIndent: number): string {
  return lines
    .map((line) => {
      if (line.text.trim() === "") return ""
      return removeVisualIndent(line.text, parentIndent + 2)
    })
    .join("\n")
}

function removeVisualIndent(value: string, width: number): string {
  let consumed = 0
  let index = 0
  while (index < value.length && consumed < width) {
    if (value[index] === "\t") consumed += 4 - (consumed % 4)
    else if (value[index] === " ") consumed += 1
    else break
    index += 1
  }
  return value.slice(index)
}

function visualIndent(indent: string): number {
  let width = 0
  for (const char of indent) width += char === "\t" ? 4 - (width % 4) : 1
  return width
}

function splitLines(content: string): SourceLine[] {
  const lines: SourceLine[] = []
  const pattern = /([^\r\n]*)(\r\n|\n|\r|$)/g
  let number = 1
  while (true) {
    const match = pattern.exec(content)
    if (match === null) break
    if (match[0] === "" && match.index === content.length) break
    const eol = capture(match, 2)
    const text = capture(match, 1)
    lines.push({
      start: match.index,
      contentEnd: match.index + text.length,
      end: match.index + match[0].length,
      number,
      text,
      eol,
    })
    number += 1
    if (pattern.lastIndex === content.length) break
  }
  return lines
}

function parseHeadings(lines: SourceLine[], contentEnd: number): HeadingRecord[] {
  const headings: HeadingRecord[] = []
  const stack: HeadingRecord[] = []
  let fenced = false
  let fenceMarker = ""

  for (const line of lines) {
    const fence = line.text.match(/^ {0,3}(`{3,}|~{3,})/)
    if (fence) {
      const marker = capture(fence, 1).charAt(0)
      if (!fenced) {
        fenced = true
        fenceMarker = marker
      } else if (marker === fenceMarker) {
        fenced = false
        fenceMarker = ""
      }
      continue
    }
    if (fenced) continue
    const match = line.text.match(/^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/)
    if (!match) continue
    line.heading = true
    const depth = capture(match, 1).length
    const label = capture(match, 2).trim()
    stack.splice(depth - 1)
    const path = stack.filter(Boolean).map((heading) => heading.label)
    path.push(label)
    const heading: HeadingRecord = {
      key: `heading:${line.start}`,
      label,
      path,
      start: line.start,
      depth,
      sectionEnd: contentEnd,
      directContentEnd: contentEnd,
    }
    stack[depth - 1] = heading
    headings.push(heading)
  }

  for (const [i, heading] of headings.entries()) {
    const boundary = headings.slice(i + 1).find((candidate) => candidate.depth <= heading.depth)
    heading.sectionEnd = boundary?.start ?? contentEnd
    heading.directContentEnd = headings[i + 1]?.start ?? contentEnd
  }
  return headings
}

function capture(match: RegExpMatchArray | RegExpExecArray, index: number): string {
  const value = match[index]
  if (value === undefined) throw new Error(`Missing regular-expression capture ${index}`)
  return value
}

function shortTaskId(): string {
  return randomUUID().replaceAll("-", "").slice(0, 12)
}

/**
 * Select one useful document depth for Kanban columns. Repeated depths win by
 * column count; ties prefer the shallower, more human-prominent structure.
 */
function selectBoardHeadings(headings: HeadingRecord[]): HeadingRecord[] {
  if (headings.length === 0) return []
  const counts = new Map<number, number>()
  for (const heading of headings) counts.set(heading.depth, (counts.get(heading.depth) ?? 0) + 1)
  const repeatedDepths = [...counts.entries()].filter(([, count]) => count >= 2)
  const selectedDepth =
    repeatedDepths
      .sort(([depthA, countA], [depthB, countB]) => countB - countA || depthA - depthB)
      .at(0)?.[0] ?? Math.min(...counts.keys())
  return headings.filter((heading) => heading.depth === selectedDepth)
}

function toPublicHeading(heading: HeadingRecord): TaskHeading {
  return { key: heading.key, label: heading.label, path: heading.path }
}
