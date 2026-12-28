import { Button, cn, Input } from "@pi-lab/ui"
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router"
import { ArrowLeft, Search } from "lucide-react"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { useTranslate } from "../../../i18n/language"
import { WindowNotice } from "../../../notifications/WindowNotice"
import { readSettingsReturnRoute } from "../-settingsReturnRoute"
import type { SettingsSearch, SettingsSectionId } from "../-settingsSearch"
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
import { UX_THEMES } from "./components/UxThemeGallery"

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
const SETTINGS_GROUPS = [
  {
    label: "App",
    sections: [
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
        id: "sections",
        label: "Sections",
        description: "Enable or hide optional app sections in the sidebar.",
        render: () => <SectionsSection />,
      },
      {
        id: "notifications",
        label: "Notifications",
        description: "Choose native banners and sounds for agent and routine events.",
        render: () => <NotificationsSection />,
      },
      {
        id: "shortcuts",
        label: "Shortcuts",
        description: "Review and rebind app-wide keyboard shortcuts.",
        render: () => <ShortcutsSection />,
      },
      {
        id: "caffeine",
        label: "Caffeine",
        description: "Prevent the computer from sleeping.",
        render: () => <CaffeineSection />,
      },
    ],
  },
  {
    label: "Writing",
    sections: [
      {
        id: "editor",
        label: "Editor",
        description: "Configure saving, keybindings, diagnostics, formatting, and editor themes.",
        render: () => <EditorSection />,
      },
      {
        id: "quick-editor",
        label: "Quick Editor",
        description: "Choose how files open in Quick Editor.",
        render: () => <QuickEditorSection />,
      },
      {
        id: "notes",
        label: "Notes",
        description: "Choose the default notes folder for Notes mode.",
        render: () => <NotesSection />,
      },
      {
        id: "dictation",
        label: "Dictation",
        description: "Install local speech models and choose what happens with dictated text.",
        render: () => <DictationSection />,
      },
      {
        id: "latex",
        label: "LaTeX",
        description: "Choose the LaTeX compiler for all projects and install PDFLaTeX.",
        render: () => <LatexSection />,
      },
      {
        id: "document-tools",
        label: "Document tools",
        description: "Find or install Quarto and MyST for the Render button.",
        render: () => <DocumentToolsSection />,
      },
    ],
  },
  {
    label: "Projects",
    sections: [
      {
        id: "project-view",
        label: "Project view",
        description: "Choose which file and Git panels appear in project workspaces.",
        render: () => <ProjectViewSection />,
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
        id: "project-template",
        label: "Project template",
        description: "Edit the starter files copied into newly created projects.",
        render: (search: SettingsSearch) => (
          <ProjectTemplateSection key={search.templateFile} initialFile={search.templateFile} />
        ),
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
    ],
  },
  {
    label: "Agents",
    sections: [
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
        id: "machines",
        label: "Machines",
        description: "Connect to PI Lab servers on other computers over SSH.",
        render: () => <MachinesSection />,
      },
    ],
  },
  {
    label: "Research",
    sections: [
      {
        id: "library",
        label: "Library",
        description: "Connect Zotero or a local PDF folder as the research library.",
        render: () => <LibrarySection />,
      },
      {
        id: "experiments",
        label: "Remote experiments",
        description: "Configure the “Fetch remote experiments” button.",
        render: () => <ExperimentsSection />,
      },
    ],
  },
  {
    label: "Advanced",
    sections: [
      {
        id: "experimental",
        label: "Experimental",
        description: "Enable unfinished preview features that may change or break.",
        render: () => <ExperimentalSection />,
      },
    ],
  },
] as const

type SettingsSection = (typeof SETTINGS_GROUPS)[number]["sections"][number]

const SECTIONS = SETTINGS_GROUPS.flatMap<SettingsSection>(({ sections }) => [...sections])
const DEFAULT_SECTION = SETTINGS_GROUPS[0].sections[0]

interface SettingsPosition {
  section: SettingsSectionId
  query: string
  navTop: number
  contentTop: number
  control?: string
  leftAt: number
}

// Each window has its own router. Never save field values or a previous return route.
const lastPositions = new WeakMap<object, SettingsPosition>()

export function SettingsView() {
  const t = useTranslate()
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as SettingsSearch
  const router = useRouter()
  const [resume] = useState(() => {
    const previous = lastPositions.get(router)
    if (search.section || !previous || Date.now() - previous.leftAt >= 60_000) return
    return previous
  })
  const [activeId, setActiveId] = useState<SettingsSectionId>(
    search.section ?? resume?.section ?? DEFAULT_SECTION.id,
  )
  const [returnError, setReturnError] = useState<string | null>(null)
  const [query, setQuery] = useState(resume?.query ?? "")
  const navigation = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const lastControl = useRef<string | undefined>(resume?.control)

  useLayoutEffect(() => {
    const nav = navigation.current
    const body = content.current
    if (!resume || !nav || !body) return
    nav.scrollTop = resume.navTop
    body.scrollTop = resume.contentTop
    if (!resume.control) return
    const controls = body.parentElement?.querySelectorAll<HTMLElement>("[data-testid]")
    Array.from(controls ?? [])
      .find((element) => element.dataset.testid === resume.control)
      ?.focus({ preventScroll: true })
  }, [resume])

  useLayoutEffect(() => {
    const nav = navigation.current
    const body = content.current
    return () => {
      lastPositions.set(router, {
        section: activeId,
        query,
        navTop: nav?.scrollTop ?? 0,
        contentTop: body?.scrollTop ?? 0,
        control: lastControl.current,
        leftAt: Date.now(),
      })
    }
  }, [router, activeId, query])
  const active = SECTIONS.find((section) => section.id === activeId) ?? DEFAULT_SECTION
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)
  const visibleGroups = SETTINGS_GROUPS.map(({ label, sections }) => ({
    label,
    sections: sections.filter((section) => {
      const terms: string[] = [label, section.label, section.description]
      if (section.id === "appearance") {
        terms.push(
          "UX theme",
          ...UX_THEMES.flatMap(({ label, description }) => [label, description]),
        )
      }
      const searchable = [...terms, ...terms.map(t)].join(" ").toLocaleLowerCase()
      return words.every((word) => searchable.includes(word))
    }),
  })).filter(({ sections }) => sections.length > 0)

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
        <WindowNotice role="alert" testId="settings-return-error" message={returnError} />
      ) : null}

      <div
        className="flex min-h-0 flex-1"
        onFocusCapture={(event) => {
          lastControl.current = event.target.dataset.testid
        }}
      >
        <nav
          aria-label={t("Settings sections")}
          className="flex w-52 shrink-0 flex-col border-border border-e bg-sidebar"
        >
          <div className="relative m-2 shrink-0">
            <Search
              aria-hidden
              className="pointer-events-none absolute inset-s-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              data-testid="settings-search"
              aria-label={t("Search settings")}
              placeholder={t("Search settings")}
              className="h-8 ps-8 text-sm"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </div>
          <div ref={navigation} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {visibleGroups.length === 0 ? (
              <p role="status" className="px-2 py-1.5 text-muted-foreground text-sm">
                {t("No matching settings")}
              </p>
            ) : null}
            {visibleGroups.map(({ label, sections }) => (
              // biome-ignore lint/a11y/useSemanticElements: These groups contain navigation buttons, not form controls.
              <div
                key={label}
                role="group"
                aria-label={t(label)}
                className="flex flex-col gap-0.5 border-sidebar-border pb-2 [&+&]:border-t [&+&]:pt-2"
              >
                <p aria-hidden className="px-2 py-1 font-medium text-muted-foreground text-xs">
                  {t(label)}
                </p>
                {sections.map((section) => (
                  <button
                    key={section.id}
                    type="button"
                    data-testid={`settings-nav-${section.id}`}
                    data-active={section.id === active.id}
                    aria-current={section.id === active.id ? "page" : undefined}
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
              </div>
            ))}
          </div>
        </nav>

        <div ref={content} className="min-h-0 flex-1 overflow-y-auto p-6">
          {active.render(search)}
        </div>
      </div>
    </div>
  )
}
