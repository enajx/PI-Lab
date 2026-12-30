import type { EditorSettings } from "@pi-lab/local-db/editor-settings"
import { Button } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Pencil } from "lucide-react"
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react"
import { createPortal } from "react-dom"
import { useTranslate } from "../../i18n/language"
import { useTRPC } from "../../trpc/react"
import { usePopupDismiss } from "../usePopupDismiss"

/** An action whose button runs a skill the user can choose. */
export type SkillLinkedAction = "plan-research" | "auto-research" | "report"

interface SkillAction {
  /** The editor setting that holds the skill's folder name. */
  setting: keyof Pick<EditorSettings, "planResearchSkill" | "autoResearchSkill" | "reportSkill">
  /** The button's name. */
  label: string
  title: string
  description: string
  /** Report always has a skill; the other two do nothing until one is linked. */
  required: boolean
}

/** The skill folder names the server accepts, besides an empty one. */
const SKILL_FOLDER_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/

const ACTIONS: Record<SkillLinkedAction, SkillAction> = {
  "plan-research": {
    setting: "planResearchSkill",
    label: "Plan research",
    title: "Plan research skill",
    description:
      "Skill the Plan research button runs: its folder name in the project or user skills folders. Empty means not linked.",
    required: false,
  },
  "auto-research": {
    setting: "autoResearchSkill",
    label: "Auto-research",
    title: "Auto-research skill",
    description:
      "Skill the Auto-research button starts an agent with: its folder name in the project or user skills folders. Empty means not linked.",
    required: false,
  },
  report: {
    setting: "reportSkill",
    label: "Report",
    title: "Report skill",
    description:
      "Skill the Report button in Analysis starts an agent with: its folder name in the project or user skills folders.",
    required: true,
  },
}

/**
 * The skill behind `action`'s button. Callers check `linked` before launching; when false they
 * call `chooseSkill()`, which opens the popup that names the skill. `buttonProps` give the button
 * its right-click menu with "Change skill…". `popups` holds the menu and the popup, and must be
 * rendered. While settings load, `linked` is true so the launch path reports any error itself.
 */
export function useSkillLink(action: SkillLinkedAction): {
  linked: boolean
  chooseSkill: () => void
  buttonProps: {
    onContextMenu: (event: MouseEvent<HTMLButtonElement>) => void
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
  }
  popups: ReactNode
} {
  const trpc = useTRPC()
  const settings = useQuery(trpc.settings.get.queryOptions())
  const [open, setOpen] = useState(false)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const chooseSkill = () => setOpen(true)
  return {
    linked: settings.data === undefined || Boolean(settings.data.editor?.[ACTIONS[action].setting]),
    chooseSkill,
    buttonProps: {
      onContextMenu: (event) => {
        event.preventDefault()
        event.stopPropagation()
        setMenu({ x: event.clientX, y: event.clientY })
      },
      onKeyDown: (event) => {
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return
        event.preventDefault()
        event.stopPropagation()
        const { left, bottom } = event.currentTarget.getBoundingClientRect()
        setMenu({ x: left, y: bottom })
      },
    },
    popups: (
      <>
        {menu ? (
          <SkillMenu position={menu} onClose={() => setMenu(null)} onChange={chooseSkill} />
        ) : null}
        {open ? <SkillLinkDialog action={ACTIONS[action]} onClose={() => setOpen(false)} /> : null}
      </>
    ),
  }
}

/** The button's right-click menu, at the pointer. Closes on a click outside or Escape. */
function SkillMenu({
  position,
  onClose,
  onChange,
}: {
  position: { x: number; y: number }
  onClose: () => void
  onChange: () => void
}) {
  const t = useTranslate()
  const menu = useRef<HTMLDivElement>(null)
  usePopupDismiss(true, [menu], onClose)
  useEffect(() => menu.current?.querySelector("button")?.focus(), [])
  return createPortal(
    <div
      ref={menu}
      role="menu"
      data-testid="skill-link-menu"
      className="fixed z-50 w-48 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-xl"
      style={{
        left: Math.max(0, Math.min(position.x, window.innerWidth - 200)),
        top: Math.max(0, Math.min(position.y, window.innerHeight - 56)),
      }}
    >
      <button
        type="button"
        role="menuitem"
        data-testid="skill-link-menu-change"
        onClick={() => {
          onClose()
          onChange()
        }}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors hover:bg-accent/60 focus-visible:bg-accent/60"
      >
        <Pencil className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 truncate">{t("Change skill…")}</span>
      </button>
    </div>,
    document.body,
  )
}

/**
 * Popup that names the skill of a button by its folder name and saves it, on the server the
 * button belongs to. Says so when no skill is linked yet. Closes once saved, and on Escape, a
 * backdrop click, or Close.
 */
function SkillLinkDialog({ action, onClose }: { action: SkillAction; onClose: () => void }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const settings = useQuery(trpc.settings.get.queryOptions())
  // The typed name, or null while it shows the saved one.
  const [draft, setDraft] = useState<string | null>(null)
  const update = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() })
        onClose()
      },
    }),
  )
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") onClose()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [onClose])
  const saved = settings.data?.editor?.[action.setting] ?? ""
  const typed = (draft ?? saved).trim()
  const invalid = typed !== "" && !SKILL_FOLDER_NAME.test(typed)
  const canSave =
    settings.data !== undefined &&
    typed !== saved &&
    !invalid &&
    !(action.required && typed === "") &&
    !update.isPending
  const error = invalid
    ? t("Use only letters, digits, dots, dashes and underscores, and do not start with a dot.")
    : (update.error ?? settings.error)?.message
  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: the backdrop is a click-to-dismiss surface; Escape (bound above) is the keyboard equivalent.
    // biome-ignore lint/a11y/useKeyWithClickEvents: backdrop dismissal mirrors Escape, which is already handled.
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label={t(action.title)}
        data-testid="skill-link-dialog"
        className="flex w-full max-w-[470px] flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-xl"
        onSubmit={(event) => {
          event.preventDefault()
          if (canSave) update.mutate({ [action.setting]: typed })
        }}
      >
        <div className="border-border border-b px-3 py-2">
          <h2 className="font-medium text-foreground text-sm">{t(action.title)}</h2>
        </div>
        <div className="flex flex-col gap-2 px-3 py-3">
          {settings.data && saved === "" ? (
            <p className="text-foreground text-sm">
              {t("{label} is not linked to a skill yet.").replace("{label}", t(action.label))}
            </p>
          ) : null}
          <p className="text-muted-foreground text-xs">{t(action.description)}</p>
          <input
            // biome-ignore lint/a11y/noAutofocus: the popup opens only to fill in this field.
            autoFocus
            type="text"
            data-testid="skill-link-input"
            aria-label={t(action.title)}
            value={draft ?? saved}
            maxLength={128}
            placeholder={action.required ? undefined : t("Not linked")}
            disabled={settings.data === undefined}
            onChange={(event) => setDraft(event.target.value)}
            className="w-full rounded-md border border-border bg-background px-2 py-1.5 font-mono text-foreground text-xs outline-none focus-visible:border-ring"
          />
          {error ? (
            <p
              role="alert"
              data-testid="skill-link-error"
              className="cursor-text select-text whitespace-pre-wrap break-words text-destructive text-xs"
            >
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 border-border border-t px-3 py-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t("Close")}
          </Button>
          <Button type="submit" size="sm" data-testid="skill-link-save" disabled={!canSave}>
            {t("Save")}
          </Button>
        </div>
      </form>
    </div>,
    document.body,
  )
}
