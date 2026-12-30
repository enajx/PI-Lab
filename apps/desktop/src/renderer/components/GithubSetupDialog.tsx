import { Button, Input } from "@pi-lab/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useId, useRef, useState } from "react"
import { GITHUB_NEEDS_GIT, GITHUB_NEEDS_REMOTE } from "../../shared/githubSetup"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { useTRPC } from "../trpc/react"
import { ConfirmDialog } from "./ConfirmDialog"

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
  const field = useRef<HTMLInputElement>(null)
  const [initializesGit, setInitializesGit] = useState(reason === GITHUB_NEEDS_GIT)
  const [url, setUrl] = useState("")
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
    <ConfirmDialog
      testId="github-setup-dialog"
      title={t("Connect a GitHub repository")}
      body={t(initializesGit ? GITHUB_NEEDS_GIT : GITHUB_NEEDS_REMOTE)}
      confirmLabel={initializesGit ? t("Initialize Git") : t("Connect repository")}
      confirmDisabled={!initializesGit && !url.trim()}
      pending={pending}
      field={field}
      onCancel={onClose}
      onConfirm={() => {
        if (initializesGit) initialize.mutate({ id: projectId })
        else connect.mutate({ id: projectId, url })
      }}
    >
      {initializesGit ? null : (
        <>
          <label htmlFor={`${id}-url`}>{t("GitHub repository URL")}</label>
          <Input
            ref={field}
            id={`${id}-url`}
            className="h-7 text-xs"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="git@github.com:owner/repo.git"
            disabled={pending}
          />
          <a
            href="https://github.com/new"
            target="_blank"
            rel="noreferrer"
            className="self-start underline"
          >
            {t("Create a repository on GitHub")}
          </a>
        </>
      )}
      {error ? (
        <WindowNotice role="alert" testId="github-setup-error" message={t(error.message)} />
      ) : null}
    </ConfirmDialog>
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
