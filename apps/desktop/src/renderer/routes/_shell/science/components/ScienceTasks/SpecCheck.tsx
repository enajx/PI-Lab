import { Button, cn } from "@pi-lab/ui"
import { CircleCheck, CircleHelp, CircleX, LoaderCircle } from "lucide-react"
import { useState } from "react"
import { useTranslate } from "../../../../../i18n/language"
import { LookMark } from "../../../../../visualLook/LookMark"

/**
 * The spec check of a TODO item (`science.tasks.checkSpec`): ready to hand off
 * to an autonomous agent, needs input (with questions), being checked, or the
 * check failed (with why).
 */
export interface TaskCheck {
  state: "checking" | "ready" | "needs-input" | "failed"
  questions: string[]
  error: string | null
  checkedAt: number
}

/** A question of the check and the user's answer. */
export interface SpecAnswer {
  question: string
  answer: string
}

/** The details with the answered questions added as "Question: …" / "Answer: …" lines. */
export function withAnswers(details: string, answers: SpecAnswer[]): string {
  const lines = answers
    .filter((entry) => entry.answer.trim())
    .flatMap((entry) => [`Question: ${entry.question}`, `Answer: ${entry.answer.trim()}`])
    .join("\n")
  if (!lines) return details
  return details.trim() ? `${details.replace(/\n+$/, "")}\n${lines}` : lines
}

const MARK_LABEL: Record<TaskCheck["state"], string> = {
  checking: "Checking the spec",
  ready: "Ready to hand off",
  "needs-input": "Needs input",
  failed: "Spec check failed",
}

/** The small ready / needs input mark of a card or list row; nothing when not checked. */
export function SpecCheckMark({ check }: { check: TaskCheck | null }) {
  const t = useTranslate()
  if (!check) return null
  const label = t(MARK_LABEL[check.state])
  const Icon =
    check.state === "ready"
      ? CircleCheck
      : check.state === "needs-input"
        ? CircleHelp
        : check.state === "failed"
          ? CircleX
          : LoaderCircle
  return (
    <span
      role="img"
      data-testid="task-spec-mark"
      data-state={check.state}
      aria-label={label}
      title={check.state === "failed" && check.error ? `${label}: ${check.error}` : label}
      className={cn(
        "inline-flex shrink-0",
        check.state === "ready" && "text-green-600",
        check.state === "needs-input" && "text-amber-500",
        check.state === "failed" && "text-destructive",
        check.state === "checking" && "text-muted-foreground",
      )}
    >
      {check.state === "checking" ? (
        <LookMark kind="busy" className="size-3.5">
          <Icon className="size-3.5 animate-spin" aria-hidden />
        </LookMark>
      ) : (
        <Icon className="size-3.5" aria-hidden />
      )}
    </span>
  )
}

/**
 * The check's questions with an answer field each, and a button that adds the
 * answers to the item and checks again.
 */
export function SpecQuestions({
  questions,
  submitLabel,
  busy,
  onSubmit,
}: {
  questions: string[]
  submitLabel: string
  busy: boolean
  onSubmit: (answers: SpecAnswer[]) => Promise<void>
}) {
  const t = useTranslate()
  const [answers, setAnswers] = useState<Record<number, string>>({})
  const filled = questions.some((_, index) => (answers[index] ?? "").trim())
  return (
    <form
      data-testid="spec-questions"
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        void onSubmit(
          questions.map((question, index) => ({ question, answer: answers[index] ?? "" })),
        ).then(() => setAnswers({}))
      }}
    >
      {questions.map((question, index) => (
        <label key={question} className="flex flex-col gap-1 text-xs">
          <span>{question}</span>
          <textarea
            aria-label={question}
            rows={2}
            value={answers[index] ?? ""}
            onChange={(event) => setAnswers({ ...answers, [index]: event.target.value })}
            className="w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none"
          />
        </label>
      ))}
      <div>
        <Button type="submit" size="sm" disabled={busy || !filled}>
          {t(submitLabel)}
        </Button>
      </div>
    </form>
  )
}

/**
 * The spec check part of the TODO view: the verdict, Check (again), and for an
 * item that needs input its questions to answer. `pending` says that an
 * autonomous agent starts once the check passes.
 */
export function SpecCheckSection({
  check,
  checking,
  pending,
  onCheck,
  onAnswer,
}: {
  check: TaskCheck | null
  checking: boolean
  pending: boolean
  onCheck: () => void
  onAnswer: (answers: SpecAnswer[]) => Promise<void>
}) {
  const t = useTranslate()
  const shown: TaskCheck | null = checking
    ? { state: "checking", questions: [], error: null, checkedAt: 0 }
    : check
  return (
    <section
      data-testid="todo-spec-check"
      aria-label={t("Spec check")}
      className="mt-6 flex flex-col gap-2 rounded-md border border-border px-3 py-2.5"
    >
      <div className="flex items-center gap-2 text-sm">
        <SpecCheckMark check={shown} />
        <span data-testid="todo-spec-state" className="flex-1">
          {shown ? t(MARK_LABEL[shown.state]) : t("Not checked yet")}
        </span>
        <Button
          variant="outline"
          size="sm"
          className="h-7"
          disabled={checking || shown?.state === "checking"}
          data-feature-help={t(
            "Check with your default agent whether this item has a goal, a done check, a scope and its inputs, so an autonomous agent can build it.",
          )}
          onClick={onCheck}
        >
          {shown ? t("Check again") : t("Check")}
        </Button>
      </div>
      {pending ? (
        <p className="text-muted-foreground text-xs">
          {t("The autonomous agent starts once the check passes.")}
        </p>
      ) : null}
      {shown?.state === "failed" && shown.error ? (
        <p className="cursor-text select-text text-destructive text-xs">{shown.error}</p>
      ) : null}
      {shown?.state === "needs-input" ? (
        <SpecQuestions
          questions={shown.questions}
          submitLabel="Add answers and check again"
          busy={checking}
          onSubmit={onAnswer}
        />
      ) : null}
    </section>
  )
}
