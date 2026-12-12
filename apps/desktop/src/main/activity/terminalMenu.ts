import { createHash } from "node:crypto"
import type { MenuAction, TerminalMenu } from "../../shared/clientApi"

export type { MenuAction } from "../../shared/clientApi"

/**
 * Reads the menu a Claude Code agent shows at the bottom of its screen
 * (permission prompts, the folder trust prompt, AskUserQuestion questions,
 * multi-select questions, tabbed plan-mode forms and their review step, the
 * plan approval prompt) and maps a choice to the keys Claude Code accepts.
 * Codex selection lists are read too (see {@link parseCodexMenu}).
 * Any screen whose shape is not known exactly gives no menu: a client then
 * shows the plain screen, never buttons that could press the wrong thing.
 *
 * Keys found in real Claude Code 2.1 sessions:
 * - A numbered option is picked by its number key at once (no Enter). In a
 *   multi-select question the number ticks or unticks it, the cursor stays.
 * - In a tabbed form a pick moves on to the next question; the last step
 *   ("Review your answers") is a numbered menu whose "Submit answers" ends it.
 * - A multi-select question is confirmed from its "Submit" row (arrows, then
 *   Enter), which opens the review step.
 * - A free-text option ("Type something.") takes text while the cursor is on
 *   it: in a single choice its number moves the cursor there, then the text
 *   and Enter send it; in a multi-select question the arrows move there and
 *   the typed text ticks it.
 * - The trust prompt has no numbers: arrows, then Enter.
 */

/** A menu read from the screen, with what the key mapping needs. */
export interface ParsedMenu {
  menu: TerminalMenu
  /** Options picked by number keys (false: by arrows and Enter). */
  numbered: boolean
  /** The rows the arrow keys move over, top to bottom: option keys and the multi-select Submit row. */
  rows: Array<string | typeof SUBMIT_ROW>
  /** Index in `rows` of the row the cursor is on. */
  cursorRow: number
  /** The review step of a tabbed form. */
  review: boolean
}

/** The keys for one choice, written one at a time, and whether they end the menu. */
export interface MenuKeys {
  writes: string[]
  finishes: boolean
}

const SUBMIT_ROW = Symbol("submit")
const CURSOR = "❯"
const DOWN = "\u001b[B"
const UP = "\u001b[A"
const ESCAPE = "\u001b"

/** A divider line (box borders and rules Claude Code draws). */
const RULE = /^\s*[─━═╌┄┈▔]{10,}\s*$/
/** A rule with text in it: Claude Code draws the session title in the rule under its menus. */
const TITLED_RULE = /^\s*[─━]{4,} \S.* [─━]+\s*$/
/** Footer of AskUserQuestion questions and plan-mode forms. */
const QUESTION_FOOTER = /^Enter to select · .*to navigate\b/
const FOOTERS = [
  QUESTION_FOOTER,
  // Permission prompts.
  /^Esc to cancel\b/,
  // The folder trust prompt (options without numbers).
  /^Enter to confirm · Esc to cancel$/,
  // The plan approval prompt.
  /^ctrl\+g to edit in nano · /,
]
const PLAN_FOOTER = /^ctrl\+g to edit in nano · /
const TRUST_FOOTER = FOOTERS[2]
const REVIEW_TITLE = "Review your answers"
/** Labels of options that take typed text before any text is typed. */
const FREE_TEXT_LABELS = new Set([
  "Type something.",
  "Type something",
  "Tell Claude what to change",
])
const NUMBERED_OPTION = /^(\s*)(?:❯\s)?\s*(\d+)\.\s(.*)$/
const UNNUMBERED_OPTION = /^(\s*)(?:❯\s)?\s*(\S.*)$/
const TICK_BOX = /^\[( |✔)\] /
const SUBMIT_LINE = /^(?:❯\s+)?Submit$/
const TAB_BAR = /^←\s+(.*?)\s+→$/
const MAX_OPTIONS = 9

interface OptionDraft {
  key: string
  label: string
  detail: string | null
  cursor: boolean
  checked: boolean | null
  freeText: boolean
  /** Column where the label starts; continuation lines start at or after it. */
  labelCol: number
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: these are the characters to remove.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g

function indentOf(line: string): number {
  return line.length - line.trimStart().length
}

/**
 * Columns Claude Code can leave empty at the end of a wrapped option line (its
 * menus sit in boxes with padding; seen in Claude Code 2.1.332).
 */
const WRAP_SLACK = 6

/**
 * True when `next` continues `previous` because its first word did not fit on
 * the line: Claude Code wraps its menus up to {@link WRAP_SLACK} columns
 * before the last.
 */
function wrapped(previous: string, next: string, cols: number): boolean {
  const firstWord = next.trim().split(" ")[0] ?? ""
  return previous.length + 1 + firstWord.length > cols - 1 - WRAP_SLACK
}

/**
 * Join continuation `line` to the text read so far. A line filled to the last
 * column broke inside a word (a long path) only when that word and the next
 * one together do not fit on a line; otherwise the break was at a space.
 */
function joinWrapped(previous: string, line: string, previousLine: string, cols: number): string {
  const rest = line.trim()
  const lastWord = previousLine.trim().split(" ").at(-1) ?? ""
  const firstWord = rest.split(" ")[0] ?? ""
  const brokeInsideWord =
    previousLine.length >= cols - 1 &&
    lastWord.length + firstWord.length > cols - 1 - indentOf(line)
  return brokeInsideWord ? `${previous}${rest}` : `${previous} ${rest}`
}

/** One option line, or null when the line is no option. */
function readOption(line: string, numbered: boolean, index: number): OptionDraft | null {
  const match = (numbered ? NUMBERED_OPTION : UNNUMBERED_OPTION).exec(line)
  if (match === null) return null
  const text = numbered ? (match[3] ?? "") : (match[2] ?? "")
  let labelCol = line.length - text.length
  let label = text
  let checked: boolean | null = null
  const tick = TICK_BOX.exec(text)
  if (tick !== null) {
    checked = tick[1] === "✔"
    label = text.slice(tick[0].length)
    labelCol += tick[0].length
  }
  return {
    key: numbered ? (match[2] ?? "") : String(index + 1),
    label: label.trim(),
    detail: null,
    cursor: line.trimStart().startsWith(CURSOR),
    checked,
    freeText: false,
    labelCol,
  }
}

/** The tabs of a form from its tab bar, without the Submit step; null when an item is unknown. */
function readTabs(bar: string): TerminalMenu["tabs"] {
  const items = bar.split(/\s{2,}/)
  const tabs: NonNullable<TerminalMenu["tabs"]> = []
  for (const item of items) {
    const match = /^([☐☒✔]) (.+)$/.exec(item)
    if (match === null) return null
    if (match[1] === "✔" && match[2] === "Submit") continue
    tabs.push({ label: match[2] ?? "", answered: match[1] === "☒" })
  }
  return tabs
}

/**
 * Join a question's lines: wrapped lines with spaces, answer list lines (●
 * and →) on their own lines, without the quote bar (│) Claude Code draws on
 * the left of some questions.
 */
function joinQuestion(lines: string[]): string {
  return lines
    .map((line) => line.trim().replace(/^│\s*/, ""))
    .reduce((joined, line, index) => {
      if (index === 0) return line
      return /^[●→]/.test(line) ? `${joined}\n${line}` : `${joined} ${line}`
    }, "")
}

/** The nearest of up to three paragraphs above the options that asks something. */
function readQuestion(lines: string[], top: number): string | null {
  let index = top - 1
  for (let paragraph = 0; paragraph < 3; paragraph += 1) {
    while (index >= 0 && (lines[index]?.trim() === "" || RULE.test(lines[index] ?? ""))) {
      if (RULE.test(lines[index] ?? "")) return null
      index -= 1
    }
    const found: string[] = []
    while (index >= 0 && lines[index]?.trim() !== "" && !RULE.test(lines[index] ?? "")) {
      found.unshift(lines[index] ?? "")
      index -= 1
    }
    if (found.length === 0) return null
    if (found.some((line) => line.includes("?"))) return joinQuestion(found)
  }
  return null
}

function menuId(menu: Omit<TerminalMenu, "id">): string {
  const identity = [
    menu.question,
    menu.multiSelect,
    menu.options.map((option) => [option.key, option.freeText ? "" : option.label]),
    menu.tabs?.map((tab) => tab.label) ?? null,
  ]
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 16)
}

/**
 * The menu at the bottom of a rendered screen (`terminal.screenText` text,
 * `cols` wide), or null when there is none or its shape is not known.
 */
export function parseTerminalMenu(text: string, cols: number): ParsedMenu | null {
  return parseClaudeMenu(text, cols) ?? parseCodexMenu(text) ?? parseAgyMenu(text)
}

/** Footer of agy's selection lists (its first-run sign-in menu, agy 1.5.25). */
const AGY_FOOTER = /^↑\/↓ Navigate · enter Select\b/
const AGY_OPTION = /^\s*([❯›>])?\s*(\d+)\.\s+(.*)$/

/**
 * An agy selection list: numbered options with a cursor glyph on the selected
 * one, above the `↑/↓ Navigate · enter Select` footer. The question is the
 * text above the options. Answered with arrows, then Enter.
 */
function parseAgyMenu(text: string): ParsedMenu | null {
  const lines = text.split("\n").map((line) => line.trimEnd())
  let last = lines.length - 1
  while (last >= 0 && lines[last] === "") last -= 1
  if (last < 0 || !AGY_FOOTER.test(lines[last]?.trim() ?? "")) return null
  let end = last - 1
  while (end >= 0 && lines[end] === "") end -= 1
  let top = end
  while (top - 1 >= 0 && AGY_OPTION.test(lines[top - 1] ?? "")) top -= 1
  const options: TerminalMenu["options"] = []
  const rows: ParsedMenu["rows"] = []
  let cursorRow = -1
  for (let index = top; index <= end; index += 1) {
    const match = AGY_OPTION.exec(lines[index] ?? "")
    if (match === null) return null
    if (match[1] !== undefined) cursorRow = rows.length
    const key = match[2] ?? ""
    options.push({
      key,
      label: (match[3] ?? "").trim(),
      detail: null,
      cursor: match[1] !== undefined,
      checked: null,
      freeText: false,
    })
    rows.push(key)
  }
  if (options.length === 0 || options.length > MAX_OPTIONS || cursorRow < 0) return null
  if (options.some((option, index) => option.key !== String(index + 1))) return null
  // The question: the two paragraphs above the options (agy's notice and its prompt).
  const question: string[] = []
  let paragraphs = 0
  let index = top - 1
  while (index >= 0 && paragraphs < 2) {
    while (index >= 0 && (lines[index]?.trim() ?? "") === "") index -= 1
    const paragraph: string[] = []
    while (index >= 0 && (lines[index]?.trim() ?? "") !== "") {
      paragraph.unshift(lines[index]?.trim() ?? "")
      index -= 1
    }
    if (paragraph.length === 0) break
    question.unshift(paragraph.join(" "))
    paragraphs += 1
  }
  const body: Omit<TerminalMenu, "id"> = {
    question: question.length > 0 ? question.join(" ") : null,
    multiSelect: false,
    options,
    tabs: null,
  }
  return { menu: { id: menuId(body), ...body }, numbered: false, rows, cursorRow, review: false }
}

/** Footers of Codex selection lists (approval prompts and the plan prompt). */
const CODEX_FOOTERS = [
  /^Press enter to confirm or esc to (?:cancel|go back)\b/,
  /^enter select · esc back$/,
  // The folder trust prompt.
  /^enter continue · esc back\b/,
]
const CODEX_OPTION = /^(›|\s)\s(\d+)\.\s(.*)$/
/** A shortcut hint Codex shows after a label: `(y)`, `(esc)`. */
const CODEX_SHORTCUT = /\s+\((?:[a-z]|esc)\)$/

/**
 * A Codex selection list at the bottom of the screen (approval prompts,
 * "Implement this plan?"), read from the shape in the Codex TUI's own
 * snapshots: numbered rows with `›` on the selected one, the description in
 * a second column, and a footer line. Codex takes arrows and Enter on these
 * lists, so the menu counts as not `numbered` (the keys are arrows, then Enter).
 */
function parseCodexMenu(text: string): ParsedMenu | null {
  const lines = text.split("\n").map((line) => line.trimEnd())
  let last = lines.length - 1
  while (last >= 0 && lines[last] === "") last -= 1
  if (last < 0) return null
  const footer = lines[last]?.trim() ?? ""
  if (!CODEX_FOOTERS.some((pattern) => pattern.test(footer))) return null
  let end = last - 1
  while (end >= 0 && lines[end] === "") end -= 1
  let top = end
  while (top - 1 >= 0 && (lines[top - 1] ?? "").trim() !== "") top -= 1
  const options: TerminalMenu["options"] = []
  const rows: ParsedMenu["rows"] = []
  let cursorRow = -1
  for (let index = top; index <= end; index += 1) {
    const match = CODEX_OPTION.exec(lines[index] ?? "")
    if (match === null) {
      // A description that wrapped onto the next line.
      if (options.length === 0) return null
      continue
    }
    const [label = "", detail = null] = (match[3] ?? "").split(/\s{2,}/, 2)
    const cursor = match[1] === "›"
    if (cursor) cursorRow = rows.length
    const key = match[2] ?? ""
    options.push({
      key,
      label: label.replace(CODEX_SHORTCUT, "").trim(),
      detail: detail?.trim() || null,
      cursor,
      checked: null,
      freeText: false,
    })
    rows.push(key)
  }
  if (options.length === 0 || options.length > MAX_OPTIONS || cursorRow < 0) return null
  if (options.some((option, index) => option.key !== String(index + 1))) return null
  const body: Omit<TerminalMenu, "id"> = {
    question: readQuestion(lines, top),
    multiSelect: false,
    options,
    tabs: null,
  }
  return { menu: { id: menuId(body), ...body }, numbered: false, rows, cursorRow, review: false }
}

/**
 * True when the lines ending at `last` (no blank line between) are numbered
 * options, one of them with Claude Code's cursor (`❯ 1.`), and `last` is an
 * option or one of its indented lines. A numbered list in a reply has no cursor.
 */
function cursorOptionAtBottom(lines: readonly string[], last: number): boolean {
  const lastLine = lines[last] ?? ""
  if (!NUMBERED_OPTION.test(lastLine) && indentOf(lastLine) < 2) return false
  for (let index = last; index >= 0 && (lines[index] ?? "").trim() !== ""; index -= 1) {
    if (/^\s*❯\s+\d+\.\s/.test(lines[index] ?? "")) return true
  }
  return false
}

function parseClaudeMenu(text: string, ptyCols: number): ParsedMenu | null {
  const lines = text.split("\n").map((line) => line.trimEnd())
  // Claude Code may wrap narrower than the PTY (a screen drawn before a
  // resize): the widest line shows the width it wrapped at.
  const cols = Math.min(ptyCols, Math.max(0, ...lines.map((line) => line.length)) + 1)
  let last = lines.length - 1
  while (last >= 0 && lines[last] === "") last -= 1
  // A rule under the menu, plain or with the session title in it.
  while (last >= 0 && (RULE.test(lines[last] ?? "") || TITLED_RULE.test(lines[last] ?? ""))) {
    last -= 1
    while (last >= 0 && lines[last] === "") last -= 1
  }
  if (last < 0) return null
  // The plan prompt's footer ends with the plan's path, which can wrap onto a second line.
  if (
    !FOOTERS.some((pattern) => pattern.test(lines[last]?.trim() ?? "")) &&
    PLAN_FOOTER.test(lines[last - 1]?.trim() ?? "")
  ) {
    last -= 1
  }
  const footerLine = lines[last]?.trim() ?? ""
  const footer = FOOTERS.find((pattern) => pattern.test(footerLine)) ?? null
  const reviewTitle = lines.findLastIndex((line) => line.trim() === REVIEW_TITLE)
  const review = footer === null && reviewTitle >= 0
  // A menu with no footer (Claude Code's "Exit plan mode?"): numbered options
  // at the very bottom with Claude's cursor on one, under a question.
  const bare = footer === null && !review && cursorOptionAtBottom(lines, last)
  if (footer === null && !review && !bare) return null
  const numbered = footer !== TRUST_FOOTER

  // The option block: the lines above the footer up to a blank line, from
  // its first option line. Numbered options can be followed by indented
  // detail lines, dividers and a Submit row; options without numbers stand
  // alone (the trust prompt).
  let end = footer === null ? last : last - 1
  while (end >= 0 && lines[end] === "") end -= 1
  const inBlock = (line: string): boolean =>
    line !== "" &&
    (numbered
      ? NUMBERED_OPTION.test(line) ||
        RULE.test(line) ||
        SUBMIT_LINE.test(line.trim()) ||
        indentOf(line) >= 2
      : !RULE.test(line))
  let top = end
  while (top - 1 >= 0 && inBlock(lines[top - 1] ?? "")) top -= 1
  while (numbered && top <= end && !NUMBERED_OPTION.test(lines[top] ?? "")) top += 1
  if (top > end) return null

  const options: OptionDraft[] = []
  const rows: ParsedMenu["rows"] = []
  let cursorRow = -1
  let labelOpen = false
  for (let index = top; index <= end; index += 1) {
    const line = lines[index] ?? ""
    const current = options.at(-1)
    const multi = options.some((option) => option.checked !== null)
    // In a question, the option just above a divider or the Submit row takes typed text.
    if (RULE.test(line) || (multi && SUBMIT_LINE.test(line.trim()))) {
      if (current && footer === QUESTION_FOOTER) current.freeText = true
      if (!RULE.test(line)) {
        if (line.trimStart().startsWith(CURSOR)) cursorRow = rows.length
        rows.push(SUBMIT_ROW)
      }
      labelOpen = false
      continue
    }
    const option =
      !numbered || NUMBERED_OPTION.test(line) ? readOption(line, numbered, options.length) : null
    if (option !== null) {
      if (option.cursor) cursorRow = rows.length
      options.push(option)
      rows.push(option.key)
      labelOpen = true
      continue
    }
    if (current === undefined || indentOf(line) < current.labelCol) return null
    const previous = lines[index - 1] ?? ""
    const rest = line.trim()
    if (labelOpen && wrapped(previous, line, cols)) {
      current.label = joinWrapped(current.label, line, previous, cols)
    } else if (current.detail !== null && wrapped(previous, line, cols)) {
      current.detail = joinWrapped(current.detail, line, previous, cols)
    } else {
      current.detail = current.detail === null ? rest : `${current.detail} ${rest}`
      labelOpen = false
    }
  }
  if (options.length === 0 || options.length > MAX_OPTIONS || cursorRow < 0) return null
  if (numbered && options.some((option, index) => option.key !== String(index + 1))) return null
  for (const option of options) {
    if (FREE_TEXT_LABELS.has(option.label)) option.freeText = true
  }

  let tabs: TerminalMenu["tabs"] = null
  for (let index = top - 1; index >= 0; index -= 1) {
    const line = lines[index] ?? ""
    if (RULE.test(line)) break
    const bar = TAB_BAR.exec(line.trim())
    if (bar !== null) {
      tabs = readTabs(bar[1] ?? "")
      if (tabs === null) return null
      break
    }
  }
  if (review && tabs === null) return null

  const question = review
    ? joinQuestion(lines.slice(reviewTitle, top).filter((line) => line.trim() !== ""))
    : readQuestion(lines, top)
  // A list with no footer is a menu only under a question.
  if (bare && question === null) return null
  const body: Omit<TerminalMenu, "id"> = {
    question,
    multiSelect: options.some((option) => option.checked !== null),
    options: options.map(({ labelCol: _labelCol, ...option }) => option),
    tabs,
  }
  return { menu: { id: menuId(body), ...body }, numbered, rows, cursorRow, review }
}

/** Arrow keys from the cursor's row to row `target`. */
function arrowsTo(parsed: ParsedMenu, target: number): string[] {
  const steps = target - parsed.cursorRow
  return Array.from({ length: Math.abs(steps) }, () => (steps > 0 ? DOWN : UP))
}

/**
 * The keys that carry out `action` on `parsed`, or null when the action does
 * not fit the menu (an unknown option, text for an option that takes none,
 * Submit outside a multi-select question).
 */
export function menuKeys(parsed: ParsedMenu, action: MenuAction): MenuKeys | null {
  const { menu } = parsed
  // Escape leaves the menu; what the agent does next (keep planning, deny) is
  // its own, so the session's state is left to its hooks and screen.
  if (action.kind === "cancel") return { writes: [ESCAPE], finishes: false }
  // A single choice ends the menu, except a pick in a form that moves on to its next question.
  const endsMenu = !menu.multiSelect && (menu.tabs === null || parsed.review)
  if (action.kind === "submit") {
    const submit = parsed.rows.indexOf(SUBMIT_ROW)
    if (!menu.multiSelect || submit < 0) return null
    return { writes: [...arrowsTo(parsed, submit), "\r"], finishes: false }
  }
  const option = menu.options.find((candidate) => candidate.key === action.option)
  if (option === undefined) return null
  const row = parsed.rows.indexOf(option.key)
  if (action.kind === "choose") {
    if (option.freeText && !menu.multiSelect) return null
    if (parsed.numbered) return { writes: [option.key], finishes: endsMenu }
    return { writes: [...arrowsTo(parsed, row), "\r"], finishes: endsMenu }
  }
  // New lines become spaces; other control characters (Enter, Esc, Ctrl-C, ...) would press keys.
  const text = action.text
    .replace(/\s*\n\s*/g, " ")
    .replace(CONTROL_CHARACTERS, "")
    .trim()
  if (!option.freeText || text.length === 0 || !parsed.numbered) return null
  if (menu.multiSelect) return { writes: [...arrowsTo(parsed, row), text], finishes: false }
  return { writes: [option.key, text, "\r"], finishes: endsMenu }
}
