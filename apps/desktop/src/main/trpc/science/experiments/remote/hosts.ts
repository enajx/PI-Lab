import { createHash, randomUUID } from "node:crypto"
import { mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { resolveDataDir } from "@pi-lab/local-db"
import { z } from "zod"

export const alias = /^(?:[\w.][\w.-]*@)?[\w][\w.-]*$/
const segment = /^[a-zA-Z0-9_][a-zA-Z0-9_.+-]*$/

/** Only user-saved remote project paths may be absolute. */
export function safeFolder(path: string): boolean {
  return path
    .replace(/^\//, "")
    .split("/")
    .every((part) => segment.test(part))
}
export const hostList = z
  .array(
    z
      .object({
        name: z
          .string()
          .regex(segment, "Provide the machine name used in the server column.")
          .max(128),
        ssh: z.string().regex(alias, "Enter an SSH alias or user@host.").max(255),
        scheduler: z.enum(["tmux", "slurm"]),
        repo: z
          .string()
          .max(1024)
          .refine(safeFolder, "Use a project path without spaces or hidden folders."),
        scratch: z.string().max(1024),
      })
      .refine(
        ({ scheduler, scratch }) =>
          !scratch ||
          (scheduler === "slurm" &&
            scratch.startsWith("/") &&
            safeFolder(scratch.replaceAll("{job}", "123"))),
        "Scratch requires Slurm and an absolute project path. Use {job} for the job ID.",
      ),
  )
  .max(64)
  .refine(
    (hosts) => new Set(hosts.map((host) => host.name.toLowerCase())).size === hosts.length,
    "Use distinct names for the server column.",
  )
export type RemoteHosts = z.infer<typeof hostList>

/** Only app settings can opt a project into SSH. Never read hosts from the checkout. */
async function hostFile(repo: string): Promise<string> {
  const id = createHash("sha256")
    .update(await realpath(repo))
    .digest("hex")
  return join(resolveDataDir(), "experiment-remotes", `${id}.json`)
}

/** An explicit empty list turns off even legacy tracker hosts for this project. */
export async function readHosts(repo: string): Promise<RemoteHosts | null> {
  const text = await readFile(await hostFile(repo), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null
      throw error
    },
  )
  return text === null ? null : hostList.parse(JSON.parse(text))
}

/** Readers can continue polling while settings are saved. */
export async function saveHosts(repo: string, hosts: RemoteHosts): Promise<void> {
  const path = await hostFile(repo)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temp = `${path}.${randomUUID()}`
  await writeFile(temp, JSON.stringify(hosts), { flag: "wx", mode: 0o600 })
  await rename(temp, path)
}
