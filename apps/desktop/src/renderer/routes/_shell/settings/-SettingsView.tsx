import { Button, cn } from "@pi-lab/ui"
import { useNavigate, useSearch } from "@tanstack/react-router"
import { ArrowLeft } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import { useTranslate } from "../../../i18n/language"
import { useSidebarFeatureHelp } from "../../../preferences/preferences"
import { readSettingsReturnRoute } from "../-settingsReturnRoute"
import type { SettingsSearch, SettingsSectionId } from "../-settingsSearch"
import { FeatureHelpPanel } from "../components/Sidebar"
import { TitleBarSystemControls } from "../titleBar"
import { DictationSection } from "./components/DictationSection"
import { DocumentToolsSection } from "./components/DocumentToolsSection"
import { LatexSection } from "./components/LatexSection"
import { MachinesSection } from "./components/MachinesSection"
import { NotesSection } from "./components/NotesSection"
import { ProjectTemplateSection } from "./components/ProjectTemplateSection"
import { QuickEditorSection } from "./components/QuickEditorSection"
import { ReviewSection } from "./components/ReviewSection"
import {
  AgentsSection,
  AppearanceSection,
  CaffeineSection,
  DashboardSection,
  EditorSection,
  ExperimentalSection,
  ExperimentsSection,
  GeneralSection,
  LibrarySection,
  NotificationsSection,
  ProjectHoverSettingsSection,
  ProjectViewSection,
  SectionsSection,
  ShortcutsSection,
  TerminalSection,
} from "./components/SettingsSections"
import { TasksSection } from "./components/TasksSection"
import { TriggersSection } from "./components/TriggersSection"

/**
 * Settings (plan "Settings panel, project-view rework"). A local-only preferences
 * surface reachable from the sidebar gear and ⌘, — a left section nav plus a
 * scrollable content column.
 * Back-end-affecting settings (editor, worktree/quit policy) round-trip through
 * the `settings` router; pure-UI prefs (theme, code-changes panel, experimental,
 * shortcuts) live in localStorage (see `preferences`/`shortcuts`).
 *
 * Settings is full-screen (the shell hides the sidebar on this route). It mirrors the
 * main view's surfaces: the left section nav uses `bg-sidebar` (the same grey as the
 * app's left sidebar) while the content column stays `bg-background` (white in light),
 * rather than tinting the whole panel. Escape and the header Back control return to
 * the view that opened Settings. The header has left padding so the macOS
 * traffic lights don't overlap the title or Back button.
 */
const SECTIONS = [
  {
    id: "general",
    label: "General",
    description: "Configure updates, background behavior, and login settings.",
    render: () => <GeneralSection />,
  },
  {
    id: "appearance",
    label: "Appearance",
    description: "Choose PI Lab's color theme and visual appearance.",
    render: () => <AppearanceSection />,
  },
  {
    id: "editor",
    label: "Editor",
    description: "Configure saving, keybindings, diagnostics, formatting, and editor themes.",
    render: () => <EditorSection />,
  },
  {
    id: "latex",
    label: "LaTeX",
    description: "Choose the LaTeX compiler for all projects and install PDFLaTeX.",
    render: () => <LatexSection />,
  },
  {
    id: "dictation",
    label: "Dictation",
    description: "Install local speech models and choose what happens with dictated text.",
    render: () => <DictationSection />,
  },
  {
    id: "document-tools",
    label: "Document tools",
    description: "Find or install Quarto and MyST for the Render button.",
    render: () => <DocumentToolsSection />,
  },
  {
    id: "notes",
    label: "Notes",
    description: "Choose the default notes folder for Notes mode.",
    render: () => <NotesSection />,
  },
  {
    id: "tasks",
    label: "Tasks",
    description:
      "Choose where tasks open, the attachments folder, the priority format, and whether deleting a task with sub-tasks asks first.",
    render: () => <TasksSection />,
  },
  {
    id: "review",
    label: "Review",
    description:
      "Choose who approves agent work on a task before the task is done, and what a review shows by default.",
    render: () => <ReviewSection />,
  },
  {
    id: "quick-editor",
    label: "Quick Editor",
    description: "Choose how files open in Quick Editor.",
    render: () => <QuickEditorSection />,
  },
  {
    id: "agents",
    label: "Agents & worktrees",
    description: "Choose defaults for launching agents and isolating their Git work.",
    render: () => <AgentsSection />,
  },
  {
    id: "terminal",
    label: "Terminal",
    description: "Choose how typed characters show on slow connections.",
    render: () => <TerminalSection />,
  },
  {
    id: "triggers",
    label: "Triggers",
    description: "Choose which sources can start routines.",
    render: () => <TriggersSection />,
  },
  {
    id: "notifications",
    label: "Notifications",
    description: "Choose native banners and sounds for agent and routine events.",
    render: () => <NotificationsSection />,
  },
  {
    id: "caffeine",
    label: "Caffeine",
    description: "Prevent the computer from sleeping.",
    render: () => <CaffeineSection />,
  },
  {
    id: "project-template",
    label: "Project template",
    description: "Edit the starter files copied into newly created projects.",
    render: () => <ProjectTemplateSection />,
  },
  {
    id: "library",
    label: "Library",
    description: "Connect Zotero or a local PDF folder as the research library.",
    render: () => <LibrarySection />,
  },
  {
    id: "dashboard",
    label: "Dashboard",
    description: "Choose project card buttons and what appears on project hover.",
    render: () => (
      <div className="space-y-6">
        <DashboardSection />
        <ProjectHoverSettingsSection />
      </div>
    ),
  },
  {
    id: "project-view",
    label: "Project view",
    description: "Choose which file and Git panels appear in project workspaces.",
    render: () => <ProjectViewSection />,
  },
  {
    id: "machines",
    label: "Machines",
    description: "Connect to PI Lab servers on other computers over SSH.",
    render: () => <MachinesSection />,
  },
  {
    id: "sections",
    label: "Sections",
    description: "Enable or hide optional app sections in the sidebar.",
    render: () => <SectionsSection />,
  },
  {
    id: "experiments",
    label: "Remote experiments",
    description: "Configure the “Fetch remote experiments” button.",
    render: () => <ExperimentsSection />,
  },
  {
    id: "shortcuts",
    label: "Shortcuts",
    description: "Review and rebind app-wide keyboard shortcuts.",
    render: () => <ShortcutsSection />,
  },
  {
    id: "experimental",
    label: "Experimental",
    description: "Enable unfinished preview features that may change or break.",
    render: () => <ExperimentalSection />,
  },
] as const

export function SettingsView() {
  const t = useTranslate()
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as SettingsSearch
  const [activeId, setActiveId] = useState<SettingsSectionId>(search.section ?? SECTIONS[0].id)
  const [returnError, setReturnError] = useState<string | null>(null)
  const [showFeatureHelp, setShowFeatureHelp] = useSidebarFeatureHelp()
  const active = SECTIONS.find((section) => section.id === activeId) ?? SECTIONS[0]

  useEffect(() => {
    if (search.section) setActiveId(search.section)
  }, [search.section])

  useEffect(() => {
    if (activeId !== "editor" || search.advanced !== "editor-typography") return
    const target = document.getElementById("editor-typography")
    target?.scrollIntoView?.({ block: "start" })
  }, [activeId, search.advanced])

  const onBack = useCallback(() => {
    if (search.returnTarget) {
      const bridge = window.piLab?.quickEdit
      if (!bridge) {
        setReturnError("Could not return to the editor: the file bridge is unavailable.")
        return
      }
      setReturnError(null)
      void bridge
        .resolveRoute(search.returnTarget)
        .then((route) => navigate({ href: route }))
        .catch((error: unknown) =>
          setReturnError(`Could not return to the editor: ${String(error)}`),
        )
      return
    }
    const previous = readSettingsReturnRoute()
    void navigate({ to: previous.pathname as never, search: previous.search as never })
  }, [navigate, search.returnTarget])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented) return
      if (
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]',
        )
      )
        return
      event.preventDefault()
      onBack()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [onBack])

  return (
    <div data-testid="settings-view" className="flex h-full w-full flex-col overflow-hidden">
      <header className="app-drag flex h-14 shrink-0 items-center gap-3 border-border border-b pr-6 pl-24">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="settings-back"
          aria-label={t("Back")}
          title={t("Back")}
          data-feature-help={t("Return to the view that opened Settings")}
          className="app-no-drag h-10 gap-2 px-3 font-normal text-base text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          onClick={onBack}
        >
          <ArrowLeft aria-hidden className="rtl:rotate-180" />
          {t("Back")}
        </Button>
        <div className="ms-auto flex items-center gap-2">
          <TitleBarSystemControls />
        </div>
      </header>

      {returnError ? (
        <div
          role="alert"
          className="border-destructive border-b px-6 py-2 text-destructive text-sm"
        >
          {returnError}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <nav
          aria-label={t("Settings sections")}
          className="flex w-48 shrink-0 flex-col gap-0.5 border-border border-e bg-sidebar p-2"
        >
          {SECTIONS.map((section) => (
            <button
              key={section.id}
              type="button"
              data-testid={`settings-nav-${section.id}`}
              data-active={section.id === active.id}
              data-feature-label={t(section.label)}
              data-feature-help={t(section.description)}
              onClick={() => {
                setActiveId(section.id)
                void navigate({
                  to: "/settings",
                  search: { section: section.id, returnTarget: search.returnTarget },
                })
              }}
              className={cn(
                "rounded-md px-2 py-1.5 text-start text-sm transition-colors",
                section.id === active.id
                  ? "bg-selected font-medium text-selected-accent-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              {t(section.label)}
            </button>
          ))}
          {showFeatureHelp ? (
            <div className="mt-auto border-sidebar-border border-t pt-3">
              <FeatureHelpPanel onHide={() => setShowFeatureHelp(false)} />
            </div>
          ) : null}
        </nav>

        <div className="min-h-0 flex-1 overflow-y-auto p-6">{active.render()}</div>
      </div>
    </div>
  )
}
