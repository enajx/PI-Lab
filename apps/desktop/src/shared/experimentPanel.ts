/** One measured series, in step order. */
export interface ExperimentMetric {
  name: string
  steps: number[]
  values: number[]
  hasNaN?: boolean
}

/** Timestamps are Unix milliseconds. Duration is in seconds. */
export interface ExperimentRun {
  name: string
  status: string
  server: string
  startedAt: number | null
  finishedAt: number | null
  mtime: number
  duration: number | null
  phases: string[]
  result: string
  metrics: ExperimentMetric[]
  config?: Record<string, string>
  files?: string[]
  step?: number
  totalSteps?: number
  branch: string
  commit: string
  command: string
  code: string
}

/** The experiment index and its runs, newest first. */
export interface ExperimentItem {
  id: string
  title: string
  /** Independent of the agent-maintained Markdown status. */
  observedStatus?: string
  observedSource?: "Scheduler" | "Latest run"
  status: string
  description: string
  parents: string[]
  runs: ExperimentRun[]
  server: string
  branch: string
  commit: string
  parentBranch: string
  created: string
  command: string
  code: string
  /** The folder with its results, relative to the project. */
  folder?: string
}

export interface ExperimentPanel {
  experiments: ExperimentItem[]
  warnings: string[]
  resultsFolder: string
}
