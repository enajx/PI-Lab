import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowUp, LineChart, MessagesSquare } from "lucide-react"
import { useState } from "react"
import type { ExperimentItem } from "../../../shared/experimentPanel"
import { useTranslate } from "../../i18n/language"
import { useTRPC } from "../../trpc/react"
import type { RouterOutputs } from "../../trpc/types"
import { usePanelInput } from "./panelInput"
import { ReportChart } from "./ReportChart"

type Answer = RouterOutputs["science"]["experiments"]["askExperiment"]
type Turn = { id: string; question: string; reply: Answer }

/** Keep a chart tied to the measurements the agent saw, even as live runs advance. */
function Reply({ id, turn }: { id: string; turn: Turn }) {
  const t = useTranslate()
  const { question, reply } = turn
  const { chart, metric, stat, evidence } = reply
  return (
    <article className="space-y-3 border-b border-border py-4 [overflow-wrap:anywhere]">
      <p className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-xl bg-muted px-3 py-2">
        {question}
      </p>
      <p data-testid="experiment-answer" className="whitespace-pre-wrap leading-relaxed">
        {reply.answer}
      </p>
      {chart && metric && (
        <figure
          data-testid="experiment-answer-chart"
          className="rounded-lg border border-border p-3"
        >
          <figcaption className="mb-2 font-medium">
            {metric}
            {chart === "bar" && ` · ${stat}`}
          </figcaption>
          <ReportChart
            items={[
              {
                id,
                runs: evidence.map((row) => ({
                  name: row.name,
                  metrics: [
                    {
                      name: metric,
                      steps: row.steps,
                      hasNaN: row.hasNaN && stat === "last",
                      values: chart === "line" ? row.values : row.value === null ? [] : [row.value],
                    },
                  ],
                })),
              },
            ]}
            figure={{
              kind: chart === "line" ? "curve" : "bar",
              metric,
              stat,
              title: metric,
              text: "",
              width: 3,
            }}
          />
        </figure>
      )}
      <details open={!chart} className="text-xs">
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
          {t("Evidence")} · {reply.agentId} · {reply.included}/{reply.total} {t("runs in context")}
        </summary>
        <div className="mt-2 max-h-48 overflow-auto rounded-md border border-border">
          <table className="w-full text-left">
            <thead className="sticky top-0 bg-muted">
              <tr>
                <th className="px-3 py-1.5 font-medium">{t("Run")}</th>
                <th className="px-3 font-medium">{t("Status")}</th>
                {metric && (
                  <th className="px-3 text-right font-medium">
                    {metric} · {stat}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {evidence.map((row) => (
                <tr key={row.name} className="border-t border-border">
                  <td className="px-3 py-1.5">{row.name}</td>
                  <td className="px-3">{row.status || "—"}</td>
                  {metric && (
                    <td className="px-3 text-right font-mono tabular-nums">
                      {row.value ?? (row.hasNaN && stat === "last" ? "NaN" : "—")}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      {reply.warnings.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("Some records could not be read.")} {reply.warnings[0]}
        </p>
      )}
    </article>
  )
}

/** Keep recent turns in this app session only, scoped to the selected project and experiment. */
export function ExperimentAssistant({
  projectId,
  item,
}: {
  projectId: string
  item: ExperimentItem
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const client = useQueryClient()
  const input = usePanelInput(projectId)
  const [question, setQuestion] = useState("")
  const queryKey = ["experiment-conversation", projectId, item.id]
  const { data: turns = [] } = useQuery<Turn[]>({ queryKey, enabled: false })
  const ask = useMutation(
    trpc.science.experiments.askExperiment.mutationOptions({
      onSuccess: (reply, variables) => {
        client.setQueryData<Turn[]>(
          ["experiment-conversation", variables.projectId, variables.id],
          (previous) =>
            [
              { id: crypto.randomUUID(), question: variables.question, reply },
              ...(previous ?? []),
            ].slice(0, 12),
        )
        setQuestion("")
      },
    }),
  )
  const metric = item.runs[0]?.metrics[0]?.name
  return (
    <div className="mx-auto w-full max-w-3xl space-y-3 p-4 text-sm">
      <header className="flex items-center gap-2">
        <MessagesSquare aria-hidden className="size-4 text-muted-foreground" />
        <h3 className="font-medium">{t("Ask about this experiment")}</h3>
        {turns.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto"
            disabled={ask.isPending}
            onClick={() => {
              client.setQueryData(queryKey, [])
              ask.reset()
            }}
          >
            {t("Clear conversation")}
          </Button>
        )}
      </header>
      <p className="text-xs text-muted-foreground">
        {t(
          "Your project agent receives your question, recent turns and sampled summaries of up to 40 recent runs, including run names, status, numeric parameters and metrics.",
        )}
      </p>
      <form
        className="flex items-end gap-2 rounded-lg border border-border bg-background p-2 focus-within:ring-1 focus-within:ring-ring"
        onSubmit={(event) => {
          event.preventDefault()
          if (!question.trim() || ask.isPending) return
          ask.mutate({
            ...input,
            id: item.id,
            question: question.trim(),
            history: turns
              .slice(0, 4)
              .reverse()
              .map((turn) => ({ question: turn.question, answer: turn.reply.answer })),
          })
        }}
      >
        <textarea
          aria-label={t("Ask about this experiment")}
          placeholder={t("Compare runs, explain a trend or ask for a chart…")}
          className="min-w-0 flex-1 resize-y bg-transparent px-1 py-1 outline-none"
          rows={2}
          maxLength={2000}
          value={question}
          disabled={ask.isPending}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <Button size="sm" type="submit" disabled={!question.trim() || ask.isPending}>
          <ArrowUp aria-hidden className="size-3.5" />
          {ask.isPending ? t("Asking…") : t("Ask")}
        </Button>
      </form>
      {metric && !question && !turns.length && (
        <Button
          size="sm"
          variant="outline"
          type="button"
          className="max-w-full"
          onClick={() => setQuestion(`${t("Plot this metric across runs")}: ${metric}`)}
        >
          <LineChart aria-hidden className="size-3.5" />
          <span className="truncate">
            {t("Plot")} {metric}
          </span>
        </Button>
      )}
      {ask.isError && (
        <p className="text-sm text-destructive" role="alert">
          {ask.error.message}
        </p>
      )}
      {turns.map((turn) => (
        <Reply key={turn.id} turn={turn} id={item.id} />
      ))}
    </div>
  )
}
