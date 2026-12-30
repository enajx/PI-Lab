import { cn } from "@pi-lab/ui"
import { Check, LoaderCircle } from "lucide-react"
import { useTranslate } from "../../../../i18n/language"
import { useVisualLook, type VisualLookId } from "../../../../preferences/preferences"
import { LookCover } from "../../../../visualLook/LookCover"
import { Mark } from "../../../../visualLook/LookMark"
import { projectGradient, seedPalette } from "../../index/utils/projectGradient"
import { GALLERY_GRID } from "./UxThemeGallery"

export const VISUAL_LOOKS = [
  { id: "default", label: "Default", description: "Soft gradients and icons" },
  { id: "ascii", label: "ASCII", description: "Drawn with characters" },
  { id: "halfdots", label: "Halfdots", description: "Drawn with dots of different sizes" },
  { id: "terminal", label: "Terminal", description: "Drawn with shaded blocks" },
] as const satisfies readonly { id: VisualLookId; label: string; description: string }[]

const PREVIEW_SEED = 10
const PREVIEW_PALETTE = seedPalette(PREVIEW_SEED)

/** A small project card: a cover, a title and the two busiest markers, as the look draws them. */
function LookPreview({ id }: { id: VisualLookId }) {
  const artwork = projectGradient(PREVIEW_SEED, PREVIEW_PALETTE)
  return (
    <span
      aria-hidden
      data-testid="visual-look-preview"
      className="flex w-full flex-col overflow-hidden rounded border border-border bg-card"
    >
      <span className="block h-[5.25rem] w-full">
        {id === "default" ? (
          <span
            className="block size-full"
            style={{
              backgroundColor: artwork.baseColor,
              backgroundImage: [...artwork.layerBackgrounds, artwork.background].join(", "),
              backgroundSize: "cover",
            }}
          />
        ) : (
          <LookCover
            look={id}
            seed={PREVIEW_SEED}
            palette={PREVIEW_PALETTE}
            animate
            testId="settings-visual-look-cover"
          />
        )}
      </span>
      <span className="mx-2 mt-2 h-1.5 w-16 rounded-full bg-muted-foreground/40" />
      <span className="flex items-center gap-2 px-2 py-2">
        {id === "default" ? (
          <>
            <span className="size-2 rounded-full bg-emerald-500" />
            <LoaderCircle className="size-3 text-muted-foreground motion-safe:animate-spin" />
          </>
        ) : (
          <>
            <Mark look={id} kind="working" className="size-3 text-emerald-500" />
            <Mark look={id} kind="busy" className="size-3 text-muted-foreground" />
          </>
        )}
      </span>
    </span>
  )
}

/** Choose how the app draws its own animations, independently of its colors and layout. */
export function VisualLookGallery() {
  const t = useTranslate()
  const [selected, setSelected] = useVisualLook()
  return (
    <fieldset className="min-w-0 px-4 py-4" aria-labelledby="visual-look-label">
      <div id="visual-look-label" className="text-foreground text-sm">
        {t("Visual look")}
      </div>
      <p className="mb-3 text-muted-foreground text-xs">
        {t(
          "Change how PI Lab draws its own animations and pictures. Your thumbnails, artefacts and Analysis stay the same.",
        )}
      </p>
      <div className={GALLERY_GRID}>
        {VISUAL_LOOKS.map(({ id, label, description }) => (
          <button
            type="button"
            key={id}
            aria-label={t(label)}
            aria-pressed={selected === id}
            aria-describedby={`visual-look-description-${id}`}
            data-testid={`settings-visual-look-${id}`}
            onClick={() => setSelected(id)}
            className={cn(
              "flex min-w-0 flex-col rounded-md border bg-background p-2 text-start text-xs outline-none transition",
              "hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
              selected === id ? "border-primary ring-1 ring-primary" : "border-border",
            )}
          >
            <LookPreview id={id} />
            <span className="mt-2 flex w-full items-center justify-between font-medium text-foreground">
              {t(label)}
              {selected === id ? <Check aria-hidden className="size-3.5 text-primary" /> : null}
            </span>
            <span id={`visual-look-description-${id}`} className="text-muted-foreground">
              {t(description)}
            </span>
          </button>
        ))}
      </div>
    </fieldset>
  )
}
