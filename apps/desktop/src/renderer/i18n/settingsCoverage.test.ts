import fs from "node:fs"
import path from "node:path"
import ts from "typescript"
import { describe, expect, test } from "vitest"

const LOCALES = ["ar", "es", "ja", "ko", "nb", "zh-CN"] as const
const LOCALE_DIR = path.join(__dirname, "locales")
const SETTINGS_DIR = path.join(__dirname, "../routes/_shell/settings")

/** Components that translate their own title, label, description and placeholder strings. */
const CONTROL_TAGS = new Set([
  "SettingsSection",
  "ToggleField",
  "SelectField",
  "TextField",
  "TextAreaField",
  "FieldLabel",
])
/** Props that carry English copy as a key, on a control component or in an option object. */
const KEY_PROPS = new Set(["title", "label", "description", "placeholder", "hint"])
/** Props that reach the screen untranslated unless wrapped in `t()`. */
const RAW_PROPS = new Set(["aria-label", "title", "placeholder", "alt"])
/** Technical names and file names that stay the same in every language. */
const TECHNICAL = new Set([
  "MB",
  "ty",
  "pyrefly",
  ".md",
  ".pi-lab/config.json",
  "EXPERIMENTS.md",
  "results",
  "LaTeX",
  "latexmk:",
  "PDFLaTeX:",
  "ASCII",
  ".qmd (Quarto Markdown)",
  ".md (MyST Markdown)",
  "Overleaf project id",
  "Inside the project (<project>/paper)",
])

/** Copy rendered through `t()` from a lookup table, which the scan cannot follow. */
const TABLE_KEYS = ["Allowed", "Not allowed", "Not asked yet", "Blocked by a system policy"]

function settingsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return settingsFiles(full)
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [full] : []
  })
}

function literal(node: ts.Node): string | undefined {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
    ? node.text
    : undefined
}

function hasLetters(text: string): boolean {
  return /[A-Za-z]{2}/.test(text)
}

/** Copy used by the Settings view: keys that need a translation, and text shown untranslated. */
function scan(): { keys: Map<string, string>; unwired: string[] } {
  const keys = new Map<string, string>()
  const unwired: string[] = []
  for (const key of TABLE_KEYS) keys.set(key, "lookup table")
  for (const file of settingsFiles(SETTINGS_DIR)) {
    const source = ts.createSourceFile(
      file,
      fs.readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    )
    const where = (node: ts.Node): string =>
      `${path.basename(file)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
    const addKey = (text: string, node: ts.Node): void => {
      if (hasLetters(text) && !TECHNICAL.has(text)) keys.set(text, where(node))
    }
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "t"
      ) {
        const collect = (inner: ts.Node): void => {
          const text = literal(inner)
          if (text !== undefined) addKey(text, inner)
          else ts.forEachChild(inner, collect)
        }
        for (const argument of node.arguments) collect(argument)
      }
      if (ts.isJsxText(node)) {
        const text = node.text.replace(/\s+/g, " ").trim()
        if (hasLetters(text) && !TECHNICAL.has(text)) unwired.push(`${where(node)} text "${text}"`)
      }
      if (ts.isJsxAttribute(node) && node.initializer && ts.isStringLiteral(node.initializer)) {
        const name = node.name.getText()
        const tag = (node.parent.parent as ts.JsxOpeningLikeElement).tagName.getText()
        const text = node.initializer.text
        if (CONTROL_TAGS.has(tag)) {
          if (KEY_PROPS.has(name)) addKey(text, node)
        } else if (RAW_PROPS.has(name) && hasLetters(text) && !TECHNICAL.has(text)) {
          unwired.push(`${where(node)} ${name} "${text}"`)
        }
      }
      if (ts.isJsxExpression(node) && node.expression) {
        const parent = node.parent
        const tag = ts.isJsxAttribute(parent)
          ? (parent.parent.parent as ts.JsxOpeningLikeElement).tagName.getText()
          : ""
        const isKeyProp =
          ts.isJsxAttribute(parent) && CONTROL_TAGS.has(tag) && KEY_PROPS.has(parent.name.getText())
        const checked = ts.isJsxAttribute(parent)
          ? isKeyProp || (RAW_PROPS.has(parent.name.getText()) && !CONTROL_TAGS.has(tag))
          : true
        if (checked) {
          const collect = (inner: ts.Node): void => {
            if (
              ts.isCallExpression(inner) ||
              ts.isJsxElement(inner) ||
              ts.isJsxSelfClosingElement(inner) ||
              ts.isJsxFragment(inner)
            )
              return
            const text = literal(inner)
            if (text !== undefined && /^\s*[A-Z]/.test(text) && hasLetters(text)) {
              if (isKeyProp) addKey(text, inner)
              else unwired.push(`${where(inner)} expression "${text}"`)
            } else if (text === undefined && ts.isTemplateExpression(inner)) {
              const parts = [
                inner.head.text,
                ...inner.templateSpans.map((span) => span.literal.text),
              ]
              for (const part of parts) {
                if (hasLetters(part) && !TECHNICAL.has(part.trim()))
                  unwired.push(`${where(inner)} template "${part}"`)
              }
            }
            ts.forEachChild(inner, collect)
          }
          collect(node.expression)
        }
      }
      if (ts.isPropertyAssignment(node) && KEY_PROPS.has(node.name.getText())) {
        const text = literal(node.initializer)
        if (text !== undefined) addKey(text, node)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return { keys, unwired }
}

function readLocale(locale: string): Record<string, string> {
  return JSON.parse(fs.readFileSync(path.join(LOCALE_DIR, `${locale}.json`), "utf8"))
}

describe("Settings translations", () => {
  test("every Settings string is translated in all six locales", () => {
    const { keys } = scan()
    const missing: string[] = []
    for (const locale of LOCALES) {
      const table = readLocale(locale)
      for (const [key, location] of keys) {
        if (!table[key]) missing.push(`${locale}: "${key}" (${location})`)
      }
    }
    expect(missing).toEqual([])
  })

  test("no Settings text is shown without going through the translate function", () => {
    expect(scan().unwired).toEqual([])
  })

  test("locale files parse, have no duplicate keys, and share the same keys", () => {
    const keySets = LOCALES.map((locale) => {
      const raw = fs.readFileSync(path.join(LOCALE_DIR, `${locale}.json`), "utf8")
      const keys = [...raw.matchAll(/^ {2}("(?:[^"\\]|\\.)*"):/gm)].map(
        (match) => JSON.parse(match[1] ?? "") as string,
      )
      const duplicates = keys.filter((key, index) => keys.indexOf(key) !== index)
      expect({ locale, duplicates }).toEqual({ locale, duplicates: [] })
      expect(keys.length).toBe(Object.keys(readLocale(locale)).length)
      return new Set(keys)
    })
    for (const keys of keySets) expect([...keys].sort()).toEqual([...(keySets[0] ?? [])].sort())
  })
})
