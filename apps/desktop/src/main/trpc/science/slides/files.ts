import { cp, mkdir, realpath, stat } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, relative } from "node:path"
import { type PiLabDatabase, type Project, projects } from "@pi-lab/local-db"
import { DEFAULT_IGNORED_DIRS, walkWorkspace } from "@pi-lab/workspace-fs"
import { TRPCError } from "@trpc/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { bundledTemplate } from "../../../slides/template"
import { resolveInsideDir } from "../../files/files"
import { insideFile } from "../../pdf/pdf"
import { publicProcedure } from "../../trpc"

interface SlideFile {
  kind: "deck" | "pdf"
  name: string
  relPath: string
}

const projectInput = z.object({ projectId: z.string().min(1) })
const ignored = ["_render"]

const deckName = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^.\\/\0][^\\/\0]*$/, "Choose a folder name without a leading dot or path separators.")
  .refine(
    (name) => !DEFAULT_IGNORED_DIRS.includes(name) && !ignored.includes(name),
    "Slides skips folders with this name. Choose a different name.",
  )

/** Read the current folder from the project, never from a renderer-supplied root. */
function projectFor(db: PiLabDatabase, projectId: string): Project {
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found." })
  return project
}

/** Check the actual folder, including any links changed since it was picked. */
async function checkedFolder(repoPath: string, dir: string): Promise<string> {
  if (!isAbsolute(dir))
    throw new TRPCError({ code: "FORBIDDEN", message: "Select a folder inside the project." })
  const [repo, folder] = await Promise.all([realpath(repoPath), realpath(dir)])
  resolveInsideDir(repo, relative(repo, folder))
  if (!(await stat(folder)).isDirectory())
    throw new TRPCError({ code: "BAD_REQUEST", message: "Select a folder for Slides." })
  return folder
}

/** A missing default can be created on demand. Never recreate a moved custom folder. */
async function slidesRoot(project: Project): Promise<string | null> {
  const dir = resolveInsideDir(project.repoPath, project.metadata?.slidesFolder ?? "slides")
  return checkedFolder(project.repoPath, dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null
    throw error
  })
}

/** Allow the preview to run only a slides.qmd inside the current Slides folder. */
export async function resolveDeck(
  db: PiLabDatabase,
  projectId: string,
  relPath: string,
): Promise<string> {
  const project = projectFor(db, projectId)
  const root = await slidesRoot(project)
  if (!root) throw new TRPCError({ code: "NOT_FOUND", message: "Slides folder not found." })
  const file = await insideFile(await realpath(project.repoPath), relPath)
  resolveInsideDir(root, relative(root, file))
  if (basename(file) !== "slides.qmd" || !(await stat(file)).isFile())
    throw new TRPCError({ code: "BAD_REQUEST", message: "Select a slides.qmd deck." })
  return file
}

export const fileProcedures = {
  listFiles: publicProcedure.input(projectInput).query(async ({ ctx, input }) => {
    const project = projectFor(ctx.db, input.projectId)
    const own = project.metadata?.slidesFolder
    const slidesFolder = own ?? "slides"
    const root = await slidesRoot(project)
    const files: SlideFile[] = []
    const result =
      root === null
        ? null
        : await walkWorkspace(root, { includeHidden: false, ignore: ignored }, (entry) => {
            if (entry.kind === "file") {
              const relPath = join(slidesFolder, relative(root, entry.path)).replaceAll("\\", "/")
              if (entry.name === "slides.qmd")
                files.push({ kind: "deck", name: basename(dirname(entry.path)), relPath })
              else if (entry.name.toLowerCase().endsWith(".pdf"))
                files.push({ kind: "pdf", name: entry.name, relPath })
            }
            return "continue"
          })
    files.sort((a, b) => a.relPath.localeCompare(b.relPath))
    return {
      slidesFolder,
      overridden: own !== undefined,
      exists: root !== null,
      files,
      skipped: result?.skipped ?? [],
    }
  }),

  setSlidesFolder: publicProcedure
    .input(projectInput.extend({ dir: z.string().min(1).nullable() }))
    .mutation(async ({ ctx, input }) => {
      const { repoPath } = projectFor(ctx.db, input.projectId)
      const folder =
        input.dir === null
          ? null
          : relative(await realpath(repoPath), await checkedFolder(repoPath, input.dir)).replaceAll(
              "\\",
              "/",
            )
      const metadata = { ...projectFor(ctx.db, input.projectId).metadata }
      if (folder === null) delete metadata.slidesFolder
      else metadata.slidesFolder = folder
      ctx.db
        .update(projects)
        .set({ metadata, updatedAt: Date.now() })
        .where(eq(projects.id, input.projectId))
        .run()
    }),

  createDeck: publicProcedure
    .input(projectInput.extend({ name: deckName }))
    .mutation(async ({ ctx, input }) => {
      const project = projectFor(ctx.db, input.projectId)
      const own = project.metadata?.slidesFolder
      let root = await slidesRoot(project)
      if (!root && own === undefined) {
        const dir = join(project.repoPath, "slides")
        await mkdir(dir)
        root = await checkedFolder(project.repoPath, dir)
      }
      if (!root)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Slides folder missing. Change or reset the folder.",
        })
      const template = bundledTemplate()
      const target = join(root, input.name)
      // Reserve a new folder exclusively. Copy the source last so only complete decks are listed.
      await mkdir(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "EEXIST")
          throw new TRPCError({
            code: "CONFLICT",
            message: "A file or folder with this name already exists.",
          })
        throw error
      })
      for (const item of [".slides-reveal", "figures", "slides.qmd"]) {
        await cp(join(template, item), join(target, item), {
          recursive: true,
          force: false,
          errorOnExist: true,
        })
      }
      return { relPath: [own ?? "slides", input.name, "slides.qmd"].join("/") }
    }),
}
