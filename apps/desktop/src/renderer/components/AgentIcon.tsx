/// <reference types="vite/client" />
import { cn } from "@pi-lab/ui"
import { Bot } from "lucide-react"
import claude from "../../../assets/icons/agents/claude.svg?url"
import codex from "../../../assets/icons/agents/codex.svg?url"
import gemini from "../../../assets/icons/agents/gemini.svg?url"
import omp from "../../../assets/icons/agents/omp.svg?url"
import opencode from "../../../assets/icons/agents/opencode.svg?url"
import pi from "../../../assets/icons/agents/pi.svg?url"

// Preset icons from Paradev (MIT, see assets/icons/agents/LICENSE).
export const icons = new Map([
  ["codex", codex],
  ["claude-code", claude],
  ["gemini", gemini],
  ["pi", pi],
  ["omp", omp],
  ["opencode", opencode],
])

/** Same agent icon in the launcher and the chat composer. */
export function AgentIcon({ id }: { id: string }) {
  const icon = icons.get(id)
  return icon ? (
    <img
      src={icon}
      alt=""
      className={cn("size-4 shrink-0", ["codex", "pi", "opencode"].includes(id) && "dark:invert")}
    />
  ) : (
    <Bot aria-hidden className="size-4 shrink-0" />
  )
}
