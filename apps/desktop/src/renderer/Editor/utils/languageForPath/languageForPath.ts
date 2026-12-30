import { cpp } from "@codemirror/lang-cpp"
import { python } from "@codemirror/lang-python"
import { StreamLanguage } from "@codemirror/language"
import { stex } from "@codemirror/legacy-modes/mode/stex"
import { html } from "@codemirror/legacy-modes/mode/xml"
import type { Extension } from "@codemirror/state"

/** LaTeX/BibTeX highlighting, shared by every .tex/.sty/.cls/.bib buffer. */
const latex = StreamLanguage.define(stex)

/** HTML tags and attributes; scripts and styles inside the page stay plain. */
const webPage = StreamLanguage.define(html)

/**
 * Pick a CodeMirror language extension from a file's path. Unsupported
 * extensions return `null`, leaving the buffer as plain text. Kept a pure
 * function (no view, no I/O) so the by-extension mapping is unit-testable in
 * isolation.
 */
export function languageForPath(relPath: string): Extension | null {
  const ext = extensionOf(relPath)
  switch (ext) {
    case "py":
    case "pyi":
    case "pyw":
      return python()
    case "c":
    case "h":
    case "cc":
    case "hh":
    case "cpp":
    case "hpp":
    case "cxx":
    case "hxx":
      return cpp()
    case "tex":
    case "sty":
    case "cls":
    case "bib":
      return latex
    case "html":
    case "htm":
      return webPage
    default:
      return null
  }
}

/** Lower-cased final extension of a path (no dot), or "" when there is none. */
export function extensionOf(relPath: string): string {
  const base = relPath.split("/").pop() ?? relPath
  const dot = base.lastIndexOf(".")
  // A leading dot (dotfile, e.g. `.gitignore`) is not an extension.
  if (dot <= 0) return ""
  return base.slice(dot + 1).toLowerCase()
}
