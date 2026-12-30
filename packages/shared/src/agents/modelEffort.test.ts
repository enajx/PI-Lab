import { expect, test } from "vitest"
import { findModel, groupModels, modelAtEffort, modelSetsEffort } from "./modelEffort"

const option = (id: string, label: string) => ({ id, label })
const agy = [
  option("gemini-4-neon-high", "Gemini Neon (High)"),
  option("gemini-4-neon-xhigh", "Gemini Neon (XHigh)"),
  option("gemini-4-neon-medium", "Gemini Neon (Medium)"),
  option("gemini-4-neon-low", "Gemini Neon (Low)"),
  option("gemini-4-carbon-medium", "Gemini Carbon (Medium)"),
  option("gemini-4-carbon-low", "Gemini Carbon (Low)"),
  option("gemini-pro-orchestrator-neon", "Orchestrator (Neon)"),
  option("gemini-pro-orchestrator", "Orchestrator (Carbon)"),
]

test("models that differ only in effort become one model with its own levels in order", () => {
  const groups = groupModels(agy)
  expect(groups.map(({ label, efforts }) => [label, efforts.map((e) => e.level)])).toEqual([
    ["Gemini Neon", ["low", "medium", "high", "xhigh"]],
    ["Gemini Carbon", ["low", "medium"]],
    ["Orchestrator (Neon)", []],
    ["Orchestrator (Carbon)", []],
  ])
  const neon = findModel(groups, "gemini-4-neon-medium")
  if (!neon) throw new Error("Missing model")
  expect(neon.efforts.map((e) => e.id)).toContain("gemini-4-neon-xhigh")
  expect(modelAtEffort(neon, "xhigh")).toBe("gemini-4-neon-xhigh")
  // Without a matching level: medium, else the lowest level the model has.
  expect(modelAtEffort(neon, "max")).toBe("gemini-4-neon-medium")
  expect(modelAtEffort(neon, null)).toBe("gemini-4-neon-medium")
  const plain = findModel(groups, "gemini-pro-orchestrator")
  expect(plain && modelAtEffort(plain, "high")).toBe("gemini-pro-orchestrator")
  expect(findModel(groups, "gone")).toBeUndefined()
})

test("reads the effort from the id or the name alone", () => {
  expect(groupModels([option("lab/neon-high", "lab/neon-high")])).toEqual([
    { id: "lab/neon-high", label: "lab/neon", efforts: [{ level: "high", id: "lab/neon-high" }] },
  ])
  expect(groupModels([option("one", "Neon (High)"), option("two", "Neon (Max)")])).toEqual([
    {
      id: "one",
      label: "Neon",
      efforts: [
        { level: "high", id: "one" },
        { level: "max", id: "two" },
      ],
    },
  ])
})

test("keeps names that only look like an effort, and models that also exist without one", () => {
  for (const models of [
    [option("gpt-5.1-codex", "gpt-5.1-codex"), option("gpt-5.1-codex-max", "gpt-5.1-codex-max")],
    [option("gemini-ultra", "Gemini Ultra")],
    [option("high", "High")],
    [option("neon", "Neon"), option("neon-high", "Neon (High)")],
  ])
    expect(groupModels(models)).toEqual(models.map((model) => ({ ...model, efforts: [] })))
})

test("knows which model ids already set the effort", () => {
  expect(modelSetsEffort("gemini", "gemini-4-neon-medium")).toBe(true)
  expect(modelSetsEffort("gemini", "gemini-4-neon-max")).toBe(true)
  expect(modelSetsEffort("gemini", "gemini-pro-orchestrator")).toBe(false)
  expect(modelSetsEffort("codex", "gpt-5.1-codex-max")).toBe(false)
})
