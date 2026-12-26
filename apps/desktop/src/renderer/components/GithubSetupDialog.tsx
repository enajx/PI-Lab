import { Button, Input } from "@pi-lab/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useId, useLayoutEffect, useRef, useState } from "react"
import { GITHUB_NEEDS_GIT, GITHUB_NEEDS_REMOTE } from "../../shared/githubSetup"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { useTRPC } from "../trpc/react"

/** Set up the checkout without leaving the feature that needs GitHub. */
export function GithubSetupDialog({
  projectId,
  reason,
  onClose,
  onConnected,
}: {
  projectId: string
  reason: string
  onClose: () => void
  onConnected: () => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const [initializesGit, setInitializesGit] = useState(reason === GITHUB_NEEDS_GIT)
  const [url, setUrl] = useState("")
  useLayoutEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])

  const initialize = useMutation(
    trpc.projects.initializeGit.mutationOptions({
      onSuccess: () => {
        setInitializesGit(false)
        void queryClient.invalidateQueries({
          queryKey: trpc.projects.capabilities.queryKey({ id: projectId }),
        })
        void queryClient.invalidateQueries({
          queryKey: trpc.projects.get.queryKey({ id: projectId }),
        })
        void queryClient.invalidateQueries({ queryKey: trpc.projects.list.queryKey() })
        void queryClient.invalidateQueries({
          queryKey: trpc.projects.gitState.queryKey({ id: projectId }),
        })
      },
    }),
  )
  const connect = useMutation(
    trpc.projects.addGitHubRemote.mutationOptions({ onSuccess: onConnected }),
  )
  const pending = initialize.isPending || connect.isPending
  const error = initialize.error ?? connect.error

  return (
    <dialog
      ref={dialog}
      aria-labelledby={id}
      className="app-no-drag m-auto w-[calc(100vw-2rem)] max-w-md rounded-lg border border-border bg-background p-4 text-foreground shadow-xl backdrop:bg-background/75"
      onKeyDown={(event) => {
        if (event.key === "Escape") event.stopPropagation()
      }}
      onCancel={(event) => {
        event.preventDefault()
        if (!pending) onClose()
      }}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (initializesGit) initialize.mutate({ id: projectId })
          else connect.mutate({ id: projectId, url })
        }}
      >
        <h2 id={id} className="font-semibold text-sm">
          {t("Connect a GitHub repository")}
        </h2>
        <p className="text-muted-foreground text-sm">
          {t(initializesGit ? GITHUB_NEEDS_GIT : GITHUB_NEEDS_REMOTE)}
        </p>
        {initializesGit ? null : (
          <div className="flex flex-col gap-2">
            <label htmlFor={`${id}-url`} className="text-sm">
              {t("GitHub repository URL")}
            </label>
            <Input
              id={`${id}-url`}
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="git@github.com:owner/repo.git"
              disabled={pending}
              required
            />
            <a
              href="https://github.com/new"
              target="_blank"
              rel="noreferrer"
              className="self-start text-sm underline"
            >
              {t("Create a repository on GitHub")}
            </a>
          </div>
        )}
        {error ? (
          <WindowNotice role="alert" testId="github-setup-error" message={t(error.message)} />
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="outline" type="button" size="sm" disabled={pending} onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button type="submit" size="sm" disabled={pending || (!initializesGit && !url.trim())}>
            {initializesGit ? t("Initialize Git") : t("Connect repository")}
          </Button>
        </div>
      </form>
    </dialog>
  )
}

/** Offer the same repository setup for a GitHub lookup that failed. */
export function GithubSetupAction({
  projectId,
  reason,
  onConnected,
}: {
  projectId: string
  reason: string | null
  onConnected: () => void
}) {
  const t = useTranslate()
  // A background refresh may remove the action while the user is typing.
  const [openReason, setOpenReason] = useState<string | null>(null)
  return (
    <>
      {reason ? (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">{t(reason)}</span>
          <Button size="sm" variant="outline" onClick={() => setOpenReason(reason)}>
            {t("Set up GitHub")}
          </Button>
        </div>
      ) : null}
      {openReason ? (
        <GithubSetupDialog
          projectId={projectId}
          reason={openReason}
          onClose={() => setOpenReason(null)}
          onConnected={() => {
            setOpenReason(null)
            onConnected()
          }}
        />
      ) : null}
    </>
  )
}
