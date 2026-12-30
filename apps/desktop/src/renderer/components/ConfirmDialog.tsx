import { Button, cn } from "@pi-lab/ui"
import { type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef } from "react"
import { createPortal } from "react-dom"
import { useTranslate } from "../i18n/language"
import { keepTabInside, returnFocus } from "./windowFocus"

/** A second press this soon after a choice is part of the same choice. */
const SECOND_PRESS_MS = 400
const buttonSize = "h-7 px-2.5 text-xs"
// `focus`, not `focus-visible`: the ring also shows after a mouse click opened the window.
const buttonFocus = "focus:ring-2 focus:ring-ring focus:ring-offset-1 focus:ring-offset-popover"

/**
 * The window that asks the user to confirm or cancel an action. It opens with focus on the
 * confirm button (or on `field`), Enter confirms, Escape cancels, and Tab stays inside it. When
 * it closes, focus goes back to where it was.
 */
export function ConfirmDialog({
  testId,
  title,
  body,
  name,
  confirmLabel,
  confirmTestId,
  confirmDisabled,
  destructive,
  cancelLabel,
  cancelTestId,
  others,
  pending,
  field,
  wide,
  onCancel,
  onConfirm,
  children,
}: {
  testId: string
  title: string
  /** What happens, in one sentence. `{name}` in it is replaced by `name`. */
  body?: string
  name?: string
  confirmLabel: string
  confirmTestId?: string
  confirmDisabled?: boolean
  destructive?: boolean
  cancelLabel?: string
  cancelTestId?: string
  /** Other choices, between Cancel and the confirm button. */
  others?: { label: string; testId?: string; onChoose: () => void }[]
  /** The action is running: every button waits for it. */
  pending: boolean
  /** The field to fill in first. */
  field?: RefObject<HTMLElement | null>
  wide?: boolean
  onCancel: () => void
  onConfirm: () => void
  /** Fields, lists and errors, between the text and the buttons. */
  children?: ReactNode
}) {
  const t = useTranslate()
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const confirm = useRef<HTMLButtonElement>(null)
  const enterStartedHere = useRef(false)
  const chosen = useRef(false)

  useLayoutEffect(() => {
    const node = dialog.current
    // jsdom has no showModal.
    if (node?.showModal) node.showModal()
    else node?.setAttribute("open", "")
    return () => {
      node?.close?.()
      // The browser returned it, unless the element that had it is gone.
      const active = document.activeElement
      returnFocus(node?.contains(active) ? null : active)
    }
  }, [])
  // Buttons lose focus while the action runs: hold the keys in the window until it can be answered.
  useLayoutEffect(() => {
    if (pending) dialog.current?.focus()
    else (field?.current ?? confirm.current)?.focus()
  }, [pending, field])

  // The caller answered a choice by drawing the window again: it can take another one.
  useEffect(() => {
    chosen.current = false
  })

  /** Run a choice once when the user presses Enter twice, and allow another one if it failed. */
  const choose = (action: () => void) => {
    if (chosen.current || pending) return
    chosen.current = true
    setTimeout(() => {
      chosen.current = false
    }, SECOND_PRESS_MS)
    action()
  }
  const [before, after] = (body ?? "").split("{name}")

  return createPortal(
    <dialog
      ref={dialog}
      role={field ? "dialog" : "alertdialog"}
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      aria-describedby={body ? `${id}-body` : undefined}
      data-testid={testId}
      tabIndex={-1}
      className={cn(
        "app-no-drag m-auto max-h-[85vh] max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-popover text-popover-foreground text-xs shadow-xl outline-none backdrop:bg-background/60",
        wide ? "w-[30rem]" : "w-[21rem]",
      )}
      onCancel={(event) => {
        event.preventDefault()
        choose(onCancel)
      }}
      onKeyDown={(event) => {
        // The page behind the window must not act on its keys.
        event.stopPropagation()
        keepTabInside(event)
        if (event.key === "Escape") {
          event.preventDefault()
          choose(onCancel)
        }
        if (event.key === "Enter") {
          if (event.repeat) event.preventDefault()
          else enterStartedHere.current = true
        }
      }}
      onKeyPress={(event) => {
        // The Enter that opened this window ends here, on the button that just got focus.
        if (event.key === "Enter" && !enterStartedHere.current) event.preventDefault()
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => {
        event.stopPropagation()
        // A press on the dimmed page has the dialog itself as its target. It closes the window,
        // unless that loses typed text or Cancel does something of its own, such as Reject.
        if (event.target === event.currentTarget && !field && !cancelLabel) choose(onCancel)
      }}
      onClick={(event) => event.stopPropagation()}
    >
      <form
        className="flex max-h-[inherit] flex-col gap-1.5 p-3"
        onSubmit={(event) => {
          event.preventDefault()
          event.stopPropagation()
          if (!confirmDisabled) choose(onConfirm)
        }}
      >
        <h2 id={`${id}-title`} className="font-semibold text-sm">
          {title}
        </h2>
        {body ? (
          <p
            id={`${id}-body`}
            className="cursor-text select-text text-muted-foreground [overflow-wrap:anywhere]"
          >
            {before}
            {after === undefined ? null : (
              <>
                <bdi className="font-medium text-foreground">{name}</bdi>
                {after}
              </>
            )}
          </p>
        ) : null}
        {children}
        <div className="mt-1.5 flex flex-wrap justify-end gap-1.5">
          <Button
            variant="ghost"
            type="button"
            data-testid={cancelTestId}
            disabled={pending}
            className={cn(buttonSize, buttonFocus)}
            onClick={() => choose(onCancel)}
          >
            {cancelLabel ?? t("Cancel")}
          </Button>
          {others?.map((other) => (
            <Button
              key={other.label}
              variant="outline"
              type="button"
              data-testid={other.testId}
              disabled={pending}
              className={cn(buttonSize, buttonFocus)}
              onClick={() => choose(other.onChoose)}
            >
              {other.label}
            </Button>
          ))}
          <Button
            ref={confirm}
            variant={destructive ? "destructive" : "default"}
            type="submit"
            data-testid={confirmTestId}
            disabled={pending || confirmDisabled}
            className={cn(buttonSize, buttonFocus)}
          >
            {confirmLabel}
          </Button>
        </div>
      </form>
    </dialog>,
    document.body,
  )
}
