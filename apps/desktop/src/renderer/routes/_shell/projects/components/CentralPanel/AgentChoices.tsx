/// <reference types="vite/client" />
import { getAgent } from "@pi-lab/shared/agents/catalog"
import { cn } from "@pi-lab/ui"
import { Bot, CheckCircle2, CircleHelp } from "lucide-react"
import claude from "../../../../../../../assets/icons/agents/claude.svg?url"
import codex from "../../../../../../../assets/icons/agents/codex.svg?url"
import gemini from "../../../../../../../assets/icons/agents/gemini.svg?url"
import omp from "../../../../../../../assets/icons/agents/omp.svg?url"
import opencode from "../../../../../../../assets/icons/agents/opencode.svg?url"
import pi from "../../../../../../../assets/icons/agents/pi.svg?url"
import { useTranslate } from "../../../../../i18n/language"
import { SetupActionDialog } from "../../../../../setup/SetupActionDialog"
import type { AgentOption } from "./useCentralPanel"

// Preset icons from Paradev (MIT, see assets/icons/agents/LICENSE).
const icons = new Map([
  ["codex", codex],
  ["claude-code", claude],
  ["gemini", gemini],
  ["pi", pi],
  ["omp", omp],
  ["opencode", opencode],
])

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
    <div className="grid grid-cols-3 gap-2 px-4 py-2">
      {Array.from(order, (id) => {
        const agent = byId.get(id)
        if (!agent) return null
        const icon = icons.get(id)
        return (
          <label
            key={id}
            data-available={agent.available}
            className={cn(
              "flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1.5 focus-within:ring-1",
              selected === id ? "border-primary bg-primary/5" : "border-border hover:bg-accent/40",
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
            {icon ? (
              <img
                src={icon}
                alt=""
                className={cn(
                  "size-4 shrink-0",
                  ["codex", "pi", "opencode"].includes(id) && "dark:invert",
                )}
              />
            ) : (
              <Bot aria-hidden className="size-4 shrink-0" />
            )}
            <span className="flex-1 truncate text-sm" title={agent.label}>
              {agent.label}
            </span>
            {!away &&
              (agent.available ? (
                <CheckCircle2
                  className="size-4 shrink-0 text-emerald-600"
                  aria-label={t("Detected")}
                />
              ) : (
                <CircleHelp
                  className="size-4 shrink-0 text-muted-foreground"
                  aria-label={t("Not detected")}
                />
              ))}
          </label>
        )
      })}
      {agents.length === 0 && (
        <p className="col-span-3 text-muted-foreground text-xs">
          {t("No agent harnesses are configured.")}
        </p>
      )}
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
