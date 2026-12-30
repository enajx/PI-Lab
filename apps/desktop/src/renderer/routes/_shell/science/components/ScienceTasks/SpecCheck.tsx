import { Button, cn } from "@pi-lab/ui"
import { ChevronRight, CircleCheck, CircleHelp, CircleX, LoaderCircle } from "lucide-react"
import { type ReactNode, useState } from "react"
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
      className="flex w-full flex-col gap-2"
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
            rows={1}
            value={answers[index] ?? ""}
            onChange={(event) => setAnswers({ ...answers, [index]: event.target.value })}
            className="field-sizing-content w-full resize-none rounded-md border border-border bg-background px-2 py-1 text-foreground outline-none"
          />
        </label>
      ))}
      <div>
        <Button
          type="submit"
          variant="outline"
          size="sm"
          className="h-7 px-2"
          disabled={busy || !filled}
        >
          {t(submitLabel)}
        </Button>
      </div>
    </form>
  )
}

/**
 * The spec check part of the TODO view, one quiet line: Check spec, or the
 * verdict with Check again. An item that needs input shows the number of
 * questions; the line opens them, and they are open while an autonomous agent
 * waits for the check to pass (`pending`).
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
  const checkButton = (
    <button
      type="button"
      data-feature-help={t(
        "Check with your default agent whether this item has a goal, a done check, a scope and its inputs, so an autonomous agent can build it.",
      )}
      onClick={onCheck}
      className={cn(
        "hover:text-foreground hover:underline",
        shown && "underline decoration-dotted",
      )}
    >
      {shown ? t("Check again") : t("Check spec")}
    </button>
  )
  const verdict = shown ? (
    <>
      <span className="mr-1.5 inline-flex align-text-bottom">
        <SpecCheckMark check={shown} />
      </span>
      <span data-testid="todo-spec-state">{t(MARK_LABEL[shown.state])}</span>
    </>
  ) : null
  return (
    <section
      data-testid="todo-spec-check"
      aria-label={t("Spec check")}
      className="mt-4 flex flex-col gap-1 text-muted-foreground text-xs"
    >
      {shown?.state === "needs-input" ? (
        <QuestionsLine verdict={verdict} count={shown.questions.length} pending={pending}>
          <SpecQuestions
            questions={shown.questions}
            submitLabel="Add answers and check again"
            busy={checking}
            onSubmit={onAnswer}
          />
          {checkButton}
        </QuestionsLine>
      ) : (
        <div>
          {verdict}
          {shown?.state === "failed" && shown.error ? (
            <>
              {": "}
              <span className="cursor-text select-text break-words text-destructive">
                {shown.error}
              </span>
            </>
          ) : null}
          {shown ? " " : null}
          {shown?.state === "checking" ? null : checkButton}
        </div>
      )}
      {pending ? <p>{t("The autonomous agent starts once the check passes.")}</p> : null}
    </section>
  )
}

/** "Needs input" with the number of questions; a click opens or closes them. */
function QuestionsLine({
  verdict,
  count,
  pending,
  children,
}: {
  verdict: ReactNode
  count: number
  pending: boolean
  children: ReactNode
}) {
  const t = useTranslate()
  // Null until the user opens or closes it.
  const [open, setOpen] = useState<boolean | null>(null)
  return (
    <details
      open={open ?? pending}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group/questions"
    >
      <summary className="flex w-fit cursor-pointer list-none items-center hover:text-foreground">
        {verdict}
        <span className="ml-1">
          {"· "}
          {count === 1 ? t("1 question") : t("{count} questions").replace("{count}", String(count))}
        </span>
        <ChevronRight
          className="ml-1 size-3 transition-transform group-open/questions:rotate-90"
          aria-hidden
        />
      </summary>
      <div className="mt-2 flex flex-col items-start gap-2">{children}</div>
    </details>
  )
}
