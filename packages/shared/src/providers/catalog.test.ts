import { expect, test } from "vitest"
import {
  getProviderPreset,
  PROVIDER_PRESETS,
  providerBaseUrl,
  providerChoiceReady,
} from "./catalog"

test("presets: OpenRouter, DeepSeek, GLM/Z.ai, Kimi, Local (Ollama) and Custom", () => {
  expect(PROVIDER_PRESETS.map((preset) => preset.id)).toEqual([
    "openrouter",
    "deepseek",
    "zai",
    "kimi",
    "ollama",
    "custom",
  ])
  expect(getProviderPreset("openrouter")?.baseUrl).toBe("https://openrouter.ai/api/v1")
  expect(getProviderPreset("ollama")).toMatchObject({
    baseUrl: "http://localhost:11434/v1",
    needsKey: false,
  })
  expect(getProviderPreset("custom")?.baseUrl).toBeNull()
})

test("the address is the preset's, or the one entered for Custom", () => {
  expect(providerBaseUrl("deepseek", undefined)).toBe("https://api.deepseek.com")
  expect(providerBaseUrl("deepseek", "https://ignored.example/v1")).toBe("https://api.deepseek.com")
  expect(providerBaseUrl("custom", " https://llm.example/v1/ ")).toBe("https://llm.example/v1")
  expect(providerBaseUrl("custom", "")).toBeNull()
  expect(providerBaseUrl("nope", "https://x")).toBeNull()
})

test("a provider choice is ready with a provider, its address, a model, and a key when it needs one", () => {
  const openrouter = { provider: "openrouter", model: "m" }
  expect(providerChoiceReady(openrouter, true)).toBe(true)
  expect(providerChoiceReady(openrouter, false)).toBe(false)
  expect(providerChoiceReady({ provider: "openrouter" }, true)).toBe(false)
  expect(providerChoiceReady({ provider: "ollama", model: "qwen3:8b" }, false)).toBe(true)
  expect(providerChoiceReady({ provider: "custom", model: "m" }, false)).toBe(false)
  expect(
    providerChoiceReady({ provider: "custom", providerUrl: "http://x/v1", model: "m" }, false),
  ).toBe(true)
  expect(providerChoiceReady({ model: "m" }, true)).toBe(false)
})
