import { useQuery } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis } from "recharts"
import type { ExperimentItem } from "../../../shared/experimentPanel"
import { useTranslate } from "../../i18n/language"
import { useMachinePageUrl } from "../../machines/useMachinePageUrl"
import { useMeasuredWidth } from "../../routes/_shell/science/components/ScienceAnalysis/components/MetricChart/MetricChart"
import { useTRPC, useTRPCClient } from "../../trpc/react"
import { usePanelInput } from "./panelInput"

type Selection = ReturnType<typeof usePanelInput> & { id: string; run: string }
const select =
  "min-w-0 max-w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs"
const label = "font-medium text-foreground text-[13px]"

/** As in Analysis, revoke the previous grant even if it arrived after selection changed. */
function Preview({ input, name, video }: { input: Selection; name: string; video: boolean }) {
  const t = useTranslate()
  const client = useTRPCClient()
  const [url, setUrl] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const page = useMachinePageUrl(url)
  const { projectId, relPath, defaultResultsFolder, id, run } = input
  useEffect(() => {
    let live = true
    let grant: string | null = null
    const revoke = (url: string) =>
      void client.science.analysis.closeMedia.mutate({ url }).catch(console.error)
    client.science.experiments.openRunMedia
      .mutate({ projectId, relPath, defaultResultsFolder, id, run, name })
      .then(
        ({ url }) => {
          if (!live) {
            revoke(url)
            return
          }
          grant = url
          setUrl(url)
        },
        (error: Error) => {
          if (live) setMessage(error.message)
        },
      )
    return () => {
      live = false
      if (grant) revoke(grant)
    }
  }, [client, projectId, relPath, defaultResultsFolder, id, run, name])
  if (message || page.error) return <p role="alert">{message || page.error}</p>
  if (!page.url) return <p>{t("Loading preview…")}</p>
  const onError = () => setMessage(t("Could not display this file. Check the format or codec."))
  return video ? (
    <video
      data-testid="experiment-media-preview"
      src={page.url}
      aria-label={name}
      loop
      controls
      muted
      playsInline
      onError={onError}
      className="max-h-[48vh] max-w-full"
    />
  ) : (
    <img
      data-testid="experiment-media-preview"
      src={page.url}
      alt={name}
      onError={onError}
      className="max-h-[48vh] max-w-full object-contain"
    />
  )
}

/** Preserve scroll position while reading an earlier log line. */
function Output({ text }: { text: string }) {
  const box = useRef<HTMLPreElement>(null)
  const follow = useRef(true)
  useEffect(() => {
    if (text && follow.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [text])
  return (
    <pre
      ref={box}
      data-testid="experiment-run-logs"
      className="max-h-64 select-text overflow-auto rounded-md border border-border bg-muted/30 p-3 font-mono text-xs leading-relaxed"
      onScroll={({ currentTarget: el }) => {
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 16
      }}
    >
      {text}
    </pre>
  )
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString()
}

/** Match Analysis chart dimensions and show the sample times when inspecting history. */
function History({ points }: { points: { at: number; use: number; memory: number }[] }) {
  const { width, ref } = useMeasuredWidth()
  const t = useTranslate()
  const tick = { fontSize: 10, fill: "var(--muted-foreground)" }
  return (
    <div ref={ref} className="min-w-0">
      <LineChart
        data={points}
        width={width || 320}
        height={130}
        margin={{ top: 8, right: 28, bottom: 0, left: 0 }}
      >
        <CartesianGrid stroke="var(--border)" vertical={false} />
        <XAxis
          dataKey="at"
          tick={tick}
          minTickGap={32}
          tickFormatter={clock}
          tickLine={false}
          axisLine={false}
        />
        <YAxis
          domain={[0, 100]}
          width={36}
          tick={tick}
          tickLine={false}
          axisLine={false}
          unit="%"
        />
        <Tooltip
          isAnimationActive={false}
          labelFormatter={(at) => clock(Number(at))}
          contentStyle={{
            background: "var(--popover)",
            borderColor: "var(--border)",
            borderRadius: 6,
          }}
        />
        <Line
          dataKey="use"
          unit="%"
          name={t("Utilisation")}
          dot={false}
          stroke="var(--color-sky-500)"
          strokeWidth={2}
          isAnimationActive={false}
        />
        <Line
          dataKey="memory"
          unit="%"
          name={t("Memory")}
          dot={false}
          stroke="var(--color-violet-500)"
          strokeWidth={2}
          isAnimationActive={false}
        />
      </LineChart>
    </div>
  )
}

/** Keep slower machine sampling independent from logs and media. */
function Gpus({ input }: { input: Selection }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const gpu = useQuery(
    trpc.science.experiments.runGpus.queryOptions(input, { refetchInterval: 15000, retry: false }),
  )
  const samples = gpu.data?.samples ?? []
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className={label}>{t("GPU usage")}</h3>
      {gpu.error && <p role="alert">{gpu.error.message}</p>}
      {!samples.length && !gpu.error && (
        <p className="text-muted-foreground">
          {gpu.isPending
            ? t("Checking GPU usage…")
            : gpu.data?.active
              ? t("No NVIDIA GPU data available.")
              : t("No GPU samples for this run.")}
        </p>
      )}
      {samples.length > 0 && (
        <p className="text-muted-foreground">
          {t("Machine usage sampled while this tab is open.")}
        </p>
      )}
      {samples.at(-1)?.gpus.map((card) => {
        const points = samples.flatMap(({ at, gpus }) => {
          const gpu = gpus.find((g) => g.index === card.index)
          return gpu
            ? [
                {
                  at,
                  use: gpu.utilization,
                  memory: Math.round((100 * gpu.memUsed) / Math.max(1, gpu.memTotal)),
                },
              ]
            : []
        })
        return (
          <div key={card.index} className="min-w-0 rounded-md border border-border p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-medium">
                {card.index} · {card.name}
              </span>
              <span className="text-muted-foreground tabular-nums">
                {clock(points.at(-1)?.at ?? 0)}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
              <span>
                <span className="text-sky-500">●</span> {t("Utilisation")} {card.utilization}%
              </span>
              <span>
                <span className="text-violet-500">●</span> {t("Memory")} {card.memUsed} /{" "}
                {card.memTotal} MiB
              </span>
            </div>
            {points.length > 1 && <History points={points} />}
          </div>
        )
      })}
    </section>
  )
}

/** Inspect one run's images, videos and live output alongside machine telemetry. */
export function Media({ projectId, item }: { projectId: string; item: ExperimentItem }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const [choice, setChoice] = useState("")
  const [name, setName] = useState("")
  const run = item.runs.find((r) => r.name === choice)?.name ?? item.runs[0]?.name ?? ""
  const input = { ...usePanelInput(projectId), id: item.id, run }
  const opts = { enabled: !!run, refetchInterval: 5000, retry: false }
  const media = useQuery(trpc.science.experiments.media.queryOptions(input, opts))
  const logs = useQuery(
    trpc.science.experiments.inspect.queryOptions({ ...input, kind: "Logs" }, opts),
  )
  const files = media.data?.files ?? []
  const current = files.find((f) => f.name === name) ?? files[0]
  if (!run) return <p className="text-muted-foreground">{t("No runs recorded yet.")}</p>
  return (
    <div className="flex min-w-0 flex-col gap-5 text-xs">
      <label className="flex min-w-0 items-center gap-2">
        {t("Run")}
        <select
          aria-label={t("Media run")}
          value={run}
          onChange={(e) => {
            setChoice(e.target.value)
            setName("")
          }}
          className={select}
        >
          {item.runs.map((r) => (
            <option key={r.name}>{r.name}</option>
          ))}
        </select>
      </label>
      <section className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className={label}>{t("Images and videos")}</h3>
          {current && (
            <select
              className={select}
              aria-label={t("Media file")}
              value={current.name}
              onChange={(e) => setName(e.target.value)}
            >
              {files.map((file) => (
                <option key={file.name}>{file.name}</option>
              ))}
            </select>
          )}
        </div>
        {media.error ? (
          <p role="alert">{media.error.message}</p>
        ) : current ? (
          <div className="flex min-h-24 items-center justify-center overflow-hidden rounded-md border border-border bg-muted/20">
            <Preview
              key={JSON.stringify([
                projectId,
                item.id,
                run,
                current.name,
                current.video ? 0 : current.mtime,
              ])}
              input={input}
              name={current.name}
              video={current.video}
            />
          </div>
        ) : (
          <p className="text-muted-foreground">
            {media.isPending ? t("Loading…") : t("No images or videos found in this run.")}
          </p>
        )}
        {media.data?.truncated && <p>{t("Only the first matching files are shown.")}</p>}
      </section>
      <section className="flex min-w-0 flex-col gap-2">
        <h3 className={label}>{t("Logs and terminal output")}</h3>
        {logs.error ? (
          <p role="alert">{logs.error.message}</p>
        ) : (
          <Output key={run} text={logs.data ?? t("Loading…")} />
        )}
      </section>
      <Gpus input={input} />
    </div>
  )
}
