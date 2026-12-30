/** A figure draws on the current run data. Width is in thirds of the board. */
export interface ReportFigure {
  kind: "curve" | "bar" | "table" | "note"
  title: string
  metric: string
  text: string
  width: 1 | 2 | 3
  stat?: "last" | "min" | "max"
}

/** A report with several experiment IDs is a meta-report. */
export interface ExperimentReport {
  id: string
  title: string
  experiments: string[]
  figures: ReportFigure[]
}
