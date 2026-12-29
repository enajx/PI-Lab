import { existsSync } from "node:fs"
import { agentSessions, projects, workspaces } from "@pi-lab/local-db"
import { eq, ne } from "drizzle-orm"
import type { GraphSession } from "../../../shared/clientApi"
import { storedChat } from "../../chat/savedChats"
import { currentBranch } from "../../git/git"
import type { AppContext } from "../context"
import { workspaceWorkingDir } from "../workspaces"
import { activeChatCopies } from "./pastSessions"

/** Describe every live session. Git runs once per folder, and only when branches are shown. */
export async function graphSessions(ctx: AppContext, branches: boolean): Promise<GraphSession[]> {
  const rows = ctx.db
    .select({ session: agentSessions, workspace: workspaces, projectPath: projects.repoPath })
    .from(agentSessions)
    .leftJoin(workspaces, eq(agentSessions.workspaceId, workspaces.id))
    .leftJoin(projects, eq(workspaces.projectId, projects.id))
    .where(ne(agentSessions.state, "exited"))
    .all()
  const db = ctx.chat?.database
  const titles = new Map(
    db
      ? activeChatCopies(ctx, undefined).map((copy) => [
          copy.sessionId,
          storedChat(db, copy.chatId)?.title || null,
        ])
      : [],
  )
  const byFolder = new Map<string, Promise<string | null>>()
  return Promise.all(
    rows.map(async ({ session, workspace, projectPath }) => {
      // A project folder can be away, for example on another drive. Then there is no branch.
      const readable = branches && workspace && projectPath && existsSync(projectPath)
      const folder = readable ? workspaceWorkingDir(ctx.db, workspace) : null
      if (folder && !byFolder.has(folder))
        byFolder.set(folder, existsSync(folder) ? currentBranch(folder) : Promise.resolve(null))
      return {
        sessionId: session.sessionId,
        title: titles.get(session.sessionId) ?? null,
        taskRelPath: session.taskRelPath,
        taskId: session.taskId,
        branch: folder ? ((await byFolder.get(folder)) ?? null) : null,
      }
    }),
  )
}
