/// <reference types="vite/client" />
import { getAgent } from "@pi-lab/shared/agents/catalog"
import { cn } from "@pi-lab/ui"
import { CheckCircle2, CircleHelp } from "lucide-react"
import { AgentIcon, icons } from "../../../../../components/AgentIcon"
import { useTranslate } from "../../../../../i18n/language"
import { SetupActionDialog } from "../../../../../setup/SetupActionDialog"
import type { AgentOption } from "./useCentralPanel"

/** Use the launcher's visual order only here. Keep additional agents after the built-ins. */
export function AgentChoices({
  agents,
  selected,
  away,
  onSelect,
  onMissing,
}: {
  agents: AgentOption[]
  selected: string
  away: boolean
  onSelect: (agentId: string) => void
  onMissing: (agent: AgentOption) => void
}) {
  const t = useTranslate()
  const byId = new Map(agents.map((agent) => [agent.id, agent]))
  const order = new Set([...icons.keys(), ...byId.keys()])
  return (
    // Two columns in a small window, so the names still fit.
    <div className="@container">
      <div className="grid grid-cols-2 gap-2 px-3.5 py-3 @min-[22rem]:grid-cols-3">
        {Array.from(order, (id) => {
          const agent = byId.get(id)
          if (!agent) return null
          return (
            <label
              key={id}
              data-available={agent.available}
              className={cn(
                "flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md border px-1.5 py-[0.4rem] [&>img]:size-3.5 focus-within:ring-1",
                selected === id
                  ? "border-primary bg-primary/5"
                  : "border-border hover:bg-accent/40",
              )}
            >
              <input
                type="radio"
                name="agent"
                aria-label={agent.label}
                value={id}
                checked={selected === id}
                onChange={() => onSelect(id)}
                onClick={() => {
                  if (!away && !agent.available) onMissing(agent)
                }}
                className="sr-only"
              />
              <AgentIcon id={id} />
              <span className="flex-1 truncate text-[11px] tracking-tight" title={agent.label}>
                {agent.label}
              </span>
              {!away &&
                (agent.available ? (
                  <CheckCircle2
                    className="size-3 shrink-0 text-emerald-600"
                    aria-label={t("Detected")}
                  />
                ) : (
                  <CircleHelp
                    className="size-3 shrink-0 text-muted-foreground"
                    aria-label={t("Not detected")}
                  />
                ))}
            </label>
          )
        })}
        {agents.length === 0 && (
          <p className="col-span-full text-muted-foreground text-xs">
            {t("No agent harnesses are configured.")}
          </p>
        )}
      </div>
    </div>
  )
}

/** Show the actual command or path checked, including a user override. */
export function MissingAgentHelp({ agent, onClose }: { agent: AgentOption; onClose: () => void }) {
  const t = useTranslate()
  const command = getAgent(agent.id)?.installCommands?.[0]
  const absolute = /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(agent.executable)
  return (
    <SetupActionDialog
      title={`${agent.label} · ${t("Not detected")}`}
      pending={false}
      onClose={onClose}
    >
      <div className="space-y-3 text-sm">
        <p>
          {absolute ? t("Executable path checked") : t("Command checked on the shell PATH")}
          <code dir="ltr" className="mt-1 block select-text break-all rounded bg-muted p-2 text-xs">
            {agent.executable}
          </code>
        </p>
        {command && (
          <p>
            {t("Install it with:")}
            <code
              dir="ltr"
              className="mt-1 block select-text break-all rounded bg-muted p-2 text-xs"
            >
              {command}
            </code>
          </p>
        )}
        <p className="text-muted-foreground text-xs">
          {t("Set the executable path in Settings → Agents & worktrees.")}
        </p>
      </div>
    </SetupActionDialog>
  )
}
