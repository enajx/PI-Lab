import { CodeXml, Eye } from "lucide-react"
import { useTranslate } from "../../../i18n/language"

/**
 * The view switch of a Markdown or HTML file: Render (the formatted Markdown, still
 * editable, or the web page) or Source (the plain text). Used by the editor status
 * bar, the right side panel and the research diary.
 */
export function MarkdownModeToggle({
  format,
  mode,
  onChange,
}: {
  format: "markdown" | "html"
  mode: "render" | "source"
  onChange: (mode: "render" | "source") => void
}) {
  const t = useTranslate()
  const html = format === "html"
  return (
    <fieldset
      data-testid={`${format}-mode-toggle`}
      aria-label={t(html ? "Page view" : "Markdown view")}
      className="flex shrink-0 items-center rounded border border-border bg-background p-0.5"
    >
      <button
        type="button"
        aria-label={t(html ? "Preview" : "Render Markdown")}
        title={html ? t("Preview") : undefined}
        data-feature-help={t(
          html ? "Show the rendered web page." : "Show the Markdown with its formatting applied.",
        )}
        aria-pressed={mode === "render"}
        onClick={() => onChange("render")}
        className={
          mode === "render"
            ? "flex size-4 items-center justify-center rounded-sm bg-accent text-foreground"
            : "flex size-4 items-center justify-center rounded-sm hover:bg-accent/60"
        }
      >
        <Eye className="size-3" aria-hidden />
      </button>
      <button
        type="button"
        aria-label={t(html ? "Code" : "Source Markdown")}
        title={html ? t("Code") : undefined}
        data-feature-help={t(
          html
            ? "Show the page's HTML code for editing."
            : "Show the plain Markdown text for editing.",
        )}
        aria-pressed={mode === "source"}
        onClick={() => onChange("source")}
        className={
          mode === "source"
            ? "flex size-4 items-center justify-center rounded-sm bg-accent text-foreground"
            : "flex size-4 items-center justify-center rounded-sm hover:bg-accent/60"
        }
      >
        <CodeXml className="size-3" aria-hidden />
      </button>
    </fieldset>
  )
}
