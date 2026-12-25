import { asksUser } from "./asksUser"
import type { ScreenClassification } from "./types"

// biome-ignore lint/suspicious/noControlCharactersInRegex: rendered-screen input can still contain ANSI ESC/BEL sequences.
const ANSI_ESCAPE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\))/g

const PERMISSION_PATTERNS = [
  /\bimplement this plan\?/i,
  /\bready to code\?/i,
  /\bwould you like to\s+proceed\?/i,
  /\b(?:allow|approve|permission|permissions)\b.{0,100}\?/i,
  /\bdo you want to (?:proceed|continue|allow|approve)\b/i,
  /\bwould you like to (?:run|execute|apply|proceed|continue)\b/i,
  /\b(?:yes,\s*)?(?:allow|proceed)\b.{0,80}\b(?:no|deny|reject)\b/i,
  /\b(?:run|execute|apply|make)\b.{0,100}\b(?:requires|need(?:s)?)\b.{0,40}\bpermission\b/i,
]

const QUESTION_PATTERNS = [
  /\b(?:answer|question|clarif(?:y|ication)|choose|select)\b.{0,100}\?/i,
  /\bhow (?:should|would|do|can)\b.{0,120}\?/i,
  /\bwhat (?:should|would|do|is|are|can)\b.{0,120}\?/i,
  /\bwhich\b.{0,120}\?/i,
  /\b(?:yes|no)\s*(?:\/|\bor\b)\s*(?:yes|no)\b/i,
  // Claude Code's multiple-choice menu footer, whatever the question's wording.
  /\bEnter to select\b.{0,40}\bto navigate\b/i,
]

const FATAL_PATTERNS = [
  /\bfatal(?:\s+error)?\s*:/i,
  /\bpanic(?:ked)?\s*(?:at|:)/i,
  /\buncaught (?:exception|error)\b/i,
  /\bprocess (?:terminated|exited) unexpectedly\b/i,
  /\bfailed to (?:start|launch|initialize)\b/i,
]

const NORMAL_PROMPT_PATTERNS = [
  /^\s*❯\s*(?:(?:ask|describe|enter|implement|message|try|type|write)\b.*)?$/i,
  /^\s*›\s*(?:(?:ask|describe|enter|implement|message|try|type|write)\b.*)?$/i,
  /^\s*>\s*$/,
  /^\s*(?:claude|codex)\s*>\s*$/i,
]

const TRANSIENT_ONLY_PATTERNS = [
  /^(?:\s|[─━═│┃┄┅┈┉⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏])+$/,
  /^(?:thinking|working|loading|esc to interrupt|ctrl-c to cancel)[.….\s]*$/i,
]

function normalizeRenderedScreen(screen: string): string {
  return screen
    .replace(ANSI_ESCAPE, "")
    .replaceAll("\r", "")
    .split("\n")
    .map((line) => line.replace(/\s+$/u, ""))
    .join("\n")
    .trim()
}

/**
 * Claude Code blinks this glyph before a pending tool call (about every 0.6 s,
 * also under a permission prompt). Left in, the blink changes the fingerprint
 * faster than a waiting screen can be confirmed.
 */
const BLINKING_MARKER = /⏺/g

function fingerprint(screen: string): string {
  return normalizeRenderedScreen(screen).replace(BLINKING_MARKER, " ").replace(/\s+/g, " ")
}

function matchesAny(screen: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(screen))
}

/** A full-width line of Claude Code's input box border. */
const BOX_RULE = /^\s*─{20,}\s*$/
/** The top border can carry the session title: `──── title ─`. */
const TITLED_BOX_RULE = /^\s*─{4,} \S.* ─+\s*$/

/**
 * Claude Code's input box near the bottom of the screen: a `❯` line between
 * two border lines. Any text in it (a suggestion for the next message, which
 * the rendered text does not mark as dim, or a draft) is still the input
 * prompt. A multiple-choice question's `❯ 1.` line has no border on both sides.
 */
function hasClaudeInputBox(lines: readonly string[]): boolean {
  return lines.some(
    (line, index) =>
      /^\s*❯/.test(line) &&
      (BOX_RULE.test(lines[index - 1] ?? "") || TITLED_BOX_RULE.test(lines[index - 1] ?? "")) &&
      BOX_RULE.test(lines[index + 1] ?? ""),
  )
}

function hasCurrentNormalPrompt(screen: string): boolean {
  const lines = screen
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
  return (
    lines.slice(-4).some((line) => matchesAny(line, NORMAL_PROMPT_PATTERNS)) ||
    hasClaudeInputBox(lines.slice(-10))
  )
}

/**
 * The screen down to Claude Code's input box (its bottom rule), without the
 * status lines under it: a status line that updates (usage, time, a custom
 * status command) must not keep an idle prompt from being confirmed.
 */
function aboveStatusLines(screen: string): string {
  const lines = screen.split("\n")
  for (let index = lines.length - 1; index >= 1; index -= 1) {
    if (BOX_RULE.test(lines[index] ?? "") && /^\s*❯/.test(lines[index - 1] ?? "") && index >= 2) {
      return lines.slice(0, index + 1).join("\n")
    }
  }
  return screen
}

/** Ignore the input draft, suggestions, earlier exchanges and the status below the prompt. */
function latestReplyAsksQuestion(screen: string): boolean {
  const lines = screen.split("\n")
  const prompt = lines.findLastIndex((line) => /^\s*[❯›>]/.test(line))
  if (prompt < 1) return false
  const history = lines
    .slice(0, prompt)
    .filter((line) => line.trim() && !BOX_RULE.test(line) && !TITLED_BOX_RULE.test(line))
  const start = history.findLastIndex((line) => /^\s*(?:[❯›●⏺•]|>(?!.*NEED FROM YOU))/.test(line))
  if (start < 0 || !/^\s*[●⏺•]/.test(history[start] ?? "")) return false
  return asksUser(
    history
      .slice(start)
      .join("\n")
      .split(/\n\s*✻/u)[0] ?? "",
  )
}

/**
 * Classify a fully rendered terminal screen, not raw PTY chunks. The patterns
 * deliberately favor false negatives over false positives: unknown UI chrome
 * remains unknown and cannot independently trigger the idle fallback.
 */
export function classifyRenderedAgentScreen(screen: string): ScreenClassification {
  const rendered = normalizeRenderedScreen(screen)
  const screenFingerprint = fingerprint(rendered)

  const fatalPattern = FATAL_PATTERNS.find((pattern) => pattern.test(rendered))
  if (fatalPattern) {
    const line = rendered
      .split("\n")
      .find((candidate) => fatalPattern.test(candidate))
      ?.trim()
    return {
      kind: "fatal",
      fingerprint: screenFingerprint,
      message: line || "Agent terminated with a fatal error",
    }
  }

  if (hasCurrentNormalPrompt(rendered)) {
    return {
      kind: "normal-prompt",
      fingerprint: fingerprint(aboveStatusLines(rendered)),
      ...(latestReplyAsksQuestion(rendered) ? { asksQuestion: true as const } : {}),
    }
  }

  if (matchesAny(rendered, PERMISSION_PATTERNS)) {
    return { kind: "permission", fingerprint: screenFingerprint }
  }

  if (matchesAny(rendered, QUESTION_PATTERNS)) {
    return { kind: "question", fingerprint: screenFingerprint }
  }

  if (rendered.length > 0 && !TRANSIENT_ONLY_PATTERNS.some((pattern) => pattern.test(rendered))) {
    return { kind: "agent-output", fingerprint: screenFingerprint }
  }

  return { kind: "unknown", fingerprint: screenFingerprint }
}
