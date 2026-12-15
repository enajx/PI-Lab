import {
  DEFAULT_EDITOR_SETTINGS,
  type ReviewApprover,
  type ReviewParts,
} from "@pi-lab/local-db/editor-settings"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTRPC } from "../../../../trpc/react"
import { SelectField, SettingsSection, ToggleField } from "./SettingsControls"

/** The choices of who approves agent work, in the order Settings lists them. */
const APPROVER_OPTIONS: { value: ReviewApprover; label: string }[] = [
  { value: "user", label: "You" },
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
        description="When an agent started on a task ends its turn as Done, the task waits for this review. With no one, the task stays as it is."
        value={editor.reviewApprover}
        options={APPROVER_OPTIONS}
        onChange={(value) => update.mutate({ reviewApprover: value as ReviewApprover })}
      />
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
        <p role="alert" className="cursor-text select-text px-4 py-3 text-destructive text-sm">
          {update.error.message}
        </p>
      ) : null}
    </SettingsSection>
  )
}
