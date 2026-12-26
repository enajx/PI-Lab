import { Button, Input } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { sources } from "../../../../../shared/triggers"
import { useTranslate } from "../../../../i18n/language"
import { WindowNotice } from "../../../../notifications/WindowNotice"
import { sourceLabels } from "../../../../triggerLabels"
import { useTRPC } from "../../../../trpc/react"
import { SettingsSection, ToggleField } from "./SettingsControls"

/** Each permission belongs to this server and applies across projects. */
export function TriggersSection() {
  const t = useTranslate()
  const trpc = useTRPC()
  const client = useQueryClient()
  const settings = useQuery(trpc.automations.triggerSettings.queryOptions())
  const projects = useQuery(trpc.projects.list.queryOptions())
  const [selected, setSelected] = useState("")
  const projectId = selected || projects.data?.[0]?.id
  const refresh = () =>
    client.invalidateQueries({ queryKey: trpc.automations.triggerSettings.queryKey() })
  const allow = useMutation(trpc.automations.setPermission.mutationOptions({ onSuccess: refresh }))
  const linked = projectId ? (settings.data?.collections[projectId] ?? []) : []
  return (
    <div className="flex flex-col gap-6">
      <SettingsSection
        title="Triggers"
        description="Allow these sources to start routines on this server. Routines can run scripts and send event details to agents."
      >
        {settings.error && (
          <WindowNotice
            role="alert"
            testId="settings-triggers-error"
            message={settings.error.message}
          />
        )}
        {settings.data &&
          sources.map((source) => (
            <ToggleField
              key={source}
              label={sourceLabels[source]}
              testId={`permission-${source}`}
              checked={settings.data?.permissions[source] ?? source === "time"}
              disabled={allow.isPending}
              onChange={(allowed) => allow.mutate({ source, allowed })}
            />
          ))}
        {allow.error && (
          <WindowNotice
            key={allow.submittedAt}
            role="alert"
            testId="settings-trigger-permissions-error"
            message={allow.error.message}
          />
        )}
      </SettingsSection>
      <SettingsSection
        title="Zotero collections"
        description="Link collections from the Zotero library connected in Library settings. Pick a linked collection in each routine."
      >
        <div className="flex flex-col gap-3 p-4 text-sm">
          {projects.error && (
            <WindowNotice
              role="alert"
              testId="settings-trigger-projects-error"
              message={projects.error.message}
            />
          )}
          {projectId && settings.data ? (
            <>
              <label>
                {t("Project")}
                <select
                  className="ml-3 rounded border bg-background p-1"
                  value={projectId}
                  onChange={(e) => setSelected(e.target.value)}
                >
                  {projects.data?.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              </label>
              <Collections
                key={JSON.stringify([projectId, linked])}
                projectId={projectId}
                linked={linked}
                refresh={refresh}
              />
            </>
          ) : (
            projects.data?.length === 0 && t("Open a project first.")
          )}
        </div>
      </SettingsSection>
    </div>
  )
}

/** Support nested collections and keys copied from Zotero URLs. */
function Collections({
  projectId,
  linked,
  refresh,
}: {
  projectId: string
  linked: string[]
  refresh: () => Promise<void>
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const [value, setValue] = useState(linked.join(", "))
  const [trail, setTrail] = useState<string[]>([])
  const [search, setSearch] = useState("")
  const keys = [...new Set(value.split(/[\s,]+/).filter(Boolean))]
  const save = useMutation(trpc.automations.setCollections.mutationOptions({ onSuccess: refresh }))
  const status = useQuery(trpc.science.library.getStatus.queryOptions())
  const enabled = status.data?.kind === "zotero" && status.data.connected
  const list = useQuery({
    ...trpc.science.library.listCollections.queryOptions({ parentKey: trail.at(-1) }),
    enabled: !!enabled,
  })
  const visibleCollections = list.data?.ok
    ? list.data.collections.filter((collection) =>
        collection.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
      )
    : []
  const navigate = (next: string[]) => {
    setTrail(next)
    setSearch("")
  }
  const keyField = (
    <label htmlFor="collection-keys" className="flex flex-col gap-1">
      {t("Collection keys, separated by commas")}
      <Input
        id="collection-keys"
        data-testid="project-collections"
        value={value}
        placeholder={t("ABCD1234, EFGH5678")}
        onChange={(e) => setValue(e.target.value)}
      />
    </label>
  )
  return (
    <>
      {!enabled && keyField}
      {enabled && (
        <>
          <label htmlFor="collection-name-search" className="flex flex-col gap-1">
            {t("Find a collection by name")}
            <Input
              id="collection-name-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <div className="max-h-52 overflow-y-auto">
            {trail.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => navigate(trail.slice(0, -1))}>
                {t("Back")}
              </Button>
            )}
            {list.data?.ok
              ? visibleCollections.map((c) => (
                  <div key={c.key} className="flex items-center justify-between gap-2">
                    <label>
                      <input
                        type="checkbox"
                        checked={keys.includes(c.key)}
                        onChange={(e) =>
                          setValue(
                            (e.target.checked
                              ? [...keys, c.key]
                              : keys.filter((key) => key !== c.key)
                            ).join(", "),
                          )
                        }
                      />{" "}
                      {c.name}
                    </label>
                    {c.subcollectionCount > 0 && (
                      <Button size="sm" variant="ghost" onClick={() => navigate([...trail, c.key])}>
                        {t("Subcollections")}
                      </Button>
                    )}
                  </div>
                ))
              : list.data?.message && (
                  <WindowNotice
                    role="alert"
                    testId="settings-collection-list-error"
                    message={list.data.message}
                  />
                )}
            {list.data?.ok && visibleCollections.length === 0 && t("No matching collections")}
          </div>
          <details>
            <summary className="cursor-pointer">{t("Edit collection keys")}</summary>
            {keyField}
          </details>
        </>
      )}
      {status.error && (
        <WindowNotice
          role="alert"
          testId="settings-collection-status-error"
          message={status.error.message}
        />
      )}
      {list.error && (
        <WindowNotice
          role="alert"
          testId="settings-collections-error"
          message={list.error.message}
        />
      )}
      {save.error && (
        <WindowNotice
          key={save.submittedAt}
          role="alert"
          testId="settings-save-collections-error"
          message={save.error.message}
        />
      )}
      <Button
        className="self-start"
        data-testid="save-collections"
        size="sm"
        disabled={save.isPending || keys.join(",") === linked.join(",")}
        onClick={() => save.mutate({ projectId, collections: keys })}
      >
        {t("Save collections")}
      </Button>
    </>
  )
}
