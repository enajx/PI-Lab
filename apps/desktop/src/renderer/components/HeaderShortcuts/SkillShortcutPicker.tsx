import { useQuery } from "@tanstack/react-query"
import { Check, ChevronLeft } from "lucide-react"
import { useTranslate } from "../../i18n/language"
import { SkillRootWarnings } from "../../skills"
import { useTRPC } from "../../trpc/react"

/** Pick by slug, matching the project-first lookup in sessions.startSkill. */
export function SkillShortcutPicker({
  projectId,
  saved,
  onSave,
  onBack,
}: {
  projectId: string
  saved: string[]
  onSave: (slugs: string[]) => void
  onBack: () => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const catalog = useQuery(trpc.science.skills.list.queryOptions({ projectId }, { staleTime: 0 }))
  const skills = catalog.data?.skills ?? []
  // Keep removed or project-local skills in the picker so they can still be unpinned.
  const slugs = new Set([...saved, ...skills.map((skill) => skill.slug)])
  slugs.delete("research-diary")
  return (
    <div className="w-64 text-sm">
      <button
        type="button"
        onClick={onBack}
        className="flex w-full items-center gap-2 rounded px-2 py-1.5 hover:bg-accent"
      >
        <ChevronLeft className="size-4" aria-hidden />
        {t("Skills")}
      </button>
      <p className="mx-2 my-1 text-muted-foreground text-xs">
        {t("Shortcuts apply to all projects. Select again to remove.")}
      </p>
      {catalog.isLoading && <p className="p-2">{t("Indexing skills…")}</p>}
      {catalog.isError && (
        <p role="alert" className="break-words p-2">
          {catalog.error.message}
        </p>
      )}
      <SkillRootWarnings roots={catalog.data?.roots ?? []} testIdPrefix="header-skills" />
      {catalog.isSuccess && !slugs.size && <p className="p-2">{t("No skills found")}</p>}
      {[...slugs].map((slug) => {
        const skill = skills.find((entry) => entry.slug === slug)
        const selected = saved.includes(slug)
        return (
          <button
            type="button"
            key={slug}
            aria-label={slug}
            aria-pressed={selected}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent"
            title={skill?.path ?? t("Skill not found")}
            onClick={() =>
              onSave(selected ? saved.filter((item) => item !== slug) : [...saved, slug])
            }
          >
            <span className="min-w-0 flex-1 truncate">{slug}</span>
            {selected && <Check className="size-4" aria-hidden />}
          </button>
        )
      })}
    </div>
  )
}
