import { cn } from "@pi-lab/ui"
import { CircleAlert, CircleHelp, type LucideIcon, Star } from "lucide-react"
import { useTranslate } from "../../i18n/language"
import { FLAGS, type Flag } from "./experimentTable"

const LOOK: Record<Flag, { icon: LucideIcon; active: string }> = {
  star: { icon: Star, active: "text-amber-500 [&_svg]:fill-current" },
  question: { icon: CircleHelp, active: "text-sky-500" },
  exclamation: { icon: CircleAlert, active: "text-red-500" },
}

/** The three flags of an experiment. One can be set, and a click on it removes it. */
export function FlagButtons({
  name,
  flag,
  onChange,
}: {
  name: string
  flag: Flag | null
  onChange: (flag: Flag | null) => void
}) {
  const t = useTranslate()
  return (
    <span className="flex items-center gap-0.5">
      {FLAGS.map(({ id, label }) => {
        const { icon: Icon, active } = LOOK[id]
        const on = flag === id
        return (
          <button
            key={id}
            type="button"
            aria-pressed={on}
            aria-label={`${t(label)} ${name}`}
            title={t(label)}
            className={cn(
              "rounded p-1 hover:bg-muted",
              on ? active : "text-muted-foreground/40 hover:text-foreground",
            )}
            onClick={() => onChange(on ? null : id)}
          >
            <Icon className="size-3.5" aria-hidden />
          </button>
        )
      })}
    </span>
  )
}
