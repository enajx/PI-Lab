import { parentPort, workerData } from "node:worker_threads"
import { type ChatImportJob, runChatImport } from "./chatImport"

/** One explicit scan or copy. No watcher keeps reading after the job returns. */
const port = parentPort
if (!port) throw new Error("Chat import requires a worker thread.")
void runChatImport(workerData as ChatImportJob).then((result) => port.postMessage(result))
