import type { Goal, GoalCommand } from "./protocol"

/** Claude Code and agy take goals as a chat command. Return the message that carries out a command. */
export function goalMessage(
  command: Exclude<GoalCommand, { action: "pause" }>,
  goal: Goal | null,
): string {
  if (command.action === "set") {
    if (command.tokenBudget) throw Error("This agent does not support a token budget for goals")
    return `/goal ${command.objective.trim()}`
  }
  if (!goal) throw Error("There is no goal")
  return command.action === "clear" ? "/goal clear" : `/goal ${goal.objective}`
}

/** The objective in a "/goal" message, typed or sent by the Goal mode. */
export function goalObjective(text: string): string | null {
  const objective = /^\/goal\s+(\S[\s\S]*)$/.exec(text.trim())?.[1] ?? null
  return objective === "clear" ? null : objective
}
