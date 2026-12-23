import type { Source, Trigger } from "../shared/triggers"

export const sourceLabels: Record<Source, string> = {
  time: "Set time",
  experiment: "Experiment finishes or fails",
  file: "New file in a folder",
  task: "Task changes status",
  agent: "Agent finishes",
  zotero: "Paper added to Zotero",
  label: "GitHub issue gets a label",
  ci: "GitHub Actions fails",
}

export const actionLabels: Record<Trigger["action"], string> = {
  agent: "Start an agent",
  skill: "Run a skill",
  message: "Message a running agent",
  script: "Run a script",
  notification: "Show a notification",
  todo: "Create a TODO task",
}
