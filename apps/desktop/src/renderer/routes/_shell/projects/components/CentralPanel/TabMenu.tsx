import { Button } from "@pi-lab/ui"
import {
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { createPortal } from "react-dom"
import { usePopupDismiss } from "../../../../../components/usePopupDismiss"
import { useTranslate } from "../../../../../i18n/language"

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
  const [renaming, setRenaming] = useState(false)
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
  const popup = hasActions && (
    <>
      {position &&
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
              <button
                type="button"
                role="menuitem"
                className={itemClass}
                onClick={() => choose(pin)}
              >
                {t("Pin to right side panel")}
              </button>
            )}
            {actions && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className={itemClass}
                  onClick={() => choose(() => setRenaming(true))}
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
        )}
      {renaming &&
        actions &&
        createPortal(
          <RenameSession
            label={label}
            onCancel={() => setRenaming(false)}
            onRename={(name) => {
              actions.rename(name)
              setRenaming(false)
            }}
          />,
          document.body,
        )}
    </>
  )
  return {
    open: hasActions ? open : undefined,
    onTriggerKeyDown: hasActions ? onTriggerKeyDown : undefined,
    popup,
    triggerRef,
  }
}

/** A modal form keeps typing and Escape away from the underlying terminal. */
function RenameSession({
  label,
  onCancel,
  onRename,
}: {
  label: string
  onCancel: () => void
  onRename: (name: string) => void
}) {
  const t = useTranslate()
  const title = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(label)
  useLayoutEffect(() => {
    const node = dialog.current
    node?.showModal()
    input.current?.select()
    return () => node?.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      aria-modal="true"
      aria-labelledby={title}
      className="mx-auto mt-[15vh] w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-border bg-popover p-5 text-popover-foreground shadow-xl backdrop:bg-background/60"
      onCancel={onCancel}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!name.trim()) return
          dialog.current?.close()
          onRename(name.trim())
        }}
      >
        <h2 id={title} className="font-semibold">
          {t("Rename session")}
        </h2>
        <label className="mt-3 block text-sm">
          {t("Session name")}
          <input
            ref={input}
            className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5"
            value={name}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            required
          />
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              dialog.current?.close()
              onCancel()
            }}
          >
            {t("Cancel")}
          </Button>
          <Button type="submit" disabled={!name.trim()}>
            {t("Rename")}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
