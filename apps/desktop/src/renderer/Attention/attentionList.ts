import { TASK_PRIORITY_LEVELS, type TaskPriorityFormat } from "@pi-lab/local-db/editor-settings"
import { ATTENTION_KINDS, type AttentionItem, type AttentionKind } from "../../shared/attention"
import type { AttentionGrouping } from "../preferences/preferences"
import { taskPriorityLevel } from "../routes/_shell/science/components/ScienceTasks/taskMeta"

/** An item with the machine it came from (null for this Mac's server). */
export interface MachineItem extends AttentionItem {
  machineId: string | null
  machineName: string | null
}

export type WaitingAgent = MachineItem & { link: Extract<MachineItem["link"], { to: "agent" }> }

/** The footer, Threads and Lab all follow untriaged permissions and questions. */
export function isWaitingAgent(item: MachineItem): item is WaitingAgent {
  return (
    item.triage === null &&
    item.kind === "agent-waiting" &&
    item.link.to === "agent" &&
    (item.detail === "question" || item.detail === "permission")
  )
}

/** The id of an item's project across machines: `<machine id or "local">/<project id>`. */
export function projectScopeId(item: Pick<MachineItem, "machineId" | "projectId">): string {
  return `${item.machineId ?? "local"}/${item.projectId}`
}

/** What the list shows. */
export interface AttentionFilter {
  /** Project scope ids to show; empty shows every project. */
  projects: readonly string[]
  /** One kind to show, or null for every kind. */
  kind: AttentionKind | null
  /** Words that must all appear in the title, detail or project name (any case). */
  search: string
  /** False: the inbox (items not triaged); true: only dismissed and snoozed items. */
  triaged: boolean
}

/** The items the filter keeps. */
export function filterItems(items: readonly MachineItem[], filter: AttentionFilter): MachineItem[] {
  const projects = new Set(filter.projects)
  const words = filter.search.toLowerCase().split(/\s+/).filter(Boolean)
  return items.filter((item) => {
    if ((item.triage !== null) !== filter.triaged) return false
    if (projects.size > 0 && !projects.has(projectScopeId(item))) return false
    if (filter.kind !== null && item.kind !== filter.kind) return false
    const text = `${item.title}\n${item.detail ?? ""}\n${item.projectName}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

/** Sort rank of an item's priority: urgent first, items without a known level last. */
function priorityRank(item: MachineItem, format: TaskPriorityFormat): number {
  const level = taskPriorityLevel(item.priority, format)
  return level === null ? TASK_PRIORITY_LEVELS.length : TASK_PRIORITY_LEVELS.indexOf(level)
}

/**
 * Most urgent first: by priority (urgent to low, then none), then the item
 * waiting longest, then items with no time, then by project and title.
 */
export function sortItems(
  items: readonly MachineItem[],
  format: TaskPriorityFormat,
): MachineItem[] {
  return [...items].sort(
    (a, b) =>
      priorityRank(a, format) - priorityRank(b, format) ||
      (a.since ?? Number.POSITIVE_INFINITY) - (b.since ?? Number.POSITIVE_INFINITY) ||
      a.projectName.localeCompare(b.projectName) ||
      a.title.localeCompare(b.title),
  )
}

/** A group of the list: its key, its heading (a project or kind name) and its items. */
export interface AttentionGroup {
  key: string
  label: string
  /** The machine of a project group, when it is not this Mac. */
  machineName: string | null
  items: MachineItem[]
}

/**
 * Sorted items in groups: by project (projects by name), by kind (in
 * {@link ATTENTION_KINDS} order), or one group of all. Items keep their order.
 */
export function groupItems(
  items: readonly MachineItem[],
  grouping: AttentionGrouping,
): AttentionGroup[] {
  if (grouping === "none") {
    return items.length ? [{ key: "all", label: "", machineName: null, items: [...items] }] : []
  }
  const groups = new Map<string, AttentionGroup>()
  for (const item of items) {
    const key = grouping === "project" ? projectScopeId(item) : item.kind
    const group = groups.get(key) ?? {
      key,
      label: grouping === "project" ? item.projectName : item.kind,
      machineName: grouping === "project" ? item.machineName : null,
      items: [],
    }
    group.items.push(item)
    groups.set(key, group)
  }
  const list = [...groups.values()]
  return grouping === "project"
    ? list.sort((a, b) => a.label.localeCompare(b.label) || a.key.localeCompare(b.key))
    : list.sort(
        (a, b) =>
          ATTENTION_KINDS.indexOf(a.key as AttentionKind) -
          ATTENTION_KINDS.indexOf(b.key as AttentionKind),
      )
}
