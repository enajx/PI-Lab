import { router } from "../../trpc"
import { fileProcedures } from "./files"
import { previewProcedures } from "./preview"

/** Local project presentations and their live editor. */
export const slidesRouter = router({ ...fileProcedures, ...previewProcedures })
