import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import {
  type Automation,
  automationRuns,
  automations,
  type PiLabDatabase,
  projects,
  routineCollections,
  routinePermissions,
  routineTriggers,
} from "@pi-lab/local-db"
import { nextOccurrence } from "@pi-lab/shared"
import { and, eq, gt, sql } from "drizzle-orm"
import {
  type EventDetails,
  type Source,
  sources,
  type Trigger,
  triggerSchema,
} from "../../shared/triggers"
import type { AppContext } from "../trpc/context"
import { resolveInsideDir } from "../trpc/files/files"
import { runAction } from "./actions"
import { dispatchAutomation } from "./dispatch"
import { observe } from "./sources"

const hour = 3600000
// A server restart is distinct from a machine reboot (ctx.bootId).
const instance = randomUUID()
const checking = new Map<string, Promise<void>>()
type Rule = { run: boolean; maxEvents: number; maxHours: number }
interface State {
  generation: string
  instance: string
  checkedAt: number | null
  seen: Record<string, string>
  offlineJobs?: Record<string, number>
  missed: EventDetails[]
  rule: Rule | null
  error: string | null
  retryAt: number
}

export function readTrigger(db: PiLabDatabase, id: string): Trigger | null {
  const row = db
    .select({ config: routineTriggers.config })
    .from(routineTriggers)
    .where(eq(routineTriggers.id, id))
    .get()
  return row ? triggerSchema.parse(JSON.parse(row.config)) : null
}

/** Change the cadence while preserving the checkpoint and pending events. */
export function setCheckInterval(db: PiLabDatabase, id: string, intervalMinutes: number) {
  const trigger = readTrigger(db, id)
  if (!trigger || trigger.source === "time")
    throw Error("This routine does not have a check interval.")
  db.update(routineTriggers)
    .set({ config: JSON.stringify({ ...trigger, intervalMinutes }) })
    .where(eq(routineTriggers.id, id))
    .run()
}

function initialState(): State {
  return {
    generation: randomUUID(),
    instance,
    checkedAt: null,
    seen: {},
    missed: [],
    rule: null,
    error: null,
    retryAt: 0,
  }
}

export function configure(db: PiLabDatabase, id: string, trigger: Trigger | null) {
  if (!trigger) {
    db.delete(routineTriggers).where(eq(routineTriggers.id, id)).run()
    return
  }
  const values = { config: JSON.stringify(trigger), state: JSON.stringify(initialState()) }
  db.insert(routineTriggers)
    .values({ id, ...values })
    .onConflictDoUpdate({ target: routineTriggers.id, set: values })
    .run()
}

function readState(db: PiLabDatabase, id: string): State {
  const row = db
    .select({ state: routineTriggers.state })
    .from(routineTriggers)
    .where(eq(routineTriggers.id, id))
    .get()
  if (!row) throw Error("Routine no longer exists.")
  return JSON.parse(row.state)
}
function writeState(db: PiLabDatabase, id: string, state: State) {
  db.update(routineTriggers)
    .set({ state: JSON.stringify(state) })
    .where(eq(routineTriggers.id, id))
    .run()
}

export function states(db: PiLabDatabase) {
  return db
    .select()
    .from(routineTriggers)
    .all()
    .map((row) => {
      const { missed, rule, error, checkedAt }: State = JSON.parse(row.state)
      return { id: row.id, missed, rule, error, checkedAt }
    })
}

function allowed(db: PiLabDatabase, source: Source) {
  return (
    db.select().from(routinePermissions).where(eq(routinePermissions.source, source)).get()
      ?.allowed ?? source === "time"
  )
}
export function settings(db: PiLabDatabase) {
  const permissions: Record<string, boolean> = Object.fromEntries(
    sources.map((source) => [source, allowed(db, source)]),
  )
  const collections: Record<string, string[]> = Object.fromEntries(
    db
      .select()
      .from(routineCollections)
      .all()
      .map((row) => [row.projectId, row.keys]),
  )
  return { permissions, collections }
}
export function setPermission(db: PiLabDatabase, source: Source, value: boolean) {
  db.insert(routinePermissions)
    .values({ source, allowed: value })
    .onConflictDoUpdate({ target: routinePermissions.source, set: { allowed: value } })
    .run()
}
export function setCollections(db: PiLabDatabase, projectId: string, keys: string[]) {
  const values = { keys: [...new Set(keys)] }
  db.insert(routineCollections)
    .values({ projectId, ...values })
    .onConflictDoUpdate({ target: routineCollections.projectId, set: values })
    .run()
}

function remaining(db: PiLabDatabase, id: string, trigger: Trigger) {
  const runs = db
    .select({ count: sql<number>`count(*)` })
    .from(automationRuns)
    .where(
      and(eq(automationRuns.automationId, id), gt(automationRuns.createdAt, Date.now() - hour)),
    )
    .get()
  return trigger.maxRuns - (runs?.count ?? 0)
}

function stopped(db: PiLabDatabase, automation: Automation, trigger: Trigger) {
  if (!trigger.stopFile) return false
  const project = db.select().from(projects).where(eq(projects.id, automation.projectId)).get()
  return !project || existsSync(resolveInsideDir(project.repoPath, trigger.stopFile))
}

function checkAccess(db: PiLabDatabase, automation: Automation, trigger: Trigger) {
  if (!allowed(db, trigger.source)) throw Error("Allow this source in Settings → Triggers.")
  if (
    trigger.source === "zotero" &&
    !settings(db).collections[automation.projectId]?.includes(trigger.watch)
  )
    throw Error("Associate this Zotero collection with the project first.")
}

export function forget(db: PiLabDatabase, id: string) {
  writeState(db, id, { ...readState(db, id), rule: null })
}

/** Clear a reviewed batch synchronously before launching. A second click cannot replay it. */
export async function decide(
  ctx: AppContext,
  automation: Automation,
  input: Rule & { remember: boolean },
) {
  const { db } = ctx
  const { id } = automation
  const state = readState(db, id)
  const trigger = readTrigger(db, id)
  if (!trigger || !state.missed.length) throw Error("No events awaiting a decision.")
  if (input.run) {
    checkAccess(db, automation, trigger)
    if (stopped(db, automation, trigger)) throw Error(`Remove ${trigger.stopFile} before running.`)
    if (!automation.enabled && trigger.source !== "time")
      throw Error("Enable this routine before running it.")
    if (remaining(db, id, trigger) <= 0) throw Error("Hourly run limit reached. Try again later.")
  }
  if (trigger.source === "time") state.error = null
  const events = state.missed
  state.missed = []
  if (input.remember)
    state.rule = { run: input.run, maxEvents: input.maxEvents, maxHours: input.maxHours }
  writeState(db, id, state)
  if (input.run) await runAction(ctx, automation, Date.now(), trigger, events)
}

/** Preserve the original dispatch path for schedules created before trigger support. */
export async function fireRoutine(
  ctx: AppContext,
  args: { automation: Automation; scheduledFor: number },
  manual: boolean,
) {
  const { automation, scheduledFor } = args
  const { db } = ctx
  const trigger = readTrigger(db, automation.id)
  if (!trigger) {
    if (!allowed(db, "time")) throw Error("Time triggers are disabled.")
    return dispatchAutomation(ctx, args)
  }
  checkAccess(db, automation, trigger)
  if (!manual && trigger.source !== "time") return null
  const state = readState(db, automation.id)
  if (stopped(db, automation, trigger)) {
    const error = `Stopped while ${trigger.stopFile} exists.`
    writeState(db, automation.id, { ...state, error })
    if (manual) throw Error(error)
    return null
  }
  if (state.error && !state.missed.length) writeState(db, automation.id, { ...state, error: null })
  if (remaining(db, automation.id, trigger) <= 0) {
    const error = "Hourly run limit reached."
    writeState(db, automation.id, { ...readState(db, automation.id), error })
    throw Error(error)
  }
  const date = new Date(scheduledFor).toISOString()
  return runAction(ctx, automation, scheduledFor, trigger, [
    { title: manual ? automation.name : date, scheduledFor: date },
  ])
}

/** Called before legacy skip-on-restart reconciliation advances the clock.
 * Keep at most 100 timestamps and require a fresh decision for larger gaps. */
export async function missedTimes(ctx: AppContext, automation: Automation, now: number) {
  const { id, nextRunAt } = automation
  const { db } = ctx
  if (nextRunAt === null || nextRunAt > now || !allowed(db, "time")) return
  const trigger = readTrigger(db, id)
  if (trigger?.source !== "time" || stopped(db, automation, trigger)) return
  const state = readState(db, id)
  const alreadyPending = state.missed.length > 0
  let at: number | null = nextRunAt
  while (at !== null && at <= now && state.missed.length < 100) {
    const date = new Date(at).toISOString()
    state.missed.push({ title: date, scheduledFor: date })
    at =
      nextOccurrence(automation.recurrenceRule, {
        after: new Date(at),
        startAt: new Date(automation.startAt),
        timezone: automation.timezone,
      })?.getTime() ?? null
  }
  const truncated = at !== null && at <= now
  if (truncated) state.error = "More than 100 missed times. Only the first 100 are included."
  const rule = state.rule
  writeState(db, id, state)
  if (
    rule &&
    !alreadyPending &&
    !truncated &&
    now - nextRunAt <= rule.maxHours * hour &&
    state.missed.length <= rule.maxEvents &&
    (!rule.run || remaining(db, id, trigger) > 0)
  ) {
    await decide(ctx, automation, { ...rule, remember: true })
  }
}

function matches(trigger: Trigger, event: EventDetails) {
  if (
    trigger.source === "agent" &&
    trigger.action === "message" &&
    event.sessionId === trigger.target
  )
    return false
  const text = Object.values(event).join("\n").toLowerCase()
  return (
    text.includes(trigger.contains.toLowerCase()) &&
    (!trigger.exclude || !text.includes(trigger.exclude.toLowerCase()))
  )
}

async function check(ctx: AppContext, automation: Automation, trigger: Trigger, minuteMs: number) {
  const { db } = ctx
  const { id } = automation
  const now = Date.now()
  const state = readState(db, id)
  const restarted = state.instance !== instance
  if (
    state.missed.length ||
    state.retryAt > now ||
    (!restarted &&
      state.checkedAt !== null &&
      now - state.checkedAt < trigger.intervalMinutes * minuteMs)
  )
    return
  const project = db.select().from(projects).where(eq(projects.id, automation.projectId)).get()
  if (!project || project.archivedAt !== null) return
  const current = () =>
    readTrigger(db, id) !== null &&
    readState(db, id).generation === state.generation &&
    db
      .select()
      .from(automations)
      .where(
        and(
          eq(automations.id, id),
          eq(automations.enabled, true),
          eq(automations.updatedAt, automation.updatedAt),
        ),
      )
      .get() &&
    allowed(db, trigger.source)
  try {
    checkAccess(db, automation, trigger)
    const environment =
      trigger.source === "label" || trigger.source === "ci" || trigger.source === "experiment"
        ? await ctx.getAgentLaunchEnvironment()
        : {}
    const warnings: string[] = []
    const seen: Record<string, string> = {}
    // Only failed probes carry restart review forward. A running job clears its entry.
    const offlineJobs: Record<string, number> = {}
    const snapshot = await observe(
      db,
      project,
      trigger,
      environment,
      state.seen,
      (message, key) => {
        warnings.push(message)
        if (!key) return
        const since = state.offlineJobs?.[key] ?? (restarted ? state.checkedAt : null)
        if (since !== null) offlineJobs[key] = since
      },
      (id) => {
        seen.issueCursor = id
      },
    )
    // A poll may finish after a pause, a permission change or an edit.
    if (!current()) return
    checkAccess(db, automation, trigger)
    const changes: EventDetails[] = []
    const missed: EventDetails[] = []
    let oldest = state.checkedAt ?? now
    for (const [key, event] of Object.entries(snapshot)) {
      seen[key] = event.status ?? ""
      const previous =
        state.seen[key] ??
        (trigger.source === "task" && event.id
          ? state.seen[`task:${event.title}:${key.split(":").at(-1)}`]
          : undefined)
      const changed =
        trigger.source === "task"
          ? previous !== undefined && previous !== trigger.watch && event.status === trigger.watch
          : previous === undefined
      if (state.checkedAt === null || !changed || !matches(trigger, event)) continue
      const since = state.offlineJobs?.[key]
      if (restarted || since !== undefined) {
        oldest = Math.min(oldest, since ?? oldest)
        missed.push(event)
      } else changes.push(event)
    }
    const elapsed = now - oldest
    const rule = readState(db, id).rule
    const next: State = {
      ...initialState(),
      generation: state.generation,
      checkedAt: now,
      seen,
      offlineJobs,
      rule,
      error: warnings.join(" ") || null,
    }
    if (stopped(db, automation, trigger)) {
      next.error = `Stopped while ${trigger.stopFile} exists.`
      writeState(db, id, next)
      return
    }
    const groups = trigger.group && changes.length ? [changes] : changes.map((event) => [event])
    if (missed.length) {
      if (!rule || missed.length > rule.maxEvents || elapsed > rule.maxHours * hour) {
        next.missed = missed
      } else if (rule.run) {
        if (remaining(db, id, trigger) <= 0) next.missed = missed
        else groups.unshift(missed)
      }
    }
    // Persist the checkpoint before any side effects.
    const available = Math.max(0, remaining(db, id, trigger))
    if (groups.length > available)
      next.error = `Hourly run limit reached. Skipped ${groups.length - available} runs.`
    writeState(db, id, next)
    for (const [index, events] of groups.slice(0, available).entries()) {
      if (!current() || stopped(db, automation, trigger) || remaining(db, id, trigger) <= 0) return
      checkAccess(db, automation, trigger)
      await runAction(ctx, automation, now + index, trigger, events)
    }
  } catch (error) {
    if (!current()) return
    writeState(db, id, {
      ...readState(db, id),
      retryAt: now + trigger.intervalMinutes * minuteMs,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** Take the baseline before returning from save, resume or permission grant. */
export async function initialize(ctx: AppContext, automation: Automation) {
  const { db } = ctx
  const trigger = readTrigger(db, automation.id)
  if (!trigger || trigger.source === "time" || !automation.enabled || !allowed(db, trigger.source))
    return
  const state = readState(db, automation.id)
  if (state.missed.length) return
  writeState(db, automation.id, { ...initialState(), rule: state.rule })
  await poll(ctx, automation, trigger, 60000)
}

export function assertReviewed(db: PiLabDatabase, id: string) {
  if (readState(db, id).missed.length)
    throw Error("Run or skip the missed events before editing this routine.")
}

export async function initializeSource(
  ctx: AppContext,
  source: Source,
  changed?: { projectId: string; keys: Set<string> },
) {
  const rows = ctx.db
    .select({ automation: automations, config: routineTriggers.config })
    .from(automations)
    .innerJoin(routineTriggers, eq(automations.id, routineTriggers.id))
    .where(eq(automations.enabled, true))
    .all()
  await Promise.all(
    rows
      .filter((row) => {
        const trigger = triggerSchema.parse(JSON.parse(row.config))
        return (
          trigger.source === source &&
          (!changed ||
            (row.automation.projectId === changed.projectId && changed.keys.has(trigger.watch)))
        )
      })
      .map((row) => initialize(ctx, row.automation)),
  )
}

async function poll(ctx: AppContext, automation: Automation, trigger: Trigger, minuteMs: number) {
  const pending = check(ctx, automation, trigger, minuteMs)
  checking.set(automation.id, pending)
  try {
    await pending
  } finally {
    if (checking.get(automation.id) === pending) checking.delete(automation.id)
  }
}

/** Independent polls keep slow remote checks from blocking local routines or the clock. */
export async function pollTriggers(ctx: AppContext, minuteMs: number) {
  const { db } = ctx
  const rows = db
    .select({ automation: automations, config: routineTriggers.config })
    .from(automations)
    .innerJoin(routineTriggers, eq(automations.id, routineTriggers.id))
    .where(eq(automations.enabled, true))
    .all()
  await Promise.all(
    rows.map(async ({ automation, config }) => {
      const trigger = triggerSchema.parse(JSON.parse(config))
      if (trigger.source === "time" || checking.has(automation.id) || !allowed(db, trigger.source))
        return
      await poll(ctx, automation, trigger, minuteMs)
    }),
  )
}
