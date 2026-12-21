import type { PiLabTrpcClient } from "../../../../../trpc/client"
import { startOnce } from "../../../../../trpc/launch"
import type { BuildPlace, LaunchChoice } from "./AgentMenu"
import type { TaskRecord } from "./TasksWorkspace"
import { taskPrompt } from "./taskMeta"

type Target = NonNullable<LaunchChoice["target"]>

/** Use the selected machine's task, revision and TODO path for every write and launch. */
export async function targetTask(client: PiLabTrpcClient, target: Target, source: TaskRecord) {
  const listing = await client.science.tasks.list.query()
  const matches = listing.tasks.filter(
    (task) =>
      task.projectId === target.projectId &&
      task.relPath === source.relPath &&
      (source.id
        ? source.id === task.id
        : task.title === source.title && task.details === source.details),
  )
  const task = matches[0]
  if (matches.length !== 1 || !task)
    throw new Error(
      `Could not identify a single matching task in ${source.relPath} on the selected machine.`,
    )
  const path = listing.sources.find(
    (entry) => entry.projectId === target.projectId && entry.relPath === task.relPath,
  )?.path
  if (!path) throw new Error(`No TODO file path for ${task.projectName}`)
  const selector = task.id ? { id: task.id } : { sourceStart: task.source.start }
  return { task, path, selector }
}

/** A custom prompt tags the task only. Build also marks it WIP and restores it on failure. */
export async function launchTaskOnTarget(
  client: PiLabTrpcClient,
  target: Target,
  source: TaskRecord,
  agentId: string,
  workspaceMode: BuildPlace,
  choice: LaunchChoice,
  customPrompt: string | null,
) {
  const { task, path, selector } = await targetTask(client, target, source)
  const { projectId, relPath } = task
  const marked =
    customPrompt !== null && task.id
      ? task
      : (
          await client.science.tasks.update.mutate({
            projectId,
            relPath,
            selector,
            expectedRevision: task.revision,
            ...(customPrompt === null ? { status: "wip" as const, review: null } : {}),
          })
        ).task
  const id = marked.id
  if (!id) throw new Error("The task got no id")
  const prompt =
    customPrompt ?? taskPrompt(marked as TaskRecord, workspaceMode === "main" ? null : path)
  return startOnce((launchId) =>
    client.sessions.start.mutate({
      launchId,
      projectId,
      origin: "project",
      agentId,
      workspaceMode,
      prompt,
      task: { relPath, id },
      ...choice,
    }),
  ).catch(async (startError: unknown) => {
    if (customPrompt === null)
      await client.science.tasks.update
        .mutate({
          projectId,
          relPath,
          selector: { id },
          expectedRevision: marked.revision,
          status: task.status,
          review: task.review,
        })
        .catch((undoError: unknown) => {
          throw new Error(
            `${String(startError)} The task stays marked WIP for ${agentId}: ${String(undoError)}`,
          )
        })
    throw startError
  })
}
