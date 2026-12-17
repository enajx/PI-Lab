import {
  DEFAULT_EDITOR_SETTINGS,
  TASK_PRIORITY_LEVELS,
  type TaskPriorityFormat,
  type TaskPriorityLevel,
} from "@pi-lab/local-db/editor-settings"
import { Button, cn, Input } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Flag } from "lucide-react"
import { useState } from "react"
import { useTranslate } from "../../../../i18n/language"
import { useTRPC } from "../../../../trpc/react"
import { PRIORITY_COLOR, PRIORITY_LABEL } from "../../science/components/ScienceTasks/taskMeta"
import { SelectField, SettingsSection, ToggleField } from "./SettingsControls"

/** The priority format as typed: one written value and a comma-separated list per level. */
type PriorityDraft = Record<TaskPriorityLevel, { write: string; read: string }>

function toDraft(format: TaskPriorityFormat): PriorityDraft {
  const draft = {} as PriorityDraft
  for (const level of TASK_PRIORITY_LEVELS) {
    draft[level] = { write: format.write[level], read: format.read[level].join(", ") }
  }
  return draft
}

function fromDraft(draft: PriorityDraft): TaskPriorityFormat {
  const format: TaskPriorityFormat = {
    write: { urgent: "", high: "", medium: "", low: "" },
    read: { urgent: [], high: [], medium: [], low: [] },
  }
  for (const level of TASK_PRIORITY_LEVELS) {
    format.write[level] = draft[level].write.trim()
    format.read[level] = draft[level].read
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
  }
  return format
}

/**
 * Tasks settings: where a clicked task opens (the right panel or a pop-up), how
 * resources added to a task are written (a "Resources:" list or `#resource/`
 * tags), the folder, inside each project, where the TODO view copies attached files, the
 * priority format (which `#priority/` values are read as each of the four
 * levels, and which value PI Lab writes for each), and whether deleting a task
 * with sub-tasks asks first.
 */
export function TasksSection() {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const settings = useQuery(trpc.settings.get.queryOptions())
  const editor = settings.data?.editor ?? DEFAULT_EDITOR_SETTINGS
  const [folder, setFolder] = useState<string | null>(null)
  const [priority, setPriority] = useState<PriorityDraft | null>(null)
  const update = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: () => {
        setFolder(null)
        setPriority(null)
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() })
      },
    }),
  )
  const shownPriority = priority ?? toDraft(editor.taskPriorityFormat)

  return (
    <SettingsSection
      testId="settings-section-tasks"
      title="Tasks"
      description="Choose where tasks open, where files attached to a task go and how task priorities are written."
    >
      <SelectField
        testId="settings-task-view-mode"
        label="Open tasks in"
        description="Where a task opens when you click it in the list or board. The button in the task view switches it too."
        value={editor.taskViewMode}
        options={[
          { value: "panel", label: "Side panel" },
          { value: "popup", label: "Pop-up" },
        ]}
        onChange={(next) => update.mutate({ taskViewMode: next === "popup" ? "popup" : "panel" })}
      />
      <SelectField
        testId="settings-task-resource-style"
        label="Resources are written as"
        description="How a document, link or file added to a task is written in the TODO Markdown. PI Lab reads both."
        value={editor.taskResourceStyle}
        options={[
          { value: "list", label: "A Resources: list in the details" },
          { value: "tag", label: "#resource/ tags on the task line" },
        ]}
        onChange={(next) => update.mutate({ taskResourceStyle: next === "tag" ? "tag" : "list" })}
      />
      <div className="flex flex-col gap-2 px-4 py-3 text-sm">
        <span>{t("Attachments folder")}</span>
        <p className="text-muted-foreground text-xs">
          {t(
            "Files added to a task in the TODO view are copied to this folder inside the project and linked in the task.",
          )}
        </p>
        <div className="flex items-center gap-2">
          <Input
            data-testid="settings-task-attachments-folder"
            aria-label={t("Attachments folder")}
            className="font-mono text-xs"
            value={folder ?? editor.taskAttachmentsFolder}
            onChange={(event) => setFolder(event.target.value)}
          />
          <Button
            variant="outline"
            size="sm"
            disabled={folder === null || folder.trim() === "" || update.isPending}
            onClick={() => {
              if (folder !== null) update.mutate({ taskAttachmentsFolder: folder.trim() })
            }}
          >
            {t("Save")}
          </Button>
        </div>
      </div>
      <div className="flex flex-col gap-2 px-4 py-3 text-sm">
        <span>{t("Priority format")}</span>
        <p className="text-muted-foreground text-xs">
          {t(
            "PI Lab shows four priority levels. A #priority/ value is read as a level when it matches the written value or one of the other values, ignoring case. Other values are shown as plain text.",
          )}
        </p>
        <div className="grid grid-cols-[7rem_1fr_2fr] items-center gap-2 text-xs">
          <span className="text-muted-foreground">{t("Level")}</span>
          <span className="text-muted-foreground">{t("Written as")}</span>
          <span className="text-muted-foreground">{t("Also read as")}</span>
          {TASK_PRIORITY_LEVELS.map((level) => (
            <PriorityRow
              key={level}
              level={level}
              value={shownPriority[level]}
              onChange={(next) => setPriority({ ...shownPriority, [level]: next })}
            />
          ))}
        </div>
        <div className="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            disabled={priority === null || update.isPending}
            onClick={() => {
              if (priority !== null) update.mutate({ taskPriorityFormat: fromDraft(priority) })
            }}
          >
            {t("Save")}
          </Button>
        </div>
      </div>
      <ToggleField
        testId="settings-task-confirm-subtask-delete"
        label="Confirm before deleting a task with sub-tasks"
        description="Ask before deleting a task together with its sub-tasks."
        checked={editor.confirmSubtaskDelete}
        disabled={update.isPending}
        onChange={(value) => update.mutate({ confirmSubtaskDelete: value })}
      />
      {update.error ? (
        <p role="alert" className="cursor-text select-text px-4 py-3 text-destructive text-sm">
          {update.error.message}
        </p>
      ) : null}
    </SettingsSection>
  )
}

function PriorityRow({
  level,
  value,
  onChange,
}: {
  level: TaskPriorityLevel
  value: { write: string; read: string }
  onChange: (value: { write: string; read: string }) => void
}) {
  const t = useTranslate()
  const name = t(PRIORITY_LABEL[level])
  return (
    <>
      <span className="flex items-center gap-1.5">
        <Flag aria-hidden className={cn("size-3.5", PRIORITY_COLOR[level])} />
        {name}
      </span>
      <Input
        aria-label={`${name}: ${t("Written as")}`}
        className="h-8 font-mono text-xs"
        value={value.write}
        onChange={(event) => onChange({ ...value, write: event.target.value })}
      />
      <Input
        aria-label={`${name}: ${t("Also read as")}`}
        className="h-8 font-mono text-xs"
        value={value.read}
        onChange={(event) => onChange({ ...value, read: event.target.value })}
      />
    </>
  )
}
