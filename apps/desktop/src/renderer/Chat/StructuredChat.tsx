import { findModel, groupModels, modelAtEffort } from "@pi-lab/shared/agents/modelEffort"
import { ChevronDown, Gauge, ListChecks, ShieldCheck, Square, Target } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import type {
  Answer,
  Controls,
  Event,
  Goal,
  GoalCommand,
  Message,
  Prompt,
  Question,
} from "../../main/chat/structured/protocol"
import { modelLabel } from "../../shared/chatModels"
import { AgentIcon } from "../components/AgentIcon"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { Markdown } from "../routes/_shell/projects/components/RightSidebar/components/Markdown"
import { ChatDraft } from "./ChatDraft"

const button =
  "rounded-md border border-border bg-background px-2.5 py-1 text-foreground text-xs hover:bg-muted disabled:opacity-50"
const input =
  "min-w-0 rounded-md border border-border bg-background px-2 py-1 text-foreground text-sm"

/** Disable the submitting control until the server responds. Keep the draft visible on failure. */
function useRequest() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError("")
    void action()
      .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setBusy(false))
  }
  return {
    busy,
    run,
    error: error ? (
      <WindowNotice role="alert" testId="structured-request-error" message={error} />
    ) : null,
  }
}

export interface StructuredPromptProps {
  prompt: Prompt
  style: "cards" | "bar"
  onAnswer: (id: string, answer: Answer) => Promise<void>
}

/** Place a card in the history or a bar above the composer, as in ChatView. */
export function StructuredPrompt(props: StructuredPromptProps) {
  return <PromptForm key={props.prompt.id} {...props} />
}

/** Render a provider's choices with their own labels, sending only the original ids. */
function PromptForm({ prompt, style, onAnswer }: StructuredPromptProps) {
  const t = useTranslate()
  const { busy, error, run } = useRequest()
  const [sent, setSent] = useState(false)
  const [answers, setAnswers] = useState<Record<string, string[]>>({})
  const [feedback, setFeedback] = useState("")
  const cards = style === "cards"
  const canComment =
    prompt.kind === "plan" && prompt.options.some((o) => o.id === "keep" || o.id === "reject")
  const submit = (answer: Answer) =>
    run(async () => {
      await onAnswer(prompt.id, answer)
      setSent(true)
    })
  return (
    <fieldset
      disabled={busy || sent}
      data-testid={cards ? "chat-prompt-card" : "chat-prompt-bar"}
      data-prompt-kind={prompt.kind}
      className={
        cards
          ? "min-w-0 rounded-md border border-border bg-muted/30 p-3"
          : "max-h-64 min-w-0 overflow-auto border-border border-t bg-muted/30 px-4 py-2"
      }
    >
      {prompt.childConversationId && (
        <p className="text-muted-foreground text-xs wrap-anywhere">
          {t("Subagent")} · {prompt.childConversationId}
        </p>
      )}
      <p className="break-words font-medium text-foreground text-sm">{t(prompt.title)}</p>
      {prompt.detail &&
        (prompt.kind === "plan" ? (
          <div className="mt-2 max-h-64 overflow-y-auto">
            <Markdown content={prompt.detail} />
          </div>
        ) : (
          <pre className="mt-1 max-h-64 cursor-text select-text overflow-auto whitespace-pre-wrap font-mono text-muted-foreground text-xs">
            {prompt.detail}
          </pre>
        ))}
      {prompt.questions?.map((q) => (
        <QuestionField
          key={q.id}
          question={q}
          change={(values) => setAnswers((old) => ({ ...old, [q.id]: values }))}
        />
      ))}
      {canComment && (
        <input
          className={`${input} mt-2 w-full`}
          aria-label={t("Feedback")}
          placeholder={t("Feedback")}
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
        />
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {prompt.questions && (
          <button type="button" className={button} onClick={() => submit({ answers })}>
            {t("Send")}
          </button>
        )}
        {prompt.options.map(({ id, label, description }) => (
          <button
            key={id}
            type="button"
            title={description}
            className={button}
            disabled={canComment && id === "approve" && !!feedback.trim()}
            onClick={() =>
              submit({ choice: id, ...(canComment && feedback.trim() ? { feedback } : {}) })
            }
          >
            {t(label)}
          </button>
        ))}
      </div>
      {error}
    </fieldset>
  )
}

/** A free answer replaces a single choice, or joins the checked options. */
function QuestionField({
  question: q,
  change,
}: {
  question: Question
  change: (values: string[]) => void
}) {
  const t = useTranslate()
  const [selected, setSelected] = useState<string[]>([])
  const [text, setText] = useState("")
  const update = (ids: string[], value: string) => {
    setSelected(ids)
    setText(value)
    change(value.trim() ? [...ids, value] : ids)
  }
  return (
    <fieldset className="mt-3 flex min-w-0 flex-col gap-1 text-sm">
      <legend className="mb-1 font-medium">{q.text}</legend>
      {q.options.map((o) => (
        <label key={o.id} className="flex items-baseline gap-2">
          <input
            type={q.multiple ? "checkbox" : "radio"}
            checked={selected.includes(o.id)}
            onChange={(e) =>
              update(
                q.multiple
                  ? e.target.checked
                    ? [...selected, o.id]
                    : selected.filter((i) => i !== o.id)
                  : [o.id],
                q.multiple ? text : "",
              )
            }
          />
          <span>
            {o.label}
            {o.description && (
              <span className="ml-2 text-muted-foreground text-xs">{o.description}</span>
            )}
          </span>
        </label>
      ))}
      {q.freeText !== false && (
        <input
          className={input}
          aria-label={q.text}
          placeholder={q.options.length ? t("Other") : t("Your answer")}
          type={q.secret ? "password" : "text"}
          autoComplete="off"
          value={text}
          onChange={(e) => update(q.multiple ? selected : [], e.target.value)}
        />
      )}
    </fieldset>
  )
}

export interface StructuredComposerProps {
  agentId: string
  projectId?: string
  controls: Extract<Event, { type: "controls" }>
  queued: Message[]
  working: boolean
  disabled?: boolean
  onSend: (message: Message, delivery: "queue" | "steer") => Promise<void>
  onInterrupt: () => Promise<void>
  onConfigure: (changes: Controls) => Promise<void>
  goal?: Goal | null
  onGoal?: (command: GoalCommand) => Promise<void>
}

/** The server owns the queue. A retry of the same draft keeps its original message id. */
export function StructuredComposer({
  agentId,
  projectId,
  controls,
  queued,
  working,
  disabled,
  onSend,
  onInterrupt,
  onConfigure,
  goal,
  onGoal,
}: StructuredComposerProps) {
  const t = useTranslate()
  const { busy, run, error } = useRequest()
  const [text, setText] = useState("")
  const [preferredDelivery, setDelivery] = useState<"queue" | "steer">("queue")
  const [commandHeld, setCommandHeld] = useState(false)
  const delivery = commandHeld ? "steer" : preferredDelivery
  // Sending can move focus off the composer before Cmd is released.
  useEffect(() => {
    if (!commandHeld) return
    const release = () => setCommandHeld(false)
    const keyUp = (event: KeyboardEvent) => {
      if (!event.metaKey) release()
    }
    window.addEventListener("keyup", keyUp, true)
    window.addEventListener("blur", release)
    return () => {
      window.removeEventListener("keyup", keyUp, true)
      window.removeEventListener("blur", release)
    }
  }, [commandHeld])
  const stop = useRequest()
  const goalAction = useRequest()
  const draft = useRef<Message | null>(null)
  const [goalChosen, setGoalChosen] = useState(false)
  const [budget, setBudget] = useState("")
  const planning = controls.current.mode === "plan"
  const settingGoal = goalChosen && !!onGoal
  const setGoal = (command: (command: GoalCommand) => Promise<void>) =>
    run(async () => {
      // The agent cannot work towards a goal while it may only plan.
      if (planning) await onConfigure({ mode: "default" })
      await command({
        action: "set",
        objective: text.trim(),
        ...(budget ? { tokenBudget: Number(budget) } : {}),
      })
      setGoalChosen(false)
      setBudget("")
      setText("")
    })
  const send = (delivery: "steer" | "queue") => {
    if (!text.trim() || disabled) return
    if (settingGoal) {
      setGoal(onGoal)
      return
    }
    run(async () => {
      if (draft.current?.text !== text) draft.current = { id: crypto.randomUUID(), text }
      await onSend(draft.current, delivery)
      draft.current = null
      setText("")
    })
  }
  const models = groupModels(controls.models ?? [])
  const group = findModel(models, controls.current.model ?? "")
  const effort = group?.efforts.find(({ id }) => id === controls.current.model)?.level
  const menus = [
    ["model", "Model", models, null],
    ["effort", "Reasoning effort", group?.efforts.map((e) => ({ ...e, label: e.level })), Gauge],
    ["mode", "Mode", controls.modes, ListChecks],
    ["permission", "Permissions", controls.permissions, ShieldCheck],
  ] as const
  const current = {
    ...controls.current,
    model: group?.id ?? controls.current.model,
    effort: controls.current.model,
  }
  const configure = (key: keyof typeof current, value: string) => {
    if (key === "effort") return onConfigure({ model: value })
    const chosen = key === "model" && findModel(models, value)
    return onConfigure({ [key]: chosen ? modelAtEffort(chosen, effort ?? null) : value })
  }
  return (
    <fieldset
      disabled={disabled}
      onKeyDownCapture={(event) => setCommandHeld(event.metaKey)}
      className="mx-auto flex w-full min-w-0 max-w-xl flex-col gap-1.5 px-4 pt-1 pb-2"
    >
      {onGoal && goal && (
        <fieldset disabled={goalAction.busy}>
          <GoalPanel goal={goal} command={(command) => goalAction.run(() => onGoal(command))} />
        </fieldset>
      )}
      {queued.length > 0 && (
        <ol
          aria-label={t("Queued messages")}
          className="max-h-24 overflow-auto text-muted-foreground text-xs"
        >
          {queued.map((m) => (
            <li key={m.id} className="break-words whitespace-pre-wrap">
              {m.text}
            </li>
          ))}
        </ol>
      )}
      <ChatDraft
        projectId={projectId}
        text={text}
        setText={setText}
        disabled={!!disabled}
        busy={busy}
        delivery={working && !settingGoal ? delivery : undefined}
        goal={settingGoal}
        onSubmit={send}
      />
      <div className="flex flex-wrap items-center gap-1 text-muted-foreground text-xs empty:hidden">
        {menus.map(([key, label, items, Icon]) => {
          if (!items?.length) return null
          const withGoal = key === "mode" && onGoal
          const value = withGoal && goalChosen ? "goal" : (current[key] ?? "")
          return (
            <label
              key={key}
              className="relative flex min-w-0 max-w-full items-center rounded-lg hover:bg-muted hover:text-foreground focus-within:text-foreground"
            >
              {Icon ? (
                <Icon aria-hidden className="pointer-events-none absolute start-2 size-3.5" />
              ) : (
                <span className="pointer-events-none absolute start-2">
                  <AgentIcon id={agentId} />
                </span>
              )}
              <select
                className="field-sizing-content h-7 min-w-0 max-w-48 cursor-pointer appearance-none truncate rounded-lg bg-transparent ps-7 pe-6 disabled:opacity-50"
                aria-label={t(label)}
                disabled={busy}
                title={t(label)}
                value={value}
                onChange={(e) => {
                  const next = e.target.value
                  if (key === "mode") setGoalChosen(next === "goal")
                  if (next !== "goal" && next !== current[key]) run(() => configure(key, next))
                }}
              >
                {value !== "goal" && !items.some((i) => i.id === value) && (
                  <option disabled value={value}>
                    {key === "model" ? modelLabel(value) || t("Auto") : value || t(label)}
                  </option>
                )}
                {items.map((o) => (
                  <option
                    key={o.id}
                    value={o.id}
                    title={"description" in o ? o.description : undefined}
                  >
                    {key === "model"
                      ? modelLabel(o.label)
                      : key === "effort"
                        ? o.label
                        : t(o.label)}
                  </option>
                ))}
                {withGoal && (
                  <option
                    value="goal"
                    title={t("The agent works until the goal is met")}
                    // Leaving Plan during a turn would let that turn act before its plan is approved.
                    disabled={(goal && goal.status !== "complete") || (working && planning)}
                  >
                    {t("Goal")}
                  </option>
                )}
              </select>
              <ChevronDown aria-hidden className="pointer-events-none absolute end-1.5 size-3" />
            </label>
          )
        })}
        {settingGoal && agentId === "codex" && (
          <input
            className="h-7 w-28 rounded-lg border border-border bg-transparent px-2"
            type="number"
            min="1"
            step="1"
            max={Number.MAX_SAFE_INTEGER}
            aria-label={t("Token budget")}
            placeholder={t("Token budget")}
            title={t("Token budget")}
            disabled={busy}
            value={budget}
            onChange={(e) => setBudget(e.target.value)}
          />
        )}
        {working && (
          <div className="ms-auto flex flex-wrap items-center gap-1">
            <button
              type="button"
              className="flex h-7 items-center gap-1.5 rounded-lg px-2 hover:bg-muted hover:text-foreground disabled:opacity-50"
              disabled={stop.busy}
              onClick={() => stop.run(onInterrupt)}
            >
              <Square aria-hidden className="size-2.5 fill-current" />
              {t("Interrupt")}
            </button>
            {!settingGoal && (
              <label className="relative flex items-center rounded-lg hover:bg-muted hover:text-foreground focus-within:text-foreground">
                <select
                  className="field-sizing-content h-7 cursor-pointer appearance-none rounded-lg bg-transparent ps-2 pe-6 disabled:opacity-50"
                  aria-label={t("Message delivery")}
                  title={`${t("Steer")} (⌘Enter)`}
                  disabled={busy}
                  value={delivery}
                  onChange={(event) =>
                    setDelivery(event.target.value === "steer" ? "steer" : "queue")
                  }
                >
                  <option value="queue">{t("Queue")}</option>
                  <option value="steer">{t("Steer")}</option>
                </select>
                <ChevronDown aria-hidden className="pointer-events-none absolute end-1.5 size-3" />
              </label>
            )}
          </div>
        )}
      </div>
      {error}
      {stop.error}
      {goalAction.error}
    </fieldset>
  )
}

const goalStates: Record<string, string> = {
  usageLimited: "usage limit reached",
  budgetLimited: "token budget used",
}

/** The goal and its state, as the agent reports them. */
function GoalPanel({ goal, command }: { goal: Goal; command: (command: GoalCommand) => void }) {
  const t = useTranslate()
  const { tokensUsed, tokenBudget, timeUsedSeconds } = goal
  const details = [
    t(goalStates[goal.status] ?? goal.status),
    tokensUsed !== undefined &&
      `${tokensUsed}${tokenBudget ? `/${tokenBudget}` : ""} ${t("tokens")}`,
    timeUsedSeconds !== undefined && `${timeUsedSeconds}s`,
  ].filter(Boolean)
  return (
    <div
      data-testid="chat-goal"
      className="flex flex-wrap items-center gap-2 rounded-md bg-muted/30 p-2 text-xs"
    >
      <Target aria-label={t("Goal")} className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="max-h-24 min-w-0 flex-1 overflow-auto whitespace-pre-wrap wrap-anywhere">
        {goal.objective}
      </span>
      <span className="text-muted-foreground">{details.join(" · ")}</span>
      {goal.status === "active" && (
        <button type="button" className={button} onClick={() => command({ action: "pause" })}>
          {t("Pause")}
        </button>
      )}
      {["paused", "blocked", "usageLimited"].includes(goal.status) && (
        <button type="button" className={button} onClick={() => command({ action: "resume" })}>
          {t("Resume")}
        </button>
      )}
      <button type="button" className={button} onClick={() => command({ action: "clear" })}>
        {t("Clear")}
      </button>
    </div>
  )
}
