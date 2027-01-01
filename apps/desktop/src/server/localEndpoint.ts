import { resolveDataDir } from "@pi-lab/local-db/paths"
import { proveServerIdentity, readDiscovery, readLocalToken } from "./access"

/** The WebSocket address of this machine's PI Lab server, after it proved its identity. */
export async function localEndpoint(): Promise<string> {
  const dir = resolveDataDir()
  const server = readDiscovery(dir)
  const token = readLocalToken(dir)
  if (
    !server ||
    !token ||
    !Number.isInteger(server.port) ||
    !(await proveServerIdentity(server.port, token))
  )
    throw Error("Open PI Lab and check PI_LAB_DATA_DIR. No verified local server is running.")
  return `ws://127.0.0.1:${server.port}/trpc?token=${encodeURIComponent(token)}`
}
