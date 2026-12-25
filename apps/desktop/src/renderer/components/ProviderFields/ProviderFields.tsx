import {
  getProviderPreset,
  providerAgentBaseUrl,
  providerKeyId,
  providerPresetsFor,
} from "@pi-lab/shared/providers/catalog"
import { Button, cn } from "@pi-lab/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { useTranslate } from "../../i18n/language"
import { WindowNotice } from "../../notifications/WindowNotice"
import { useTRPC } from "../../trpc/react"

/** The provider fields an agent saves in its launch defaults. */
export interface ProviderFieldValues {
  provider?: string
  providerUrl?: string
  model?: string
}

/**
 * Provider, address, key and model for an agent that runs on a model
 * provider's API (OpenCode, and Claude Code and Codex with "Other provider"),
 * in the setup wizard and in Settings. Only the presets the agent can use are
 * listed. Keys are sent to the PI Lab server once and never come back; a
 * Custom key belongs to the address it was saved for. A saved key can be
 * replaced or removed. The model list is read by the server from the provider
 * (`providers.models`), and any model can also be typed.
 */
export function ProviderFields({
  agentId,
  agentLabel,
  configured,
  compact,
  onSave,
}: {
  agentId: string
  agentLabel: string
  configured: ProviderFieldValues
  /** Smaller fields, for the setup wizard's agent card. */
  compact: boolean
  onSave: (patch: ProviderFieldValues) => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const preset = configured.provider ? getProviderPreset(configured.provider) : undefined
  const keys = useQuery(trpc.providers.keys.queryOptions())
  // Null for Custom with no address yet: its key is saved for an address.
  const keyId = preset ? providerKeyId(preset.id, configured.providerUrl) : null
  const keySaved = keyId !== null && (keys.data?.[keyId] ?? false)
  const [url, setUrl] = useState(configured.providerUrl ?? "")
  useEffect(() => setUrl(configured.providerUrl ?? ""), [configured.providerUrl])
  const [model, setModel] = useState(configured.model ?? "")
  useEffect(() => setModel(configured.model ?? ""), [configured.model])
  const [apiKey, setApiKey] = useState("")
  const [replacingKey, setReplacingKey] = useState(false)
  const keyChanged = async () => {
    setApiKey("")
    setReplacingKey(false)
    await queryClient.invalidateQueries({ queryKey: trpc.providers.keys.queryKey() })
    await queryClient.invalidateQueries({ queryKey: trpc.providers.models.queryKey() })
    await queryClient.invalidateQueries({ queryKey: trpc.setup.harnesses.queryKey() })
  }
  const saveKey = useMutation(trpc.providers.saveKey.mutationOptions({ onSuccess: keyChanged }))
  const removeKey = useMutation(trpc.providers.removeKey.mutationOptions({ onSuccess: keyChanged }))
  const baseUrl = preset ? providerAgentBaseUrl(agentId, preset.id, configured.providerUrl) : null
  // Custom providers may or may not take a key; the key field is offered for them
  // too, once the address it belongs to is entered.
  const takesKey =
    keyId !== null && preset !== undefined && (preset.needsKey || preset.id === "custom")
  const models = useQuery(
    trpc.providers.models.queryOptions(
      { agentId, providerId: preset?.id ?? "custom", providerUrl: configured.providerUrl ?? "" },
      {
        enabled: preset !== undefined && baseUrl !== null && (keySaved || !preset.needsKey),
        retry: false,
        staleTime: 60_000,
      },
    ),
  )
  const field = cn(
    "rounded border border-border bg-background px-2 text-xs",
    compact ? "min-w-0 flex-1 py-1" : "w-64 py-1.5",
  )
  const row = compact
    ? "mt-2 flex items-center gap-2 text-xs"
    : "flex items-center justify-between gap-4 px-4 py-2 text-sm"
  const listId = `provider-models-${agentId}`
  return (
    <div data-testid={`provider-fields-${agentId}`}>
      <label className={row}>
        <span className="shrink-0">{t("Provider")}</span>
        <select
          aria-label={`${agentLabel} ${t("provider")}`}
          // A provider this agent cannot use shows as not chosen.
          value={
            preset && providerPresetsFor(agentId).some((option) => option.id === preset.id)
              ? preset.id
              : ""
          }
          // A model of the previous provider would not fit the new one.
          onChange={(event) => onSave({ provider: event.target.value, model: "" })}
          className={field}
        >
          <option value="" disabled>
            {t("Choose a provider")}
          </option>
          {providerPresetsFor(agentId).map((option) => (
            <option key={option.id} value={option.id}>
              {t(option.label)}
            </option>
          ))}
        </select>
      </label>
      {preset?.id === "custom" ? (
        <label className={row}>
          <span className="shrink-0">{t("Address")}</span>
          <input
            aria-label={`${agentLabel} ${t("provider address")}`}
            // Claude Code needs an Anthropic-style address, the others an OpenAI-style one.
            placeholder={agentId === "claude-code" ? "https://…/anthropic" : "https://…/v1"}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            onBlur={() => {
              if (url.trim() !== (configured.providerUrl ?? "")) onSave({ providerUrl: url.trim() })
            }}
            className={field}
          />
        </label>
      ) : null}
      {takesKey && keySaved && !replacingKey && preset ? (
        <div className={cn(row, "justify-end")}>
          <button
            type="button"
            className="text-muted-foreground text-xs underline underline-offset-4"
            onClick={() => setReplacingKey(true)}
          >
            {t("API key saved · replace")}
          </button>
          <button
            type="button"
            data-testid={`provider-key-remove-${agentId}`}
            className="text-muted-foreground text-xs underline underline-offset-4"
            disabled={removeKey.isPending}
            onClick={() =>
              removeKey.mutate({
                providerId: preset.id,
                providerUrl: configured.providerUrl ?? "",
              })
            }
          >
            {t("Remove key")}
          </button>
        </div>
      ) : null}
      {takesKey && (!keySaved || replacingKey) && preset ? (
        <div className={row}>
          <input
            aria-label={`${t(preset.label)} ${t("API key")}`}
            type="password"
            autoComplete="off"
            placeholder={preset.needsKey ? t("API key") : t("API key (optional)")}
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            className={field}
          />
          <Button
            type="button"
            size="sm"
            data-testid={`provider-key-save-${agentId}`}
            disabled={saveKey.isPending || apiKey.trim().length === 0}
            onClick={() => {
              // A Custom key belongs to the address in the field, which may
              // not be saved yet (Save clicked right after editing it).
              const address = preset.id === "custom" ? url.trim() : ""
              if (preset.id === "custom" && address !== (configured.providerUrl ?? "")) {
                onSave({ providerUrl: address })
              }
              saveKey.mutate({ providerId: preset.id, providerUrl: address, apiKey })
            }}
          >
            {t("Save")}
          </Button>
        </div>
      ) : null}
      {preset ? (
        <label className={row}>
          <span className="shrink-0">{t("Model")}</span>
          <input
            aria-label={`${agentLabel} ${t("model")}`}
            list={listId}
            placeholder={t("Pick or type a model")}
            value={model}
            onChange={(event) => setModel(event.target.value)}
            onBlur={() => {
              if (model.trim() !== (configured.model ?? "")) onSave({ model: model.trim() })
            }}
            className={field}
          />
          <datalist id={listId}>
            {(models.data ?? []).map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>
        </label>
      ) : null}
      {models.isFetching ? (
        <p className={cn("text-muted-foreground text-xs", compact ? "mt-1" : "px-4")}>
          {t("Loading the model list…")}
        </p>
      ) : null}
      {models.error || saveKey.error || removeKey.error ? (
        <WindowNotice
          role="alert"
          testId={`provider-error-${agentId}`}
          message={
            saveKey.error?.message ??
            removeKey.error?.message ??
            `${models.error?.message ?? ""} ${t("You can type the model name.")}`
          }
        />
      ) : null}
    </div>
  )
}
