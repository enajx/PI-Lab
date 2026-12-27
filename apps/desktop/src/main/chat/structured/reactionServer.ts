import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { z } from "zod"
import { reactionDescription } from "../../../shared/chatReactions"

type React = (emoji: string) => void

/** Stateless MCP, using the same transport as the saved-chat tools. */
async function toolRequest(request: Request, react: React): Promise<Response> {
  const { McpServer, WebStandardStreamableHTTPServerTransport } = await import(
    "@modelcontextprotocol/server"
  )
  const server = new McpServer({ name: "pi_lab_reactions", version: "1.0.0" })
  server.registerTool(
    "react",
    {
      description: reactionDescription,
      inputSchema: z.strictObject({ emoji: z.string() }),
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    ({ emoji }) => {
      react(emoji)
      return { content: [{ type: "text" as const, text: "OK" }] }
    },
  )
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  return transport.handleRequest(request).finally(() => server.close())
}

/** Scope a private loopback endpoint to one chat. The caller closes it with the agent. */
export async function openReactionServer(react: React) {
  const token = randomBytes(32).toString("hex")
  const server = createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw Error("Missing reaction server port")
  const host = `127.0.0.1:${address.port}`
  const url = `http://${host}/mcp`

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (
      req.headers.authorization !== `Bearer ${token}` ||
      req.headers.origin !== undefined ||
      req.headers.host !== host ||
      req.url !== "/mcp"
    ) {
      res.writeHead(403).end()
      return
    }
    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST" }).end()
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 64 * 1024) {
        res.writeHead(413).end()
        return
      }
      chunks.push(chunk)
    }
    const headers = new Headers()
    for (const name of ["accept", "content-type", "mcp-protocol-version"]) {
      const value = req.headers[name]
      if (typeof value === "string") headers.set(name, value)
    }
    const request = new Request(url, {
      method: "POST",
      headers,
      body: Buffer.concat(chunks).toString("utf8"),
    })
    const response = await toolRequest(request, (emoji) => {
      if (!server.listening) throw Error("This chat has closed.")
      react(emoji)
    })
    res.writeHead(response.status, {
      "content-type": response.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store",
    })
    res.end(await response.text())
  }
  return {
    url,
    token,
    close() {
      if (!server.listening) return
      server.close()
      server.closeAllConnections()
    },
  }
}
