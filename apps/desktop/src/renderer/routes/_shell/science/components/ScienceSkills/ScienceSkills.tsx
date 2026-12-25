import { Input } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { FlaskConical, Search } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslate } from "../../../../../i18n/language"
import { useCurrentProject } from "../../../../../preferences/preferences"
import { QuickFind, type QuickFindItem } from "../../../../../QuickFind"
import { eventMatchesShortcut } from "../../../../../shortcuts/shortcuts"
import {
  SkillCard,
  type SkillCatalogItem,
  SkillDefinition,
  SkillRootWarnings,
  SkillScopeControls,
  SkillsMessage,
  skillKey,
  useSkillScopeVisibility,
  useVisibleSkills,
} from "../../../../../skills"
import { useTRPC } from "../../../../../trpc/react"
import { useReportViewProject } from "../../../components/StatusBar/viewProjectStore"
import { ProjectPicker } from "../ProjectPicker"
import { ScienceTabShell } from "../ScienceTabShell"

const EMPTY_SKILLS: SkillCatalogItem[] = []

/**
 * Skills science tab — a **read-only catalog**:
 * pick a project, then browse its project-local and global agent skills. Each
 * skill is a `<dir>/SKILL.md` discovered under `.claude/skills`,
 * `.codex/skills`, or `.agents/skills` in the repository or home directory (see
 * `science.skills.list`) and shown as a card with name, description, scope,
 * harness, and source labels. Triggering a skill from here is a later (v2)
 * concern and is intentionally absent.
 *
 * The project is the current one (the one last opened or picked, see
 * `useCurrentProject`), else the first listed, with a selector to switch. A client-side search narrows the list;
 * the body owns its own scroll.
 *
 * Context-aware ⌘F (the quick-open shortcut): opens a {@link QuickFind} over the
 * skills currently shown in this tab (not projects — the shell skips `/science/*`,
 * so this tab is the sole ⌘F owner here). Selecting one opens its definition.
 */
export function ScienceSkills() {
  const t = useTranslate()
  const trpc = useTRPC()

  const projectsQuery = useQuery(trpc.projects.list.queryOptions())
  const projects = useMemo(() => projectsQuery.data ?? [], [projectsQuery.data])

  // Open on the current project; an unknown or missing one falls back to the first listed.
  const [currentProjectId, setCurrentProject] = useCurrentProject()
  const selectedId =
    (projects.find((project) => project.id === currentProjectId) ?? projects[0])?.id ?? null
  useReportViewProject(selectedId)

  const [query, setQuery] = useState("")

  const skillsQuery = useQuery({
    ...trpc.science.skills.list.queryOptions({ projectId: selectedId ?? "" }),
    enabled: selectedId !== null,
    staleTime: 60_000,
  })
  const catalog = skillsQuery.data
  const skills = catalog?.skills ?? EMPTY_SKILLS
  const visibility = useSkillScopeVisibility()
  const visibleSkills = useVisibleSkills(skills, visibility)

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return visibleSkills
    return visibleSkills.filter(
      (skill) =>
        skill.name.toLowerCase().includes(needle) ||
        skill.description.toLowerCase().includes(needle) ||
        skill.slug.toLowerCase().includes(needle),
    )
  }, [query, visibleSkills])

  // The search results and cards share a single selection.
  const [findOpen, setFindOpen] = useState(false)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const selectedSkill = filtered.find((skill) => skillKey(skill) === selectedKey)
  const listRef = useRef<HTMLDivElement>(null)

  // The quick-open shortcut opens the finder; mount-once so the binding is read live.
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (eventMatchesShortcut(event, "quick-open")) {
        event.preventDefault()
        setFindOpen(true)
      }
    }
    window.addEventListener("keydown", onWindowKeyDown)
    return () => window.removeEventListener("keydown", onWindowKeyDown)
  }, [])

  // Scroll the picked card into view after the finder selects it.
  useEffect(() => {
    if (!selectedKey) return
    listRef.current
      ?.querySelector<HTMLElement>('[data-selected="true"]')
      ?.scrollIntoView({ block: "nearest" })
  }, [selectedKey])

  const selector =
    projects.length > 0 ? (
      <ProjectPicker
        testId="skills-project-select"
        label={t("Skills project")}
        help={t("Choose which project repository to inspect for agent skills.")}
        value={selectedId ?? ""}
        projects={projects.map((project) => ({ id: project.id, name: project.name }))}
        allLabel={null}
        onChange={(projectId) => {
          setCurrentProject(projectId)
          setSelectedKey(null) // drop a stale finder highlight when the skill list changes
        }}
      />
    ) : null

  return (
    <ScienceTabShell
      layout="flush"
      testId="science-skills"
      title={t("Skills")}
      subtitle={t("Browse project-local and global agent skills")}
      actions={selector}
    >
      <div className="flex shrink-0 items-center gap-3 border-border border-b px-6 py-2">
        <div className="relative w-full max-w-sm">
          <Search className="-translate-y-1/2 absolute top-1/2 left-2.5 size-4 text-muted-foreground" />
          <Input
            data-testid="skills-search"
            aria-label={t("Search skills")}
            data-feature-label={t("Search skills")}
            data-feature-help={t(
              "Filter the selected project's declared agent skills by name or description.",
            )}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("Search skills…")}
            className="h-8 pl-8"
            disabled={skills.length === 0}
          />
        </div>
        <SkillScopeControls visibility={visibility} testIdPrefix="skills" />
      </div>

      <div className="flex min-h-0 flex-1">
        <div ref={listRef} className="@container min-w-0 flex-1 overflow-y-auto">
          <div className="flex flex-col gap-3 p-6">
            <SkillRootWarnings roots={catalog?.roots ?? []} testIdPrefix="science-skills" />
            {projects.length === 0 ? (
              <NoProjectsState />
            ) : skillsQuery.isError ? (
              <SkillsMessage
                testId="science-skills-error"
                title={t("Skills could not be indexed")}
                detail={skillsQuery.error.message}
                destructive={true}
              />
            ) : skillsQuery.isLoading ? (
              <SkillsMessage
                testId="science-skills-loading"
                title={t("Indexing skills…")}
                detail={t("Reading the conventional project-local and global skill locations.")}
                destructive={false}
              />
            ) : skills.length === 0 ? (
              <SkillsMessage
                testId="science-skills-empty"
                title={t("No skills found")}
                detail={t(
                  "PI Lab checked .claude/skills, .codex/skills, and .agents/skills in this project and in your home directory.",
                )}
                destructive={false}
              />
            ) : (
              <>
                <div
                  data-testid="skills-count"
                  className="font-medium text-[10px] text-muted-foreground/70 uppercase tracking-wider"
                >
                  {filtered.length} {t("of")} {skills.length} {t("skills")}
                </div>
                <div className="grid grid-cols-1 gap-3 @2xl:grid-cols-2">
                  {filtered.map((skill) => {
                    const key = skillKey(skill)
                    return (
                      <SkillCard
                        key={key}
                        skill={skill}
                        selected={key === selectedKey}
                        onSelect={() => setSelectedKey(key)}
                      />
                    )
                  })}
                </div>
                {filtered.length === 0 && skills.length > 0 ? (
                  <p data-testid="skills-no-matches" className="text-muted-foreground text-xs">
                    {query
                      ? `${t("No skills match")} “${query}”.`
                      : t("No skills are visible in these scopes.")}
                  </p>
                ) : null}
              </>
            )}
          </div>
        </div>

        {selectedSkill && selectedId ? (
          <aside className="flex w-[45%] max-w-2xl shrink-0 flex-col border-border border-l bg-card/30">
            <SkillDefinition
              key={selectedKey}
              projectId={selectedId}
              skill={selectedSkill}
              onClose={() => setSelectedKey(null)}
            />
          </aside>
        ) : null}
      </div>

      {findOpen ? (
        <QuickFind
          ariaLabel={t("Find a skill")}
          placeholder={t("Find a skill…")}
          scopeLabel={t("Skills")}
          allowGlobalSearch
          // The skills currently shown in this tab (narrowed by the search box, if any).
          items={filtered.map(
            (skill): QuickFindItem => ({
              id: skillKey(skill),
              label: skill.name,
              hint: `${t(skill.scope === "project" ? "Project-local" : "Global")} · ${skill.source}`,
              icon: FlaskConical,
            }),
          )}
          emptyText={t("No matching skills")}
          onSelect={(item) => setSelectedKey(item.id)}
          onClose={() => setFindOpen(false)}
        />
      ) : null}
    </ScienceTabShell>
  )
}

/** Shown when no project is open at all (nothing to scan for skills). */
function NoProjectsState() {
  const t = useTranslate()
  return (
    <div
      data-testid="science-skills-no-projects"
      className="flex flex-col items-center gap-3 rounded-lg border border-border border-dashed p-12 text-center"
    >
      <FlaskConical className="size-8 text-muted-foreground" aria-hidden />
      <div className="flex flex-col gap-1">
        <p className="font-medium text-foreground text-sm">{t("No projects open")}</p>
        <p className="max-w-sm text-muted-foreground text-xs leading-relaxed">
          {t("Open a project from the sidebar to browse the skills declared in its repo.")}
        </p>
      </div>
    </div>
  )
}
