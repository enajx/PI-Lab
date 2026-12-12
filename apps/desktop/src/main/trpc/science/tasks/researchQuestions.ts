import { readFile } from "node:fs/promises"
import { resolveInsideDir } from "../../files/files"

/** One research question: a `### RQn` heading in RESEARCH.md and the text below it. */
export interface ResearchQuestion {
  /** `RQ1`, as written in the heading. */
  id: string
  /** Heading text after the id, without separators; "" when the heading has only the id. */
  title: string
  /** The first paragraph below the heading, joined into one line; "" when there is none. */
  question: string
}

/** One row of the table under `# Subquestions` in EXPERIMENTS.md. */
export interface Subquestion {
  /** `RQ1.2`; `RQ0.x` is an unclassified subquestion. */
  id: string
  /** The research question part of the id, e.g. `RQ1`. */
  parentId: string
  /** The first column as plain text (a Markdown link is reduced to its text). */
  parentLabel: string
  text: string
}

const RQ_HEADING = /^ {0,3}###[ \t]+(RQ\d+)\b[ \t]*[:·.\-–—]?[ \t]*(.*?)[ \t]*#*[ \t]*$/i
const ANY_HEADING = /^ {0,3}#{1,6}[ \t]+/
// The ID cell starts with the ID, after its optional anchor; text after it (a former ID) is kept out.
const SUBQUESTION_ID = /^(?:<a\s+id="[^"]*"\s*>\s*<\/a>\s*)?(RQ(\d+)\.\d+)(?![\w.])/i

/** Read the `### RQn` headings of RESEARCH.md and the question paragraph under each. */
export function parseResearchQuestions(markdown: string): ResearchQuestion[] {
  const lines = markdown.split(/\r?\n/)
  const questions: ResearchQuestion[] = []
  for (const [index, line] of lines.entries()) {
    const match = line.match(RQ_HEADING)
    if (!match) continue
    const paragraph: string[] = []
    for (const next of lines.slice(index + 1)) {
      if (ANY_HEADING.test(next)) break
      if (next.trim() === "") {
        if (paragraph.length > 0) break
        continue
      }
      paragraph.push(next.trim())
    }
    questions.push({
      id: (match[1] ?? "").toUpperCase(),
      title: match[2] ?? "",
      question: paragraph.join(" "),
    })
  }
  return questions
}

/**
 * Read the subquestion rows of the Markdown table under the `# Subquestions`
 * heading of EXPERIMENTS.md, e.g.
 * `| [RQ1 · Short title](RESEARCH.md#rq1) | <a id="rq1.1"></a>RQ1.1 | Full wording |`.
 * Rows without a cell holding a subquestion id are skipped.
 */
export function parseSubquestions(markdown: string): Subquestion[] {
  const lines = markdown.split(/\r?\n/)
  const start = lines.findIndex((line) =>
    /^ {0,3}#{1,6}[ \t]+Subquestions[ \t]*#*[ \t]*$/i.test(line),
  )
  if (start < 0) return []
  const subquestions: Subquestion[] = []
  for (const line of lines.slice(start + 1)) {
    if (ANY_HEADING.test(line)) break
    if (!line.trim().startsWith("|")) continue
    const cells = tableCells(line)
    const idIndex = cells.findIndex((cell) => SUBQUESTION_ID.test(cell))
    if (idIndex < 0) continue
    const match = (cells[idIndex] ?? "").match(SUBQUESTION_ID)
    if (!match) continue
    subquestions.push({
      id: (match[1] ?? "").toUpperCase(),
      parentId: `RQ${match[2] ?? ""}`,
      parentLabel: linkText(cells[idIndex - 1] ?? ""),
      text: cells[idIndex + 1] ?? "",
    })
  }
  return subquestions
}

function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim())
}

function linkText(cell: string): string {
  return cell.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").trim()
}

/** The research questions and subquestions of one project, and whether each file exists. */
export interface ResearchQuestionIndex {
  research: { relPath: string; found: boolean; questions: ResearchQuestion[] }
  experiments: { relPath: string; found: boolean; subquestions: Subquestion[] }
}

/**
 * Read a project's research questions from its research Markdown (the Research
 * panel's file, `RESEARCH.md` unless changed) and its subquestions from
 * `EXPERIMENTS.md`, both in the main checkout. A missing file is `found: false`;
 * other read errors surface.
 */
export async function readResearchQuestionIndex(project: {
  repoPath: string
  mainRelPath: string | null
}): Promise<ResearchQuestionIndex> {
  const researchRelPath = project.mainRelPath ?? "RESEARCH.md"
  const research = await readOptional(resolveInsideDir(project.repoPath, researchRelPath))
  const experiments = await readOptional(resolveInsideDir(project.repoPath, EXPERIMENTS_REL_PATH))
  return {
    research: {
      relPath: researchRelPath,
      found: research !== null,
      questions: research === null ? [] : parseResearchQuestions(research),
    },
    experiments: {
      relPath: EXPERIMENTS_REL_PATH,
      found: experiments !== null,
      subquestions: experiments === null ? [] : parseSubquestions(experiments),
    },
  }
}

const EXPERIMENTS_REL_PATH = "EXPERIMENTS.md"

async function readOptional(path: string): Promise<string | null> {
  return readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null
    throw error
  })
}
