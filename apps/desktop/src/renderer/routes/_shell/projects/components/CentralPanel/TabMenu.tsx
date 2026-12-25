import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { usePopupDismiss } from "../../../../../components/usePopupDismiss"
import { useTranslate } from "../../../../../i18n/language"
import { InlineName } from "../InlineName"

export interface SessionTabActions {
  rename: (name: string) => void
  close: () => void
  fork?: () => void
}

/** Context menu for a Project file or session tab. Escape returns focus to its tab. */
export function useTabMenu(
  label: string,
  actions: SessionTabActions | undefined,
  pin: (() => void) | undefined,
) {
  const t = useTranslate()
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  usePopupDismiss(position !== null, [menuRef], () => setPosition(null))
  useEffect(() => {
    if (position) menuRef.current?.querySelector("button")?.focus()
  }, [position])
  const showAt = (x: number, y: number): void => {
    setPosition({
      x: Math.max(0, Math.min(x, window.innerWidth - 200)),
      y: Math.max(0, Math.min(y, window.innerHeight - 112)),
    })
  }
  const open = (event: MouseEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    showAt(event.clientX, event.clientY)
  }
  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return
    event.preventDefault()
    event.stopPropagation()
    const { left, bottom } = event.currentTarget.getBoundingClientRect()
    showAt(left, bottom)
  }
  const choose = (action: () => void): void => {
    setPosition(null)
    triggerRef.current?.focus()
    action()
  }
  const hasActions = Boolean(actions || pin)
  const fork = actions?.fork
  const itemClass =
    "block w-full rounded px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent"
  const popup =
    hasActions &&
    position &&
    createPortal(
      <div
        role="menu"
        aria-label={actions ? t("Session actions") : label}
        ref={menuRef}
        className="fixed z-50 w-48 rounded-lg border border-border bg-popover p-1 text-popover-foreground text-sm shadow-xl"
        style={{ left: position.x, top: position.y }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            triggerRef.current?.focus()
            return
          }
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
          const items = Array.from(event.currentTarget.querySelectorAll("button"))
          const index = items.indexOf(document.activeElement as HTMLButtonElement)
          const offset = event.key === "ArrowDown" ? 1 : -1
          event.preventDefault()
          items[(index + items.length + offset) % items.length]?.focus()
        }}
      >
        {pin && (
          <button type="button" role="menuitem" className={itemClass} onClick={() => choose(pin)}>
            {t("Pin to right side panel")}
          </button>
        )}
        {actions && (
          <>
            <button
              type="button"
              role="menuitem"
              className={itemClass}
              onClick={() => choose(() => setDraft(label))}
            >
              {t("Rename")}
            </button>
            {fork && (
              <button
                type="button"
                role="menuitem"
                className={itemClass}
                onClick={() => choose(fork)}
              >
                {t("Fork with saved context")}
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className={itemClass}
              onClick={() => choose(actions.close)}
            >
              {t("Close")}
            </button>
          </>
        )}
      </div>,
      document.body,
    )
  const renameInput =
    draft !== null && actions ? (
      <InlineName
        label={t("Session name")}
        name={draft}
        file={false}
        pending={false}
        onChange={setDraft}
        onCancel={() => setDraft(null)}
        onSave={() => {
          actions.rename(draft.trim())
          setDraft(null)
        }}
      />
    ) : null
  return {
    open: hasActions ? open : undefined,
    onTriggerKeyDown: hasActions ? onTriggerKeyDown : undefined,
    popup,
    isOpen: position !== null,
    renameInput,
    triggerRef,
  }
}
