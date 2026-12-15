import { DEFAULT_EDITOR_SETTINGS, type ReviewParts } from "@pi-lab/local-db/editor-settings"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTRPC } from "../../../../trpc/react"
import { SettingsSection, ToggleField } from "./SettingsControls"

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
 * Review settings: whether agent work on a task needs approval before the task
 * is done (a task whose agent session ends its turn as Done then waits for
 * review), and which parts a review shows open.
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
      description="Choose whether an agent's work on a task needs your approval before the task is done, and what a review shows."
    >
      <ToggleField
        testId="settings-review-required"
        label="Agent work needs approval before an item is done"
        description="When an agent started on a task ends its turn as Done, the task waits for your review instead."
        checked={editor.reviewRequired}
        disabled={update.isPending}
        onChange={(value) => update.mutate({ reviewRequired: value })}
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
