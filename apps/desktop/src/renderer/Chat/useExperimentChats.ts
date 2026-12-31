import { useQuery } from "@tanstack/react-query"
import { useMemo } from "react"
import type { DataFileEntry } from "../../main/trpc/science/analysis"
import {
  DEFAULT_EXPERIMENT_RUNS_FILE,
  DEFAULT_RESULTS_FOLDER,
  useDefaultResultsFolder,
  useExperimentRunsFile,
} from "../preferences/preferences"
import { useTRPC } from "../trpc/react"
import { useServerCapability } from "../trpc/serverCapabilities"
import type { RouterOutputs } from "../trpc/types"

export type ExperimentChat = RouterOutputs["chat"]["experimentChats"][number]

/** Analysis and linked chats share a single listing of the project's results. */
export function useResultsFiles(projectId: string | null) {
  const trpc = useTRPC()
  const [setting] = useDefaultResultsFolder()
  const listing = useQuery(
    trpc.science.analysis.listFiles.queryOptions(
      {
        projectId: projectId ?? "",
        defaultResultsFolder: setting.trim() || DEFAULT_RESULTS_FOLDER,
      },
      { enabled: projectId !== null, staleTime: 30_000 },
    ),
  )
  const allFiles = useMemo<DataFileEntry[]>(
    () => listing.data?.groups.flatMap((group) => group.files) ?? [],
    [listing.data],
  )
  return { listing, allFiles }
}

/** The experiment's folder inside the results folder. Reports and loose files have none. */
export function experimentPath(
  file: Pick<DataFileEntry, "group" | "experiment" | "inReportsFolder"> &
    Partial<Pick<DataFileEntry, "experimentFolder">>,
): string | null {
  if (file.experimentFolder !== undefined) return file.experimentFolder
  // A PI Lab server on another computer can be older and leave the folder out.
  if (!file.experiment || file.inReportsFolder) return null
  return file.group ? `${file.group}/${file.experiment}` : file.experiment
}

/** Resolve all experiments together, regardless of the current filter or open rows. */
export function useExperimentChats(projectId: string | null, files: readonly DataFileEntry[]) {
  const trpc = useTRPC()
  const supported = useServerCapability("chat-links")
  const [setting] = useExperimentRunsFile()
  const experiments = useMemo(() => {
    const ids = new Set<string>()
    for (const file of files) {
      const id = experimentPath(file)
      if (id) ids.add(id)
    }
    return [...ids].sort()
  }, [files])
  return useQuery(
    trpc.chat.experimentChats.queryOptions(
      {
        projectId: projectId ?? "",
        relPath: setting.trim() || DEFAULT_EXPERIMENT_RUNS_FILE,
        experiments,
      },
      {
        enabled: supported && projectId !== null && experiments.length > 0,
        staleTime: 0,
        gcTime: 0,
      },
    ),
  )
}
