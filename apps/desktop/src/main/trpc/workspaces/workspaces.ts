import { existsSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { dirname, join, relative } from "node:path"
import {
  getAgentSettingsOrDefaults,
  type PiLabDatabase,
  projects,
  type Workspace,
  type Worktree,
  workspaces,
  worktrees,
} from "@pi-lab/local-db"
import { portBaseForSlot } from "@pi-lab/port-scanner"
import { buildLaunchArgv, getAgent } from "@pi-lab/shared"
import { TRPCError } from "@trpc/server"
import { and, eq, ne } from "drizzle-orm"
import { z } from "zod"
import { spawnWithChatSearch } from "../../../server/agentChatSearch"
import { HOOK_DIR_VARIABLE } from "../../chat/hookLaunch"
import { addWorktree, type GitChange, GitError, isGitRepo, removeWorktree, status } from "../../git"
import { apiKeyLaunchEnvironment, applyAuthEnvironment } from "../../setup/apiKeyEnvironment"
import { withAgentLaunchGuard } from "../agentLaunchGuard"
import { getOrCreateBranchWorkspace } from "../sessions/sessions"
import { publicProcedure, router } from "../trpc"
import { managedWorktreePath } from "./worktreePath"

/**
 * Workspaces router — a workspace is an agent/editing context within a project,
 * rooted either in its own git worktree (`kind: "worktree"`) or on the project's
 * primary checkout via a branch (`kind: "branch"`). The router owns the git ⇄ DB
 * choreography (create the checkout, then the rows; remove the rows, then the
 * checkout) and launches external CLI agents into the workspace's working dir
 * through the terminal layer.
 */

const createInput = z.object({
  projectId: z.string().min(1),
  kind: z.enum(["worktree", "branch"]),
  name: z.string().min(1),
  /** Branch to operate on. Defaults to a slug of `name` for worktrees. */
  branch: z.string().min(1).optional(),
  /** Branch a new worktree forks from. Defaults to the project's default branch. */
  baseBranch: z.string().min(1).optional(),
})

const idInput = z.object({ id: z.string().min(1) })
const projectIdInput = z.object({ projectId: z.string().min(1) })

const launchAgentInput = z.object({
  workspaceId: z.string().min(1),
  agentId: z.string().min(1),
  /** Cols/rows for the PTY the agent runs in. */
  cols: z.number().int().positive().default(80),
  rows: z.number().int().positive().default(24),
})

const spawnTerminalInput = z.object({
  workspaceId: z.string().min(1),
  /** Cols/rows for the PTY the shell runs in. */
  cols: z.number().int().positive(),
  rows: z.number().int().positive(),
})

/** A login shell is the sensible default when spawning a plain workspace terminal. */
const DEFAULT_SHELL = process.env.SHELL ?? "/bin/bash"

/** A workspace plus the worktree row backing it (null for branch workspaces). */
export interface WorkspaceWithWorktree {
  workspace: Workspace
  worktree: Worktree | null
}

/** Recognize a violation of the "one branch-workspace per project" partial index. */
export function isBranchUniquenessViolation(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const message = error.message.toLowerCase()
  return (
    message.includes("ux_one_branch_workspace_per_project") ||
    (message.includes("unique constraint failed") && message.includes("workspaces"))
  )
}

/** Inputs to {@link createWorkspace}, the plain workspace-creation routine. */
export interface CreateWorkspaceArgs {
  projectId: string
  kind: "worktree" | "branch"
  name: string
  /** Branch to operate on. Defaults to the project's default branch (branch) or `name` (worktree). */
  branch?: string
  /** Branch a new worktree forks from. Defaults to the project's default branch. */
  baseBranch?: string
}

/** Choose an unused localhost range across all projects inside the insert transaction. */
function availablePortBase(db: Pick<PiLabDatabase, "select">): number {
  const used = new Set(
    db
      .select({ portBase: workspaces.portBase })
      .from(workspaces)
      .all()
      .map(({ portBase }) => portBase),
  )
  for (let slot = 0; ; slot += 1) {
    const base = portBaseForSlot(slot)
    if (!used.has(base)) return base
  }
}

/**
 * Create a workspace and its backing git checkout — the choreography shared by
 * the `create` procedure and the start-agent-session flow.
 *
 * For `kind: "worktree"` we compute a managed worktree path under the data dir,
 * `git worktree add` a fresh branch there, and insert matching `worktrees` +
 * `workspaces` rows. For `kind: "branch"` we insert a single workspace on the
 * project's primary checkout; the schema's partial unique index enforces one
 * branch-workspace per project, surfaced here as a clean CONFLICT. Either way a
 * `portBase` is reserved from the unused localhost ranges in the insert
 * transaction, so deletion and concurrent creation cannot reuse a live range.
 */
export async function createWorkspace(
  db: PiLabDatabase,
  args: CreateWorkspaceArgs,
): Promise<WorkspaceWithWorktree> {
  const project = db.select().from(projects).where(eq(projects.id, args.projectId)).get()
  if (!project) {
    throw new TRPCError({ code: "NOT_FOUND", message: `No project ${args.projectId}` })
  }
  if (args.kind === "worktree" && !(await isGitRepo(project.repoPath))) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Git worktrees are unavailable for this folder. Initialize Git first.",
    })
  }

  if (args.kind === "branch") {
    const branch = args.branch ?? project.defaultBranch ?? "main"
    try {
      const workspace = db.transaction(
        (tx) =>
          tx
            .insert(workspaces)
            .values({
              projectId: project.id,
              kind: "branch",
              name: args.name,
              branch,
              portBase: availablePortBase(tx),
            })
            .returning()
            .get(),
        { behavior: "immediate" },
      )
      return { workspace, worktree: null }
    } catch (error) {
      if (isBranchUniquenessViolation(error)) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `Project ${project.id} already has a branch workspace`,
          cause: error,
        })
      }
      throw error
    }
  }

  // kind === "worktree"
  const branch = args.branch ?? args.name
  const baseBranch = args.baseBranch ?? project.defaultBranch ?? undefined
  const worktreeDir = managedWorktreePath(project.id, branch)

  // Ensure the parent namespace dir exists; `git worktree add` creates the leaf
  // checkout itself but not intermediate directories.
  await mkdir(dirname(worktreeDir), { recursive: true })

  try {
    await addWorktree(project.repoPath, worktreeDir, branch, baseBranch)
  } catch (error) {
    if (error instanceof GitError) {
      throw new TRPCError({ code: "BAD_REQUEST", message: error.message, cause: error })
    }
    throw error
  }

  return db.transaction(
    (tx) => {
      const worktree = tx
        .insert(worktrees)
        .values({ projectId: project.id, path: worktreeDir, branch, baseBranch })
        .returning()
        .get()

      const workspace = tx
        .insert(workspaces)
        .values({
          projectId: project.id,
          worktreeId: worktree.id,
          kind: "worktree",
          name: args.name,
          branch,
          portBase: availablePortBase(tx),
        })
        .returning()
        .get()

      return { workspace, worktree }
    },
    { behavior: "immediate" },
  )
}

/** Preserve the selected project folder inside a checkout of its enclosing repository. */
function projectDirectoryInWorktree(projectPath: string, worktreePath: string): string {
  let root = projectPath
  while (!existsSync(join(root, ".git"))) {
    const parent = dirname(root)
    if (parent === root) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Could not find the Git repository for ${projectPath}. Restore the project folder before opening its worktree.`,
      })
    }
    root = parent
  }
  return join(worktreePath, relative(root, projectPath))
}

/** The working directory an agent/terminal should run in for a workspace. */
export function workspaceWorkingDir(db: PiLabDatabase, workspace: Workspace): string {
  const project = db.select().from(projects).where(eq(projects.id, workspace.projectId)).get()
  if (!project) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `Missing project ${workspace.projectId}`,
    })
  }
  if (workspace.kind === "worktree") {
    if (!workspace.worktreeId) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: `Worktree workspace ${workspace.id} has no worktree`,
      })
    }
    const wt = db.select().from(worktrees).where(eq(worktrees.id, workspace.worktreeId)).get()
    if (!wt) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: `Missing worktree ${workspace.worktreeId}`,
      })
    }
    return projectDirectoryInWorktree(project.repoPath, wt.path)
  }
  if (workspace.kind === "paper") {
    // Paper workspaces run in the linked LaTeX paper folder, which may be outside the project.
    const dir = project.metadata?.paper?.dir
    if (!dir) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Project ${project.id} has no linked paper folder`,
      })
    }
    return dir
  }
  // Branch workspaces run on the project's primary checkout.
  return project.repoPath
}

export const workspacesRouter = router({
  /**
   * Create a workspace. Delegates the git ⇄ DB choreography to the shared
   * {@link createWorkspace} routine (also used by the start-agent-session flow).
   */
  create: publicProcedure
    .input(createInput)
    .mutation(({ ctx, input }): Promise<WorkspaceWithWorktree> => createWorkspace(ctx.db, input)),

  /** All workspaces in a project except the hidden paper workspace (see the `paper` router). */
  list: publicProcedure.input(projectIdInput).query(({ ctx, input }): Workspace[] => {
    return ctx.db
      .select()
      .from(workspaces)
      .where(and(eq(workspaces.projectId, input.projectId), ne(workspaces.kind, "paper")))
      .all()
  }),

  /** A single workspace by id, or throws NOT_FOUND. */
  get: publicProcedure.input(idInput).query(({ ctx, input }): Workspace => {
    const row = ctx.db.select().from(workspaces).where(eq(workspaces.id, input.id)).get()
    if (!row) {
      throw new TRPCError({ code: "NOT_FOUND", message: `No workspace ${input.id}` })
    }
    return row
  }),

  /**
   * Delete a workspace. For worktree-backed workspaces the managed git worktree
   * is removed from disk first (the DB cascade then drops the `worktrees` row);
   * branch workspaces only forget the row, never touching the project's primary
   * checkout.
   */
  remove: publicProcedure.input(idInput).mutation(async ({ ctx, input }) => {
    const workspace = ctx.db.select().from(workspaces).where(eq(workspaces.id, input.id)).get()
    if (!workspace) {
      throw new TRPCError({ code: "NOT_FOUND", message: `No workspace ${input.id}` })
    }

    if (workspace.kind === "worktree" && workspace.worktreeId) {
      const worktree = ctx.db
        .select()
        .from(worktrees)
        .where(eq(worktrees.id, workspace.worktreeId))
        .get()
      const project = ctx.db
        .select()
        .from(projects)
        .where(eq(projects.id, workspace.projectId))
        .get()
      if (worktree && project) {
        try {
          await removeWorktree(project.repoPath, worktree.path)
        } catch (error) {
          if (error instanceof GitError) {
            throw new TRPCError({ code: "BAD_REQUEST", message: error.message, cause: error })
          }
          throw error
        }
      }
    }

    // Drop the workspace row, then its now-orphaned worktree row (the workspace
    // references the worktree, so deleting the workspace first leaves no FK to
    // violate).
    ctx.db.delete(workspaces).where(eq(workspaces.id, workspace.id)).run()
    if (workspace.worktreeId) {
      ctx.db.delete(worktrees).where(eq(worktrees.id, workspace.worktreeId)).run()
    }
    return { ok: true as const }
  }),

  /** Working-tree changes (staged/unstaged/untracked) in the workspace's dir. */
  changes: publicProcedure.input(idInput).query(async ({ ctx, input }): Promise<GitChange[]> => {
    const workspace = ctx.db.select().from(workspaces).where(eq(workspaces.id, input.id)).get()
    if (!workspace) {
      throw new TRPCError({ code: "NOT_FOUND", message: `No workspace ${input.id}` })
    }
    const dir = workspaceWorkingDir(ctx.db, workspace)
    if (!(await isGitRepo(dir))) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Code changes requires Git. Initialize Git for this project first.",
      })
    }
    return status(dir)
  }),

  /**
   * Launch an external CLI agent in the workspace's working directory. Resolves
   * the agent from the injected catalog (default `BUILTIN_AGENTS`), builds its
   * argv with the pure `buildLaunchArgv`, and spawns it in a PTY via the shared
   * daemon client. Returns the new
   * session id; the renderer subscribes to `terminal.onData` to render it.
   *
   * Authentication is the agent's own: we set the agent's `env`
   * if it declares any, but inject no credentials and read none.
   */
  launchAgent: publicProcedure
    .input(launchAgentInput)
    .mutation(async ({ ctx, input }): Promise<{ sessionId: string }> => {
      const workspace = ctx.db
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, input.workspaceId))
        .get()
      if (!workspace) {
        throw new TRPCError({ code: "NOT_FOUND", message: `No workspace ${input.workspaceId}` })
      }

      const agent = getAgent(input.agentId, ctx.agentCatalog)
      if (!agent) {
        throw new TRPCError({ code: "NOT_FOUND", message: `No agent ${input.agentId}` })
      }

      const dir = workspaceWorkingDir(ctx.db, workspace)
      const project = ctx.db
        .select()
        .from(projects)
        .where(eq(projects.id, workspace.projectId))
        .get()
      const gitAvailable = project ? await isGitRepo(project.repoPath) : true
      if (project && !gitAvailable && ctx.activityMonitor.liveAgentCount(project.id) > 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "A non-Git project can run only one agent at a time. Close the live agent or Initialize Git.",
        })
      }
      const [catalogCommand, ...args] = buildLaunchArgv(agent, {
        ...getAgentSettingsOrDefaults(ctx.db).launchDefaults[agent.id],
        workingDir: dir,
      })
      const configuredCommand = getAgentSettingsOrDefaults(ctx.db).executableOverrides[
        agent.id
      ]?.trim()
      const candidate = configuredCommand || catalogCommand
      const command = candidate ? await ctx.resolveAgentExecutable(candidate) : null
      if (!command) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `${agent.label} is not available at ${candidate || "(no executable configured)"}. Configure its executable path in Settings → Agents & worktrees.`,
        })
      }
      const auth = await apiKeyLaunchEnvironment(
        ctx.db,
        ctx.credentialCipher,
        agent,
        getAgentSettingsOrDefaults(ctx.db).launchDefaults[agent.id]?.authMethod,
        ctx,
      )

      const session = await withAgentLaunchGuard({
        projectId: workspace.projectId,
        gitAvailable,
        liveAgentCount: () => ctx.activityMonitor.liveAgentCount(workspace.projectId),
        launch: async () => {
          if (
            !ctx.db
              .select({ id: projects.id })
              .from(projects)
              .where(eq(projects.id, workspace.projectId))
              .get()
          ) {
            throw new TRPCError({ code: "NOT_FOUND", message: `No project ${workspace.projectId}` })
          }
          const client = await ctx.getDaemonClient()
          const launchEnvironment = await ctx.getAgentLaunchEnvironment()
          const env = applyAuthEnvironment({ ...launchEnvironment, ...agent.env }, auth)
          // Unlike sessions.start, this launch has no hook folder of its own yet.
          delete env[HOOK_DIR_VARIABLE]
          const spawned = await spawnWithChatSearch(ctx, client, agent.id, workspace.projectId, {
            command,
            args,
            cwd: dir,
            // Removed here too, so an older daemon that ignores `unsetEnv` still gets no shell keys.
            env,
            unsetEnv: auth.unset,
            cols: input.cols,
            rows: input.rows,
          })
          await ctx.activityMonitor.track({
            sessionId: spawned.id,
            projectId: workspace.projectId,
            workspaceId: workspace.id,
            agentId: agent.id,
            workflowRunId: null,
            origin: "project",
            turnArmed: false,
            cols: input.cols,
            rows: input.rows,
          })
          return spawned
        },
      })

      // Mark the workspace active so "recent" ordering reflects the launch.
      ctx.db
        .update(workspaces)
        .set({ lastActiveAt: Date.now() })
        .where(eq(workspaces.id, workspace.id))
        .run()

      return { sessionId: session.id }
    }),

  /**
   * Get-or-create the project's single branch-kind workspace (its main checkout).
   * Idempotent: the schema enforces one branch workspace per project, so repeated
   * calls return the same row. Delegates to the shared
   * {@link getOrCreateBranchWorkspace} so the start-agent-session policy and the
   * renderer agree on what "the main checkout" is.
   */
  ensureMain: publicProcedure
    .input(projectIdInput)
    .mutation(
      ({ ctx, input }): Promise<Workspace> => getOrCreateBranchWorkspace(ctx.db, input.projectId),
    ),

  /**
   * Spawn a plain shell PTY in the workspace's working directory. Working-dir
   * resolution stays server-side (the renderer never handles raw paths): we look
   * up the workspace, resolve its cwd by kind via {@link workspaceWorkingDir}, and
   * start the user's login shell in it through the shared daemon client — the same
   * path `terminal.spawn` uses when given no command. Returns the new session id.
   */
  spawnTerminal: publicProcedure
    .input(spawnTerminalInput)
    .mutation(async ({ ctx, input }): Promise<{ sessionId: string }> => {
      const workspace = ctx.db
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, input.workspaceId))
        .get()
      if (!workspace) {
        throw new TRPCError({ code: "NOT_FOUND", message: `No workspace ${input.workspaceId}` })
      }

      const dir = workspaceWorkingDir(ctx.db, workspace)
      const client = await ctx.getDaemonClient()
      const launchEnvironment = await ctx.getAgentLaunchEnvironment()
      const session = await client.spawn({
        command: DEFAULT_SHELL,
        cwd: dir,
        env: launchEnvironment,
        cols: input.cols,
        rows: input.rows,
      })
      await ctx.activityMonitor.trackTerminal({
        sessionId: session.id,
        projectId: workspace.projectId,
        workspaceId: workspace.id,
        label: "Terminal",
        cols: input.cols,
        rows: input.rows,
      })

      // Mark the workspace active so "recent" ordering reflects the launch.
      ctx.db
        .update(workspaces)
        .set({ lastActiveAt: Date.now() })
        .where(eq(workspaces.id, workspace.id))
        .run()

      return { sessionId: session.id }
    }),
})
