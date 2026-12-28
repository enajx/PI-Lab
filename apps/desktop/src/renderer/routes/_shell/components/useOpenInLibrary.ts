import { useNavigate } from "@tanstack/react-router"
import { type ProjectZoteroFile, projectZoteroItemId } from "../../../../shared/projectZotero"
import { useMachineScope } from "../../../machines/machines"

/** Open this attachment on the project machine, including standalone files. */
export function useOpenInLibrary(projectId: string): (file: ProjectZoteroFile) => void {
  const navigate = useNavigate()
  const machineId = useMachineScope()?.machineId
  return (file) => {
    void navigate({
      to: "/science/library",
      search: {
        machineId,
        itemId: projectZoteroItemId(projectId, file.path),
        title: file.title || file.filename,
      },
    })
  }
}
