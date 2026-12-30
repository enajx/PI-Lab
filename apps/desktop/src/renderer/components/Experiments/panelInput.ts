import {
  DEFAULT_EXPERIMENT_RUNS_FILE,
  DEFAULT_RESULTS_FOLDER,
  useDefaultResultsFolder,
  useExperimentRunsFile,
} from "../../preferences/preferences"

/** Use the same file defaults as Project status and Analysis. */
export function usePanelInput(projectId: string) {
  const [file] = useExperimentRunsFile()
  const [folder] = useDefaultResultsFolder()
  return {
    projectId,
    relPath: file.trim() || DEFAULT_EXPERIMENT_RUNS_FILE,
    defaultResultsFolder: folder.trim() || DEFAULT_RESULTS_FOLDER,
  }
}
