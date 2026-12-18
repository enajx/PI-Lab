import type { AgentSessionOrigin } from "@pi-lab/local-db"

/**
 * What an Action needed item is about:
 * - `task-review`: a TODO item waits for the user's review (`#status/review`);
 * - `task-input`: its spec check asks questions ("Needs input");
 * - `task-blocked`: it is blocked by an open task;
 * - `issue-sync`: its GitHub issue sync has a conflict or an error;
 * - `agent-waiting`: an agent waits for a permission, an answer or a new turn;
 * - `routine-failed`: a routine's last run failed;
 * - `workflow-failed`: a project workflow's last run failed;
 * - `experiments-failed`: the experiments file lists failed runs;
 * - `deadline`: the project deadline is within {@link DEADLINE_WARNING_DAYS} days or past;
 * - `stale`: nothing happened in the project for {@link STALE_AFTER_DAYS} days.
 */
export const ATTENTION_KINDS = [
  "task-review",
  "task-input",
  "task-blocked",
  "issue-sync",
  "agent-waiting",
  "routine-failed",
  "workflow-failed",
  "experiments-failed",
  "deadline",
  "stale",
] as const

export type AttentionKind = (typeof ATTENTION_KINDS)[number]

/** Days before a project deadline from which it shows as an item. */
export const DEADLINE_WARNING_DAYS = 7

/** Days without activity after which a project shows as stale. */
export const STALE_AFTER_DAYS = 7

/** Where clicking an item goes. */
export type AttentionLink =
  | { to: "task"; relPath: string; taskKey: string }
  | {
      to: "agent"
      sessionId: string
      workspaceId: string | null
      agentId: string
      origin: AgentSessionOrigin
    }
  | { to: "routine"; automationId: string }
  | { to: "project" }

/** One thing in a project that waits on the user. */
export interface AttentionItem {
  /** Stable while the item is about the same thing; triage is kept by it. */
  key: string
  projectId: string
  projectName: string
  kind: AttentionKind
  title: string
  /** More about the item (the questions, the error, the deadline), or null. */
  detail: string | null
  /** The task's raw `#priority/` value, or null (only tasks have one). */
  priority: string | null
  /** Since when the item waits (ms), or null when unknown. */
  since: number | null
  link: AttentionLink
  /** Changes when the item changes, so a dismissed item shows again. */
  fingerprint: string
  /** How the user triaged it; null for an item that shows normally. */
  triage: { dismissed: boolean; snoozedUntil: number | null } | null
}
