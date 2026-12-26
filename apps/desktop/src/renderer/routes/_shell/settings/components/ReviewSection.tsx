import {
  DEFAULT_EDITOR_SETTINGS,
  type ReviewApprover,
  type ReviewParts,
} from "@pi-lab/local-db/editor-settings"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { WindowNotice } from "../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../trpc/react"
import { SelectField, SettingsSection, ToggleField } from "./SettingsControls"

/** The choices of who approves agent work, in the order Settings lists them. */
const APPROVER_OPTIONS: { value: ReviewApprover; label: string }[] = [
  { value: "user", label: "You" },
  { value: "agent", label: "The agent that did the work" },
  { value: "other-agent", label: "Another agent" },
  { value: "none", label: "No one (no review)" },
]

/** The review parts, in the order a review shows them. */
const PART_ROWS: { id: keyof ReviewParts; label: string; description: string }[] = [
  {
    id: "summary",
    label: "The agent's summary",
    description: "The agent's last message, read from its transcript.",
  },
  {
    id: "code",
    label: "Code changes",
    description: "The files the agent's session changed since it started, with the full diff.",
  },
  {
    id: "artefacts",
    label: "Artefacts",
    description: "New or changed images, PDFs, HTML pages and reports.",
  },
]

/**
 * Review settings: who approves agent work on a task before the task is done
 * (unless no one does, a task whose agent session ends its turn as Done then
 * waits for review), and which parts a review shows open.
 */
export function ReviewSection() {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const settings = useQuery(trpc.settings.get.queryOptions())
  const editor = settings.data?.editor ?? DEFAULT_EDITOR_SETTINGS
  // Gemini runs only interactively, so it cannot review.
  const oneShotAgents = (useQuery(trpc.agents.list.queryOptions()).data ?? []).filter(
    (agent) => agent.oneShot,
  )
  const update = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() })
      },
    }),
  )
  return (
    <SettingsSection
      testId="settings-section-review"
      title="Review"
      description="Choose who approves an agent's work on a task before the task is done, and what a review shows."
    >
      <SelectField
        testId="settings-review-approver"
        label="Who approves agent work"
        description="When an agent started on a task ends its turn as Done, the task waits for this review. The agent that did the work is asked to check its work against the item; another agent reads the item, the diff and the summary. Either approves or sends the work back with a note, and you can always overrule it in the review. With no one, the task stays as it is."
        value={editor.reviewApprover}
        options={APPROVER_OPTIONS}
        onChange={(value) => update.mutate({ reviewApprover: value as ReviewApprover })}
      />
      {editor.reviewApprover === "other-agent" ? (
        <SelectField
          testId="settings-review-agent"
          label="Reviewer agent"
          description="The agent that reviews, in a one-shot run in the checkout of the work."
          value={editor.reviewerAgentId}
          options={[
            { value: "", label: "Your default agent" },
            ...oneShotAgents.map((agent) => ({ value: agent.id, label: agent.label })),
          ]}
          onChange={(value) => update.mutate({ reviewerAgentId: value })}
        />
      ) : null}
      {PART_ROWS.map((row) => (
        <ToggleField
          key={row.id}
          testId={`settings-review-part-${row.id}`}
          label={row.label}
          description={row.description}
          checked={editor.reviewParts[row.id]}
          disabled={update.isPending}
          onChange={(value) =>
            update.mutate({ reviewParts: { ...editor.reviewParts, [row.id]: value } })
          }
        />
      ))}
      {update.error ? (
        <WindowNotice
          key={update.submittedAt}
          role="alert"
          testId="settings-review-section-error"
          message={update.error.message}
        />
      ) : null}
    </SettingsSection>
  )
}
