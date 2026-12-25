import type { ProjectIcon, ProjectMetadata } from "@pi-lab/local-db"
import { cn } from "@pi-lab/ui"
import {
  BookOpen,
  ChartNoAxesColumnIncreasing,
  CodeXml,
  FlaskConical,
  Folder,
  Telescope,
} from "lucide-react"

export const PROJECT_ICONS = {
  folder: { label: "Folder", Icon: Folder },
  flask: { label: "Flask", Icon: FlaskConical },
  code: { label: "Code", Icon: CodeXml },
  book: { label: "Book", Icon: BookOpen },
  chart: { label: "Chart", Icon: ChartNoAxesColumnIncreasing },
  telescope: { label: "Telescope", Icon: Telescope },
} satisfies Record<ProjectIcon, { label: string; Icon: typeof Folder }>

/** Show the saved navigation badge, or the project’s automatic thumbnail or letter. */
export function ProjectNavigationBadge({
  name,
  badge,
  thumbnail,
  className,
}: {
  name: string
  badge: ProjectMetadata["navigationBadge"]
  thumbnail: string | null
  className: string
}) {
  let content = <>{name.trim().charAt(0) || "?"}</>
  if (badge?.kind === "icon") {
    const { Icon } = PROJECT_ICONS[badge.icon]
    content = <Icon className={cn("size-4", !badge.monochrome && "text-brand")} />
  } else if (badge?.kind === "emoji") {
    content = (
      <span className={cn("text-sm leading-none", badge.monochrome && "grayscale")}>
        {badge.emoji}
      </span>
    )
  } else if (!badge && thumbnail) {
    content = <img src={thumbnail} alt="" className="size-full object-cover" />
  }

  return (
    <span
      aria-hidden
      data-testid="project-navigation-badge"
      className={cn(
        "flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-md text-xs font-medium uppercase",
        className,
      )}
    >
      {content}
    </span>
  )
}
