import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, beforeEach, expect, test } from "vitest"
import { createHarness, type Harness } from "../testHarness"

/**
 * Provider keys and model lists through the `providers` router. The model
 * list comes from a stand-in OpenAI-style server on localhost (no real
 * provider, no real key).
 */
let h: Harness
let server: Server
let baseUrl: string
const seen: { url: string | undefined; authorization: string | undefined }[] = []

beforeEach(async () => {
  seen.length = 0
  server = createServer((request: IncomingMessage, response) => {
    seen.push({ url: request.url, authorization: request.headers.authorization })
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(
        JSON.stringify({ object: "list", data: [{ id: "zeta-coder" }, { id: "alpha:free" }] }),
      )
      return
    }
    response.writeHead(401)
    response.end()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  h = await createHarness(undefined, { httpFetch: fetch })
})

afterEach(async () => {
  await h.dispose()
  await new Promise((resolve) => server.close(resolve))
})

test("a saved key is kept encrypted and only its presence is returned", async () => {
  expect((await h.caller.providers.keys()).openrouter).toBe(false)
  await h.caller.providers.saveKey({ providerId: "openrouter", apiKey: "test-key-123" })
  const keys = await h.caller.providers.keys()
  expect(keys).toMatchObject({ openrouter: true, deepseek: false })
  expect(JSON.stringify(keys)).not.toContain("test-key-123")
  const stored = h.db.$client.prepare("select encrypted_value from service_credentials").all()
  expect(JSON.stringify(stored)).not.toContain("test-key-123")
})

test("the model list is read from the provider's address with the saved key, sorted", async () => {
  await h.caller.providers.saveKey({ providerId: "custom", apiKey: "test-custom-key" })
  const models = await h.caller.providers.models({
    providerId: "custom",
    providerUrl: `${baseUrl}/v1/`,
  })
  expect(models).toEqual(["alpha:free", "zeta-coder"])
  expect(seen).toEqual([{ url: "/v1/models", authorization: "Bearer test-custom-key" }])
})

test("a provider that does not give a list fails with the reason", async () => {
  await expect(
    h.caller.providers.models({ providerId: "custom", providerUrl: `${baseUrl}/other` }),
  ).rejects.toThrow(/answered 401/)
  await expect(
    h.caller.providers.models({ providerId: "custom", providerUrl: "" }),
  ).rejects.toThrow(/address/)
})

test("Local (Ollama): the list comes from the local address, with no key", async () => {
  await h.dispose()
  // Requests to Ollama's local address go to the stand-in server (no real Ollama).
  h = await createHarness(undefined, {
    httpFetch: (input, init) =>
      fetch(String(input).replace("http://localhost:11434", baseUrl), init),
  })
  expect(await h.caller.providers.models({ providerId: "ollama" })).toEqual([
    "alpha:free",
    "zeta-coder",
  ])
  expect(seen).toEqual([{ url: "/v1/models", authorization: undefined }])
})
