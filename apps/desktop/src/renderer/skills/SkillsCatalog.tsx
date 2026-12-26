import { Badge, cn } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { FlaskConical, X } from "lucide-react"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { useShowGlobalSkills, useShowProjectSkills } from "../preferences/preferences"
import { useTRPC } from "../trpc/react"
import type { RouterOutputs } from "../trpc/types"

export type SkillsCatalog = RouterOutputs["science"]["skills"]["list"]
export type SkillCatalogItem = SkillsCatalog["skills"][number]
export type SkillCatalogRoot = SkillsCatalog["roots"][number]

export interface SkillScopeVisibility {
  showProject: boolean
  showGlobal: boolean
  setShowProject: (next: boolean) => void
  setShowGlobal: (next: boolean) => void
}

export function useSkillScopeVisibility(): SkillScopeVisibility {
  const [showProject, setShowProject] = useShowProjectSkills()
  const [showGlobal, setShowGlobal] = useShowGlobalSkills()
  return { showProject, showGlobal, setShowProject, setShowGlobal }
}

export function filterSkillsByScope(
  skills: SkillCatalogItem[],
  visibility: Pick<SkillScopeVisibility, "showProject" | "showGlobal">,
): SkillCatalogItem[] {
  return skills.filter(
    (skill) =>
      (skill.scope === "project" && visibility.showProject) ||
      (skill.scope === "global" && visibility.showGlobal),
  )
}

export function useVisibleSkills(
  skills: SkillCatalogItem[],
  visibility: Pick<SkillScopeVisibility, "showProject" | "showGlobal">,
): SkillCatalogItem[] {
  return filterSkillsByScope(skills, visibility)
}

/** Shared independent scope controls used by the Skills workspace and sidebar. */
export function SkillScopeControls({
  visibility,
  testIdPrefix,
}: {
  visibility: SkillScopeVisibility
  testIdPrefix: string
}) {
  const t = useTranslate()
  return (
    <div
      data-testid={`${testIdPrefix}-scope-controls`}
      className="flex items-center gap-1 rounded-md border border-border bg-background p-0.5"
    >
      <ScopeButton
        testId={`${testIdPrefix}-show-project`}
        label={t("Project-local")}
        description={t("Show or hide project-local skills in every Skills view")}
        checked={visibility.showProject}
        onChange={visibility.setShowProject}
      />
      <ScopeButton
        testId={`${testIdPrefix}-show-global`}
        label={t("Global")}
        description={t("Show or hide global skills in every Skills view")}
        checked={visibility.showGlobal}
        onChange={visibility.setShowGlobal}
      />
    </div>
  )
}

function ScopeButton({
  testId,
  label,
  description,
  checked,
  onChange,
}: {
  testId: string
  label: string
  description: string
  checked: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-testid={testId}
      data-feature-label={label}
      data-feature-help={description}
      onClick={() => onChange(!checked)}
      className={cn(
        "rounded px-2 py-1 text-[11px] transition-colors",
        checked
          ? "bg-accent text-foreground"
          : "text-muted-foreground/60 hover:text-muted-foreground",
      )}
    >
      {label}
    </button>
  )
}

export function skillKey(skill: SkillCatalogItem): string {
  return skill.path
}

/** Reserve three lines for every description so rows and source badges align. */
export function SkillCard({
  skill,
  selected,
  onSelect,
}: {
  skill: SkillCatalogItem
  selected: boolean
  onSelect: () => void
}) {
  const t = useTranslate()
  return (
    <button
      type="button"
      aria-expanded={selected}
      onClick={onSelect}
      data-testid="skill-card"
      data-feature-label={skill.name}
      aria-label={`${skill.name} (${skill.source})`}
      data-skill={skill.slug}
      data-scope={skill.scope}
      data-harness={skill.harness}
      data-selected={selected}
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-lg border bg-card/40 p-4 text-start transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring",
        selected ? "border-ring bg-accent/40" : "border-border",
      )}
    >
      <span className="flex items-center gap-2">
        <FlaskConical className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span data-testid="skill-name" className="min-w-0 flex-1 truncate font-medium text-sm">
          {skill.name}
        </span>
        <Badge data-testid="skill-scope" className="whitespace-nowrap" variant="outline">
          {t(skill.scope === "project" ? "Project-local" : "Global")}
        </Badge>
      </span>
      <span className="line-clamp-3 h-[3lh] break-words text-muted-foreground text-xs leading-relaxed">
        {skill.description}
      </span>
      <span className="flex items-center gap-2">
        <Badge data-testid="skill-harness" variant="muted">
          {skill.harness}
        </Badge>
        <span
          data-testid="skill-source"
          className="min-w-0 truncate font-mono text-[10px] text-muted-foreground/70"
        >
          {skill.source}
        </span>
      </span>
    </button>
  )
}

/** Show the exact instructions, including frontmatter and template syntax, as selectable text. */
export function SkillDefinition({
  projectId,
  skill,
  onClose,
}: {
  projectId: string
  skill: SkillCatalogItem
  onClose: () => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const { scope, harness, slug } = skill
  const definition = useQuery(
    trpc.science.skills.definition.queryOptions(
      { projectId, scope, harness, slug },
      { retry: false },
    ),
  )
  return (
    <section
      data-testid="skill-definition"
      aria-label={skill.name}
      className="flex min-h-0 flex-1 flex-col"
    >
      <header className="flex shrink-0 items-center gap-3 border-border border-b px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="break-words font-medium text-sm">{skill.name}</h2>
          <p
            className="mt-1 truncate font-mono text-[11px] text-muted-foreground"
            title={skill.path}
          >
            {skill.source}/{slug}/SKILL.md
          </p>
        </div>
        <button
          type="button"
          aria-label={t("Close")}
          onClick={onClose}
          className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="size-4" aria-hidden />
        </button>
      </header>
      {definition.isError ? (
        <WindowNotice
          role="alert"
          testId="skill-definition-error"
          persistent
          message={definition.error.message}
        />
      ) : definition.isPending ? (
        <p className="p-4 text-muted-foreground text-xs">{t("Loading…")}</p>
      ) : (
        <pre className="min-h-0 flex-1 cursor-text select-text overflow-y-auto whitespace-pre-wrap break-words p-4 font-mono text-foreground/90 text-xs leading-relaxed">
          {definition.data}
        </pre>
      )}
    </section>
  )
}

/** A non-fatal warning when one root could only be partially indexed. */
export function SkillRootWarnings({
  roots,
  testIdPrefix,
}: {
  roots: SkillCatalogRoot[]
  testIdPrefix: string
}) {
  const t = useTranslate()
  const warnings = roots.filter((root) => root.status === "unreadable" || root.status === "partial")
  if (warnings.length === 0) return null
  return (
    <WindowNotice
      role="alert"
      testId={`${testIdPrefix}-warnings`}
      message={warnings
        .map((root) => root.detail ?? `${t("Could not completely read")} ${root.source}.`)
        .join("\n")}
    />
  )
}

export function SkillsMessage({
  testId,
  title,
  detail,
  destructive,
}: {
  testId: string
  title: string
  detail: string
  destructive: boolean
}) {
  if (destructive) {
    return <WindowNotice persistent role="alert" testId={testId} message={`${title}. ${detail}`} />
  }
  return (
    <div
      data-testid={testId}
      className="flex flex-col items-center gap-2 rounded-lg border border-border border-dashed p-8 text-center"
    >
      <FlaskConical className="size-7 text-muted-foreground" aria-hidden />
      <p className="font-medium text-sm">{title}</p>
      <p className="max-w-sm cursor-text select-text text-muted-foreground text-xs leading-relaxed">
        {detail}
      </p>
    </div>
  )
}
