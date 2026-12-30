import { join } from "node:path"
import { Worker } from "node:worker_threads"
import { TRPCError } from "@trpc/server"
import { type FoundRun, type RunSample, readRun } from "../experiments/records"
import {
  type ChartOptions,
  chartDataFile,
  csvOfDataFile,
  type PreviewOptions,
  previewDataFile,
  type TablePageOptions,
  tableDataFile,
} from "./discover"
import type { DataFilePreview, PlotPreview, TableOps, TablePage } from "./previewShapes"

/**
 * Analysis previews run off Electron's main thread: the format readers
 * (the unpickler, h5wasm, hyparquet) can spend seconds of CPU on a large file,
 * and on the main thread that would stall every tRPC call and the window. The
 * app runs them in one long-lived worker thread; router tests run them in
 * process ({@link inProcessAnalysisPreview}). If the worker dies (e.g. out of
 * memory on a huge pickle), its pending previews fail with that reason and the
 * next preview starts a new worker.
 */

/** One preview request: the jailed path, the shown path, and the options. */
export interface AnalysisPreviewRequest extends PreviewOptions {
  absPath: string
  relPath: string
}

/** One chart request: the jailed path, the shown path, the dataset and the settings. */
export interface AnalysisChartRequest extends ChartOptions {
  absPath: string
  relPath: string
}

/** One table page request. */
export interface AnalysisTableRequest extends TablePageOptions {
  absPath: string
  relPath: string
}

/** One CSV export request: the table after `ops`, as CSV text. */
export interface AnalysisCsvRequest {
  absPath: string
  relPath: string
  dataset: string | null
  ops: TableOps
  /** The columns written, in order, or null for every column. */
  columns: string[] | null
}

/** A message to the worker: a preview, a chart, a table page or a CSV export. */
export type PreviewWorkerJob =
  | { op: "experimentRun"; request: FoundRun }
  | { op: "preview"; request: AnalysisPreviewRequest }
  | { op: "chart"; request: AnalysisChartRequest }
  | { op: "table"; request: AnalysisTableRequest }
  | { op: "csv"; request: AnalysisCsvRequest }

/** What a job gives back. */
export type PreviewWorkerResult =
  | RunSample
  | DataFilePreview
  | PlotPreview
  | TablePage
  | { csv: string; rows: number }

export interface AnalysisPreviewPort {
  experimentRun(request: FoundRun): Promise<RunSample>
  preview(request: AnalysisPreviewRequest): Promise<DataFilePreview>
  chart(request: AnalysisChartRequest): Promise<PlotPreview>
  table(request: AnalysisTableRequest): Promise<TablePage>
  csv(request: AnalysisCsvRequest): Promise<{ csv: string; rows: number }>
  dispose(): void
}

/** Run one job in the calling thread. */
export function runPreviewJob(job: PreviewWorkerJob): Promise<PreviewWorkerResult> {
  if (job.op === "experimentRun") return readRun(job.request)
  const { absPath, relPath } = job.request
  if (job.op === "chart") return chartDataFile(absPath, relPath, job.request)
  if (job.op === "table") return tableDataFile(absPath, relPath, job.request)
  if (job.op === "csv") return csvOfDataFile(absPath, relPath, job.request)
  return previewDataFile(absPath, relPath, job.request)
}

/** Previews in the calling thread (router tests). */
export const inProcessAnalysisPreview: AnalysisPreviewPort = {
  experimentRun: readRun,
  preview: (request) => previewDataFile(request.absPath, request.relPath, request),
  chart: (request) => chartDataFile(request.absPath, request.relPath, request),
  table: (request) => tableDataFile(request.absPath, request.relPath, request),
  csv: (request) => csvOfDataFile(request.absPath, request.relPath, request),
  dispose: () => undefined,
}

/** A worker's answer to one job. */
export type PreviewWorkerReply =
  | { id: number; ok: true; result: PreviewWorkerResult }
  | { id: number; ok: false; code: TRPCError["code"]; message: string }

/** The built worker script, next to the main bundle (`out/main`). */
const WORKER_FILE = "analysisPreviewWorker.js"
/** Heap limit of the worker; past it only the worker dies, not the app. */
const WORKER_HEAP_MB = 4096
/**
 * Longest one preview may take (a 200 MB pickle of Python objects takes about
 * 5 s). Past it the worker is stopped, so a hostile or corrupt file cannot hold
 * up every later preview; the next preview starts a new worker.
 */
const PREVIEW_TIMEOUT_MS = 120_000

interface Pending {
  resolve: (result: PreviewWorkerResult) => void
  reject: (error: Error) => void
}

/** Previews in a worker thread (the app). */
export class WorkerAnalysisPreview implements AnalysisPreviewPort {
  private worker: Worker | null = null
  private nextId = 0
  private readonly pending = new Map<number, Pending>()

  constructor(private readonly mainDir: string) {}

  experimentRun(request: FoundRun): Promise<RunSample> {
    return this.run({ op: "experimentRun", request }) as Promise<RunSample>
  }

  preview(request: AnalysisPreviewRequest): Promise<DataFilePreview> {
    return this.run({ op: "preview", request }) as Promise<DataFilePreview>
  }

  chart(request: AnalysisChartRequest): Promise<PlotPreview> {
    return this.run({ op: "chart", request }) as Promise<PlotPreview>
  }

  table(request: AnalysisTableRequest): Promise<TablePage> {
    return this.run({ op: "table", request }) as Promise<TablePage>
  }

  csv(request: AnalysisCsvRequest): Promise<{ csv: string; rows: number }> {
    return this.run({ op: "csv", request }) as Promise<{ csv: string; rows: number }>
  }

  private run(job: PreviewWorkerJob): Promise<PreviewWorkerResult> {
    const worker = this.ensureWorker()
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.stopWorker(
          worker,
          `reading ${job.op === "experimentRun" ? job.request.run : job.request.relPath} took over ${PREVIEW_TIMEOUT_MS / 1000} s`,
        )
      }, PREVIEW_TIMEOUT_MS)
      const done = () => clearTimeout(timer)
      this.pending.set(id, {
        resolve: (result) => {
          done()
          resolve(result)
        },
        reject: (error) => {
          done()
          reject(error)
        },
      })
      worker.postMessage({ id, job })
    })
  }

  dispose(): void {
    const worker = this.worker
    this.worker = null
    this.failAll(new Error("Analysis previews stopped"))
    void worker?.terminate()
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(join(this.mainDir, WORKER_FILE), {
      resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
    })
    worker.on("message", (reply: PreviewWorkerReply) => {
      const pending = this.pending.get(reply.id)
      if (!pending) return
      this.pending.delete(reply.id)
      if (reply.ok) pending.resolve(reply.result)
      else pending.reject(new TRPCError({ code: reply.code, message: reply.message }))
    })
    worker.on("error", (error: NodeJS.ErrnoException) =>
      this.stopWorker(
        worker,
        error.code === "ERR_WORKER_OUT_OF_MEMORY"
          ? `it ran out of memory (the reader's limit is ${WORKER_HEAP_MB / 1024} GB)`
          : error.message,
      ),
    )
    worker.on("exit", (code) => this.stopWorker(worker, `the reader exited with code ${code}`))
    worker.unref()
    this.worker = worker
    return worker
  }

  /** Stop `worker` (if it is still the current one) and fail its pending previews. */
  private stopWorker(worker: Worker, reason: string): void {
    if (this.worker !== worker) return
    this.worker = null
    void worker.terminate()
    this.failAll(
      new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: `The preview stopped: ${reason}` }),
    )
  }

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
  }
}
