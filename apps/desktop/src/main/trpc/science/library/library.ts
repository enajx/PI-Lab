import { existsSync } from "node:fs"
import { stat } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"
import {
  coerceLibrarySource,
  type FolderSource,
  getSettingsOrDefaults,
  type LibrarySource,
  LOCAL_LIBRARY_ID,
  SETTINGS_ROW_ID,
  settings,
  type ZoteroSource,
} from "@pi-lab/local-db"
import { statFile } from "@pi-lab/workspace-fs"
import { z } from "zod"
import { withMeaningfulActivity } from "../../../caffeine"
import type { AppContext, HttpFetch } from "../../context"
import { MAX_PDF_BYTES, readPdfSnapshot } from "../../pdf/pdf"
import { publicProcedure, router } from "../../trpc"
import { attachViaBridge, attachViaWebApi } from "./attach"
import { listFolderCollections, listFolderItems, resolveWithin } from "./folder"
import {
  type LibraryCollection,
  type LibraryPaper,
  parseZoteroCollections,
  parseZoteroItems,
} from "./parse"
import { projectZotero, projectZoteroTarget, updateProjectZotero } from "./projectZoteroLinks"
import { existingZoteroFile } from "./projectZoteroSource"
import {
  grantViewerPath,
  MAX_TEXT_BYTES,
  readViewerText,
  requireGranted,
  type ViewerKind,
  viewerKind,
} from "./viewerFiles"
import {
  defaultZoteroDataDir,
  NO_LOCAL_FILE_MESSAGE,
  parseZoteroAttachments,
  pickBestAttachment,
  resolveAttachmentPath,
  ZOTERO_NOT_OPEN_MESSAGE,
  type ZoteroAttachment,
} from "./zoteroAttachments"

/**
 * Library science tab — v1 is **connect + browse**:
 * store a library source locally and browse its collections and items. A source is
 * either **Zotero** (local desktop API or cloud Web API) or a plain **local folder** of
 * PDFs for researchers who don't use Zotero. Deep two-way sync, citation export, and
 * paper recommendations are explicitly v2 and absent here.
 *
 * Zotero HTTP goes through the injected {@link AppContext.httpFetch} so the suite mocks
 * Zotero with zero network; the folder source reads the disk
 * directly (see `folder.ts`) and opens files through {@link AppContext.openPath}. Not-
 * configured and request failures are returned as **typed results**, never thrown — the
 * UI renders them as states. The stored Zotero API key is never logged.
 */

const ZOTERO_API = "https://api.zotero.org"
/**
 * Local desktop API (Zotero) — same v3 read API served from the on-disk DB, no key.
 * In test mode `PI_LAB_TEST_ZOTERO_LOCAL_API` points it at a stand-in Zotero, so
 * end-to-end tests never read the real library.
 */
function zoteroLocalApi(): string {
  const standIn =
    process.env.PI_LAB_TEST_MODE === "1" ? process.env.PI_LAB_TEST_ZOTERO_LOCAL_API?.trim() : ""
  return standIn || "http://localhost:23119/api"
}
const FETCH_TIMEOUT_MS = 12_000
/** The local-detection probe is on the UI's critical path, so it fails fast. */
const DETECT_TIMEOUT_MS = 2_500

/** Connection state surfaced to the UI — presence + non-secret identifiers only. */
export interface LibraryStatus {
  connected: boolean
  /** Which source backs the connection (`zotero` or a local `folder`). Present when connected. */
  kind?: LibrarySource["kind"]
  /** Zotero only — which Zotero backend the connection uses. */
  mode?: ZoteroSource["mode"]
  /** Zotero only. */
  libraryType?: ZoteroSource["libraryType"]
  /** Zotero only. */
  libraryId?: string
  /** Folder source only — the absolute folder path being browsed. */
  folderPath?: string
  /**
   * Whether file attachment is available: true for Zotero web; for Zotero local only
   * when a debug-bridge token is stored; always false for a folder (read-only). Present
   * only when connected; never the token.
   */
  canWrite?: boolean
}

/** A successful item list, or a typed reason it couldn't be produced. */
export type ListItemsResult =
  | { ok: true; items: LibraryPaper[]; truncated?: boolean }
  | { ok: false; reason: "not-connected" | "error"; message?: string }

/** A successful collection list, or a typed reason it couldn't be produced. */
export type ListCollectionsResult =
  | { ok: true; collections: LibraryCollection[] }
  | { ok: false; reason: "not-connected" | "error"; message?: string }

/** Whether the local Zotero desktop API is reachable (backs the connect chooser). */
/**
 * Local Zotero detection: `reachable` when its API answers; `installed` when Zotero.app is
 * found, so the chooser can say "not open" rather than "not detected".
 */
export type DetectLocalResult = { reachable: boolean; installed: boolean; message?: string }

/** Where macOS apps are usually installed. */
const ZOTERO_APP_PATHS = ["/Applications/Zotero.app", join(homedir(), "Applications", "Zotero.app")]

/** Whether Zotero.app exists at any of `paths`. */
export function zoteroAppInstalled(paths: string[]): boolean {
  return paths.some((path) => existsSync(path))
}

/** Outcome of attaching a file to a library item — typed, never a throw. */
export type AttachFileResult =
  | { ok: true; attachmentKey: string }
  | { ok: false; reason: "not-connected" | "writes-disabled" | "error"; message?: string }

/**
 * Outcome of opening a library item's local copy with the OS default app — typed, never
 * a throw. `no-local-file` is the Zotero "not downloaded / no file attachment" case (a
 * real, surfaced outcome, not a silent miss); the renderer shows `message` regardless of
 * reason, so adding a reason is non-breaking.
 */
export type OpenItemResult =
  | { ok: true }
  | {
      ok: false
      reason: "not-connected" | "not-supported" | "no-local-file" | "error"
      message?: string
    }

/** A library item's local file for a viewer tab, or why there is none. */
export type ResolveFileResult =
  | {
      ok: true
      path: string
      kind: ViewerKind
      /** File size in bytes. */
      size: number
      /** The viewer reads files up to this size unless the user chooses "Load anyway"; null when it does not read the file. */
      limitBytes: number | null
    }
  | {
      ok: false
      reason: "not-connected" | "no-local-file" | "error"
      message: string
    }

const connectInput = z.union([
  z.object({
    kind: z.literal("zotero"),
    mode: z.literal("local"),
    // Zero-config: default to the personal library (`/users/0`). The advanced
    // picker may override these; a bridge token unlocks writes.
    libraryType: z.enum(["user", "group"]).default("user"),
    libraryId: z.string().min(1).default(LOCAL_LIBRARY_ID),
    bridgeToken: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal("zotero"),
    mode: z.literal("web"),
    apiKey: z.string().min(1),
    libraryType: z.enum(["user", "group"]),
    libraryId: z.string().min(1),
  }),
  z.object({
    kind: z.literal("folder"),
    /** Absolute path chosen via `system.pickDirectory`; validated to be a directory on connect. */
    folderPath: z.string().min(1),
  }),
])

const listItemsInput = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
    start: z.number().int().min(0).optional(),
    /** When set, list the top-level items of this collection instead of the whole library. */
    collectionKey: z.string().min(1).optional(),
    /** Zotero only: the items Zotero's quick search finds for this text (title, creator, year). */
    query: z.string().trim().min(1).max(200).optional(),
  })
  .optional()

/**
 * When `parentKey` is set, list its subcollections; otherwise the top-level collections.
 * `all` (Zotero only) lists the collections of every level, each with its `parentKey`.
 */
const listCollectionsInput = z
  .object({ parentKey: z.string().min(1).optional(), all: z.boolean().optional() })
  .optional()

const attachFileInput = z.object({
  /** Parent Zotero item key (a `LibraryPaper.id` from the list). */
  itemKey: z.string().min(1),
  /** Absolute path to the file to attach (from `system.pickFile`). */
  filePath: z.string().min(1),
  /** Attachment display title; defaults to the file's basename. */
  title: z.string().min(1).optional(),
})

/** Open a folder item by its `LibraryPaper.id` (a path relative to the folder root). */
const openItemInput = z.object({ path: z.string().min(1) })

/** Open a Zotero item's best local attachment by its item key (a `LibraryPaper.id`). */
const openZoteroItemInput = z.object({ itemKey: z.string().min(1) })
/** A library item id: a folder item's path key or a Zotero item key. */
const resolveFileInput = z.object({ itemId: z.string().min(1) })
const viewerPathInput = z.object({ path: z.string().min(1) })
const viewerReadInput = z.object({ path: z.string().min(1), allowLarge: z.boolean() })

/**
 * Read the stored library source (or null when not configured), normalizing legacy rows
 * (written before `kind`/`mode` existed) to the discriminated union. This is the single
 * coercion site — every procedure reads through it.
 */
export function readSource(db: Parameters<typeof getSettingsOrDefaults>[0]): LibrarySource | null {
  return coerceLibrarySource(getSettingsOrDefaults(db).zotero)
}

/** Upsert the stored source (or `null` to disconnect) into the singleton settings row. */
function writeSource(
  db: Parameters<typeof getSettingsOrDefaults>[0],
  source: LibrarySource | null,
): void {
  const now = Date.now()
  db.insert(settings)
    .values({ id: SETTINGS_ROW_ID, zotero: source, updatedAt: now })
    .onConflictDoUpdate({ target: settings.id, set: { zotero: source, updatedAt: now } })
    .run()
}

/** The library status payload for a connected source (presence + non-secret identifiers). */
function statusOf(source: LibrarySource): LibraryStatus {
  if (source.kind === "folder") {
    return { connected: true, kind: "folder", folderPath: source.folderPath, canWrite: false }
  }
  return {
    connected: true,
    kind: "zotero",
    mode: source.mode,
    libraryType: source.libraryType,
    libraryId: source.libraryId,
    canWrite: sourceCanWrite(source),
  }
}

/** Library API path prefix for a Zotero source (`/users/{id}` or `/groups/{id}`). */
export function libraryBase(source: ZoteroSource): string {
  return `/${source.libraryType === "group" ? "groups" : "users"}/${source.libraryId}`
}

/** Whether the source can write file attachments (Zotero web always; local needs a token; folder never). */
function sourceCanWrite(source: LibrarySource): boolean {
  if (source.kind !== "zotero") return false
  return source.mode === "web" ? true : Boolean(source.bridgeToken)
}

/**
 * Augment a failed local-connect message with the enablement steps. Zotero returns
 * a bare "Local API is not enabled" 403 when the desktop app is running but the API
 * toggle is off — the most common first-run snag — so we point the user straight at it.
 */
function connectErrorMessage(source: ZoteroSource, message: string): string {
  if (source.mode === "local" && /local api is not enabled/i.test(message)) {
    return `${message}. In Zotero, enable Settings → Advanced → General → “Allow other applications on this computer to communicate with Zotero,” then try again.`
  }
  return message
}

/** Read base URL + auth headers for a Zotero source's mode (local sends no key). */
export function zoteroReadTarget(source: ZoteroSource): {
  base: string
  headers: Record<string, string>
} {
  if (source.mode === "local") {
    return { base: zoteroLocalApi(), headers: { "Zotero-API-Version": "3" } }
  }
  return {
    base: ZOTERO_API,
    headers: { "Zotero-API-Version": "3", "Zotero-API-Key": source.apiKey },
  }
}

/**
 * A Zotero item's best file attachment as an existing on-disk path (null when nothing is on
 * disk). Reads the item's children first (a paper and its PDF/snapshot), then the item itself
 * (a standalone attachment). Link modes: `linked_file` → `data.path`;
 * `imported_file`/`imported_url` → `{zoteroDataDir}/storage/{key}/{filename}`.
 */
async function resolveZoteroLocalFile(
  ctx: AppContext,
  source: ZoteroSource,
  itemKey: string,
): Promise<{ ok: true; path: string | null } | { ok: false; message: string }> {
  if (itemKey.startsWith("project:")) {
    const path = await projectZoteroTarget(ctx, itemKey)
    return { ok: true, path: path && (await existingZoteroFile(path, source)) ? path : null }
  }
  const { httpFetch } = ctx
  const dataDir = defaultZoteroDataDir()
  const resolveExisting = async (atts: ZoteroAttachment[]): Promise<string | null> => {
    const attachment = pickBestAttachment(atts)
    const candidate = attachment ? resolveAttachmentPath(attachment, dataDir) : null
    if (!candidate) return null
    return (await isFile(candidate)) ? candidate : null
  }
  const childrenRes = await zoteroGet(
    httpFetch,
    source,
    `${libraryBase(source)}/items/${itemKey}/children`,
  )
  if (!childrenRes.ok) return { ok: false, message: childrenRes.message }
  const fromChildren = await resolveExisting(parseZoteroAttachments(childrenRes.data))
  if (fromChildren) return { ok: true, path: fromChildren }
  const itemRes = await zoteroGet(httpFetch, source, `${libraryBase(source)}/items/${itemKey}`)
  if (!itemRes.ok) return { ok: true, path: null }
  return { ok: true, path: await resolveExisting(parseZoteroAttachments([itemRes.data])) }
}

/** Whether `path` is an existing regular file. */
async function isFile(path: string): Promise<boolean> {
  return stat(path)
    .then((s) => s.isFile())
    .catch(() => false)
}

/**
 * GET a Zotero API path for a source, timing out and returning a typed outcome instead
 * of throwing. The base URL and auth follow the source's mode: cloud with a
 * `Zotero-API-Key` header (never the URL, never logged), or the local desktop API with
 * no key. Used by both the connect probe and item listing.
 */
export async function zoteroGet(
  httpFetch: HttpFetch,
  source: ZoteroSource,
  path: string,
): Promise<{ ok: true; data: unknown } | { ok: false; message: string }> {
  const { base, headers } = zoteroReadTarget(source)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await httpFetch(`${base}${path}`, { headers, signal: controller.signal })
    if (!res.ok) {
      // Surface Zotero's own reason when it's a short plain-text message — e.g. a
      // local-mode 403 returns "Local API is not enabled", far more actionable than
      // the bare status line. Skip empty/HTML/oversized bodies.
      const body = (await res.text().catch(() => "")).trim()
      const detail =
        body && body !== "null" && body.length <= 200 && !body.startsWith("<") ? body : ""
      return {
        ok: false,
        message: detail
          ? `Zotero API ${res.status}: ${detail}`
          : `Zotero API ${res.status} ${res.statusText}`,
      }
    }
    return { ok: true, data: await res.json() }
  } catch (error) {
    // The local app not answering (closed, or the request timed out) gets a plain message.
    if (source.mode === "local") return { ok: false, message: ZOTERO_NOT_OPEN_MESSAGE }
    return { ok: false, message: error instanceof Error ? error.message : "Zotero request failed" }
  } finally {
    clearTimeout(timer)
  }
}

const projectInput = z.object({ projectId: z.string().min(1) })

export const libraryRouter = router({
  projectZotero: publicProcedure
    .input(projectInput)
    .query(({ ctx, input }) => projectZotero(ctx, input.projectId)),
  saveProjectZotero: publicProcedure
    .input(projectInput.extend({ keys: z.array(z.string().regex(/^[a-zA-Z0-9]{1,32}$/)) }))
    .mutation(({ ctx, input }) => updateProjectZotero(ctx, input.projectId, input.keys)),
  refreshProjectZotero: publicProcedure
    .input(projectInput)
    .mutation(({ ctx, input }) => updateProjectZotero(ctx, input.projectId)),
  /**
   * Current connection state for the UI (presence + non-secret identifiers
   * only). Reads the singleton settings row; never writes, never returns the key.
   */
  getStatus: publicProcedure.query(({ ctx }): LibraryStatus => {
    const source = readSource(ctx.db)
    return source ? statusOf(source) : { connected: false }
  }),

  /**
   * Lightweight reachability probe for the local desktop API, backing the connect
   * chooser's live "Zotero detected" hint. Uses a short timeout (the UI waits on it)
   * and never throws — an unreachable server is a plain `{ reachable: false }`.
   */
  detectLocal: publicProcedure.query(async ({ ctx }): Promise<DetectLocalResult> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DETECT_TIMEOUT_MS)
    try {
      const res = await ctx.httpFetch(
        `${zoteroLocalApi()}/users/${LOCAL_LIBRARY_ID}/items?limit=1`,
        {
          headers: { "Zotero-API-Version": "3" },
          signal: controller.signal,
        },
      )
      return { reachable: res.ok, installed: res.ok || zoteroAppInstalled(ZOTERO_APP_PATHS) }
    } catch (error) {
      return {
        reachable: false,
        installed: zoteroAppInstalled(ZOTERO_APP_PATHS),
        message: error instanceof Error ? error.message : "unreachable",
      }
    } finally {
      clearTimeout(timer)
    }
  }),

  /**
   * Validate + persist a library source. For Zotero a light probe (one `/items?limit=1`
   * call) confirms the key/library before saving; for a folder we confirm the path is an
   * existing directory. Either way an obviously-bad config is rejected up front rather
   * than silently stored. On success the source is upserted into the singleton settings row.
   */
  connect: publicProcedure.input(connectInput).mutation(
    ({ ctx, input }): Promise<LibraryStatus> =>
      withMeaningfulActivity(ctx.caffeine, "library:connect", async () => {
        if (input.kind === "folder") {
          const folderPath = resolve(input.folderPath.trim())
          const isDir = await stat(folderPath)
            .then((s) => s.isDirectory())
            .catch(() => false)
          if (!isDir) throw new Error(`Folder not found, or not a directory: ${folderPath}`)
          const source: FolderSource = { kind: "folder", folderPath }
          writeSource(ctx.db, source)
          return statusOf(source)
        }

        const source: ZoteroSource =
          input.mode === "local"
            ? {
                kind: "zotero",
                mode: "local",
                libraryType: input.libraryType,
                libraryId: input.libraryId.trim(),
                ...(input.bridgeToken ? { bridgeToken: input.bridgeToken.trim() } : {}),
              }
            : {
                kind: "zotero",
                mode: "web",
                apiKey: input.apiKey.trim(),
                libraryType: input.libraryType,
                libraryId: input.libraryId.trim(),
              }

        // Probe before persisting so an unreachable local server or a bad key/library
        // is rejected up front rather than silently stored. Local probes carry no key.
        const probe = await zoteroGet(ctx.httpFetch, source, `${libraryBase(source)}/items?limit=1`)
        if (!probe.ok) throw new Error(connectErrorMessage(source, probe.message))

        writeSource(ctx.db, source)
        return statusOf(source)
      }),
  ),

  /** Clear the stored library source (any credentials are removed locally). */
  disconnect: publicProcedure.mutation(({ ctx }): LibraryStatus => {
    writeSource(ctx.db, null)
    return { connected: false }
  }),

  /**
   * List the top-level items of the connected library, parsed into UI-ready papers.
   * Zotero reads its API (newest-modified first); a folder lists `.pdf` files (the whole
   * tree for "All items", a subfolder's direct files when scoped by `collectionKey`).
   * Returns a typed `not-connected` result (not a throw) when no source is stored, and a
   * typed `error` on a failed read, so the tab can render each as a distinct state.
   */
  listItems: publicProcedure
    .input(listItemsInput)
    .query(async ({ ctx, input }): Promise<ListItemsResult> => {
      const source = readSource(ctx.db)
      if (!source) return { ok: false, reason: "not-connected" }

      if (source.kind === "folder") {
        // Zotero is unchanged below (it lists its page as before); the folder source caps
        // its listing as a crash backstop and flags `truncated` so the UI can say so.
        const listed = await listFolderItems(source.folderPath, input?.collectionKey)
        if (listed == null)
          return { ok: false, reason: "error", message: "Path is outside the folder." }
        return { ok: true, items: listed.items, truncated: listed.truncated }
      }

      const limit = input?.limit ?? 50
      const start = input?.start ?? 0
      // Scope to a collection's top-level items when asked; else the whole library.
      const itemsBase = input?.collectionKey
        ? `${libraryBase(source)}/collections/${input.collectionKey}/items/top`
        : `${libraryBase(source)}/items/top`
      const search = input?.query ? `&q=${encodeURIComponent(input.query)}` : ""
      const path = `${itemsBase}?limit=${limit}&start=${start}&sort=dateModified${search}`
      const res = await zoteroGet(ctx.httpFetch, source, path)
      if (!res.ok) return { ok: false, reason: "error", message: res.message }
      return { ok: true, items: parseZoteroItems(res.data) }
    }),

  /**
   * List collections for the browser's default view: the top-level collections, or the
   * subcollections of `parentKey` when drilling in. Same typed-result discipline as
   * `listItems`. For Zotero the local and cloud APIs share the `/collections` shape; for
   * a folder the immediate subdirectories are the collections.
   */
  listCollections: publicProcedure
    .input(listCollectionsInput)
    .query(async ({ ctx, input }): Promise<ListCollectionsResult> => {
      const source = readSource(ctx.db)
      if (!source) return { ok: false, reason: "not-connected" }

      if (source.kind === "folder") {
        const collections = await listFolderCollections(source.folderPath, input?.parentKey)
        if (collections == null)
          return { ok: false, reason: "error", message: "Path is outside the folder." }
        return { ok: true, collections }
      }

      const base = libraryBase(source)
      const scope = input?.all
        ? "collections"
        : input?.parentKey
          ? `collections/${input.parentKey}/collections`
          : "collections/top"
      const path = `${base}/${scope}?limit=100&sort=title`
      const collections: LibraryCollection[] = []
      const seen = new Set<string>()
      for (let start = 0; ; start += 100) {
        const res = await zoteroGet(ctx.httpFetch, source, `${path}&start=${start}`)
        if (!res.ok) return { ok: false, reason: "error", message: res.message }
        const page = parseZoteroCollections(res.data)
        for (const collection of page) {
          if (seen.has(collection.key))
            return {
              ok: false,
              reason: "error",
              message: "Zotero repeated a collection. Try again.",
            }
          seen.add(collection.key)
          collections.push(collection)
        }
        if (page.length < 100) return { ok: true, collections }
      }
    }),

  /** Resolve the current name of a linked Zotero collection from its stable key. */
  getCollection: publicProcedure
    .input(z.object({ key: z.string() }))
    .query(async ({ ctx, input }) => {
      const source = readSource(ctx.db)
      if (source?.kind !== "zotero" || !/^[a-z0-9]+$/i.test(input.key)) return null

      const result = await zoteroGet(
        ctx.httpFetch,
        source,
        `${libraryBase(source)}/collections/${input.key}`,
      )
      const collection = result.ok ? parseZoteroCollections([result.data])[0] : undefined
      return collection?.key === input.key ? collection : null
    }),

  /**
   * Attach a file to an existing library item. Zotero only — the two modes write very
   * differently (see `attach.ts`): local runs Zotero's own `linkFromFile` over the debug
   * bridge (needs a bridge token), web uploads via the Web API file flow (needs a
   * write-enabled key). A folder source is read-only, so it returns `writes-disabled`.
   * Returns a typed result — never a throw.
   */
  attachFile: publicProcedure.input(attachFileInput).mutation(
    ({ ctx, input }): Promise<AttachFileResult> =>
      withMeaningfulActivity(ctx.caffeine, "library:attach-file", async () => {
        const source = readSource(ctx.db)
        if (!source) return { ok: false, reason: "not-connected" }
        if (source.kind !== "zotero") {
          return {
            ok: false,
            reason: "writes-disabled",
            message: "The folder source is read-only — attaching files needs a Zotero connection.",
          }
        }
        const title = input.title ?? basename(input.filePath)
        return source.mode === "local"
          ? attachViaBridge(ctx.httpFetch, source, input.itemKey, input.filePath, title)
          : attachViaWebApi(ctx.httpFetch, source, input.itemKey, input.filePath, title)
      }),
  ),

  /**
   * Open a folder item (a PDF) with the OS default application. Folder source only — the
   * `path` is a `LibraryPaper.id` (relative to the folder root), resolved under the stored
   * root with a traversal guard so a crafted path can't open a file outside the chosen
   * folder. Returns a typed result; the actual open is the injected `ctx.openPath`.
   */
  openItem: publicProcedure
    .input(openItemInput)
    .mutation(
      async ({ ctx, input }): Promise<OpenItemResult> =>
        openTargetPath(ctx, await openItemTarget(ctx, input)),
    ),
  /** The checked file {@link openItem} opens (the desktop app opens it). */
  openItemTarget: publicProcedure
    .input(openItemInput)
    .query(({ ctx, input }): Promise<OpenTarget> => openItemTarget(ctx, input)),

  /**
   * Open a Zotero item's **local copy** (its best file attachment — a PDF if present) with
   * the OS default app. Zotero source only. We read the item's child attachments through
   * the same mode-aware Zotero GET as the rest of the router (local sends no key, web
   * sends the key header), pick the best file attachment, resolve it to an on-disk path by
   * link mode (`linked_file` → `data.path`; `imported_file`/`imported_url` →
   * `{zoteroDataDir}/storage/{key}/{filename}`), and verify the file exists before opening
   * it. When nothing resolves on disk (web copy not downloaded, no file attachment, or the
   * file is missing) we return a typed `no-local-file` result with a clear message rather
   * than failing silently.
   */
  openZoteroItem: publicProcedure
    .input(openZoteroItemInput)
    .mutation(
      async ({ ctx, input }): Promise<OpenItemResult> =>
        openTargetPath(ctx, await openZoteroItemTarget(ctx, input)),
    ),
  /** The local file {@link openZoteroItem} opens (the desktop app opens it). */
  openZoteroItemTarget: publicProcedure
    .input(openZoteroItemInput)
    .query(({ ctx, input }): Promise<OpenTarget> => openZoteroItemTarget(ctx, input)),

  /**
   * Find a library item's local file for the Library viewer tabs: the folder item's file
   * (traversal guarded) or a Zotero item's best attachment on disk, with its viewer kind.
   * The returned path is granted for {@link readPdf}, {@link readText} and {@link fileStat}
   * until the app quits; reads of any other path are refused.
   */
  resolveFile: publicProcedure
    .input(resolveFileInput)
    .query(async ({ ctx, input }): Promise<ResolveFileResult> => {
      const source = readSource(ctx.db)
      if (!source) return { ok: false, reason: "not-connected", message: "No library connected." }
      let path: string | null
      if (source.kind === "folder") {
        path = resolveWithin(source.folderPath, input.itemId)
        if (path == null)
          return { ok: false, reason: "error", message: "Path is outside the folder." }
        if (!(await isFile(path))) return { ok: false, reason: "error", message: "File not found." }
      } else {
        const found = await resolveZoteroLocalFile(ctx, source, input.itemId)
        if (!found.ok) return { ok: false, reason: "error", message: found.message }
        path = found.path
      }
      if (!path) return { ok: false, reason: "no-local-file", message: NO_LOCAL_FILE_MESSAGE }
      grantViewerPath(path)
      const kind = viewerKind(path)
      const limitBytes = kind === "pdf" ? MAX_PDF_BYTES : kind === "other" ? null : MAX_TEXT_BYTES
      return { ok: true, path, kind, size: (await stat(path)).size, limitBytes }
    }),

  /** Size and time of a granted viewer file, polled by the PDF viewer to refresh. */
  fileStat: publicProcedure
    .input(viewerPathInput)
    .query(({ input }) => statFile(requireGranted(input.path))),

  /** The bytes of a granted PDF for the bundled PDF.js viewer (over 100 MB only with `allowLarge`). */
  readPdf: publicProcedure
    .input(viewerReadInput)
    .query(({ input }) => readPdfSnapshot(requireGranted(input.path), input.allowLarge)),

  /** The text of a granted HTML or Markdown file (over 20 MB only with `allowLarge`). */
  readText: publicProcedure
    .input(viewerReadInput)
    .query(({ input }) => readViewerText(requireGranted(input.path), input.allowLarge)),
})

/** A file to open with the default app, or the reason there is none. */
export type OpenTarget = { ok: true; path: string } | Exclude<OpenItemResult, { ok: true }>

/** Open a resolved target with the injected opener. */
export async function openTargetPath(
  ctx: Pick<AppContext, "openPath">,
  target: OpenTarget,
): Promise<OpenItemResult> {
  if (!target.ok) return target
  const error = await ctx.openPath(target.path)
  if (error) return { ok: false, reason: "error", message: error }
  return { ok: true }
}

/** Resolve a folder item under the stored root, with a traversal guard. */
async function openItemTarget(
  ctx: AppContext,
  input: z.infer<typeof openItemInput>,
): Promise<OpenTarget> {
  const source = readSource(ctx.db)
  if (!source) return { ok: false, reason: "not-connected" }
  if (source.kind !== "folder") {
    return {
      ok: false,
      reason: "not-supported",
      message: "Opening files is only available for a local folder source.",
    }
  }
  const abs = resolveWithin(source.folderPath, input.path)
  if (abs == null) return { ok: false, reason: "error", message: "Path is outside the folder." }
  return { ok: true, path: abs }
}

/** Resolve a Zotero item's best local attachment on disk. */
async function openZoteroItemTarget(
  ctx: AppContext,
  input: z.infer<typeof openZoteroItemInput>,
): Promise<OpenTarget> {
  const source = readSource(ctx.db)
  if (!source) return { ok: false, reason: "not-connected" }
  if (source.kind !== "zotero") {
    return {
      ok: false,
      reason: "not-supported",
      message: "Opening a Zotero local copy needs a Zotero connection.",
    }
  }
  const found = await resolveZoteroLocalFile(ctx, source, input.itemKey)
  if (!found.ok) return { ok: false, reason: "error", message: found.message }
  if (!found.path) return { ok: false, reason: "no-local-file", message: NO_LOCAL_FILE_MESSAGE }
  return { ok: true, path: found.path }
}

/** Read a complete collection with the same credentials as the Library tab. */
export async function routinePapers(db: AppContext["db"], key: string): Promise<LibraryPaper[]> {
  const source = readSource(db)
  if (source?.kind !== "zotero") throw Error("Connect Zotero in Library first.")
  if (!/^[a-zA-Z0-9]+$/.test(key)) throw Error("Choose a Zotero collection key.")
  const papers: LibraryPaper[] = []
  const path = `${libraryBase(source)}/collections/${key}/items/top`
  for (let start = 0; ; start += 100) {
    const page = await zoteroGet(fetch, source, `${path}?limit=100&start=${start}`)
    if (!page.ok) throw Error(page.message)
    if (!Array.isArray(page.data)) throw Error("Expected a Zotero item list.")
    papers.push(
      ...parseZoteroItems(page.data).filter(
        (item) => !["attachment", "note", "annotation"].includes(item.itemType ?? ""),
      ),
    )
    if (page.data.length < 100) return papers
  }
}
