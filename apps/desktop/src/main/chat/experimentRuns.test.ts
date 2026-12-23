import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveChatMigrationsDir, runChatMigrations } from "@pi-lab/local-db"
import { describe, expect, onTestFinished, test } from "vitest"
import { saveEvents } from "./chatStore"
import type { TranscriptEvent } from "./events"
import { findExperimentChats } from "./experimentRuns"

/** Save tool calls and their results through the same path as a terminal transcript. */
function history() {
  const root = mkdtempSync(join(tmpdir(), "pl-experiment-"))
  const { sqlite: db } = runChatMigrations(join(root, "chats.db"), resolveChatMigrationsDir(), null)
  onTestFinished(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  let at = 0
  const add = (
    input: unknown,
    options?: {
      tool?: string
      failed?: boolean
      pending?: boolean
      otherProject?: boolean
      repeat?: boolean
    },
  ): string => {
    const projectPath = options?.otherProject ? join(root, "other") : root
    const conversationId = String(++at)
    const mention = "python3 run_experiment.py --experiment baseline"
    const events: TranscriptEvent[] = [
      { type: "user", id: "u", text: mention, at },
      { type: "assistant", id: "a", text: mention, at },
    ]
    for (const id of options?.repeat ? ["one", "two"] : ["one"]) {
      events.push({ type: "tool-call", id, name: options?.tool ?? "Bash", input, at })
      if (!options?.pending)
        events.push({
          type: "tool-result",
          id,
          text: mention,
          failed: options?.failed ?? false,
          at,
        })
    }
    saveEvents(
      db,
      {
        projectPath,
        conversationId,
        agentId: "claude-code",
        sessionId: null,
        projectId: null,
        workingDir: projectPath,
        taskId: null,
        taskRelPath: null,
        transcriptPath: "gone.jsonl",
        source: "pi-lab",
        sourceApp: null,
      },
      events,
    )
    return db
      .prepare("SELECT id FROM chats WHERE conversation_id=?")
      .pluck()
      .get(conversationId) as string
  }
  const find = (name: string, unique: boolean) => findExperimentChats(db, root, name, unique)
  return { add, find, root }
}

describe("experiment launches", () => {
  test("finds completed Python and uv launches once each, most recent first, in this project only", () => {
    const { add, find } = history()
    const script = "python3 run_experiment.py --experiment baseline"
    const first = add({ command: script }, { repeat: true })
    const next = add(
      { cmd: "uv run python train.py --experiment='baseline'" },
      { tool: "exec_command" },
    )
    const last = add(
      { command: ["/bin/zsh", "-lc", "uv run train --config ./configs/baseline.yaml"] },
      { tool: "shell" },
    )
    add({ command: script }, { otherProject: true })
    add({ command: script }, { failed: true })
    add({ command: script }, { pending: true })
    add({ command: script }, { tool: "Write" })
    expect(find("baseline", true)).toEqual([last, next, first])
  })

  test("does not infer a launch from a mention, report, failed condition or lookalike", () => {
    const { add, find } = history()
    for (const command of [
      "echo 'python train.py --experiment baseline'",
      "cat configs/baseline.yaml",
      "rg baseline results/",
      "uv run python report.py --experiment baseline",
      "python run_experiment.py --experiment baseline --dry-run",
      "python train.py --experiment baseline-long",
      "python train.py --experiment Baseline",
      "python train.py --experiment other # --experiment baseline",
      "python train.py --notes 'run --experiment baseline'",
      "python train.py --input results/baseline",
      "python train.py --config configs/baseline.yaml --experiment other",
      "python train.py --experiment baseline --experiment other",
      "python train.py --config configs/baseline.yaml.bak",
      "python train.py --experiment baseline || true",
      "echo ready || python train.py --experiment baseline",
      "cat <<EOF\npython train.py --experiment baseline\nEOF",
      "sbatch --test-only --job-name=baseline jobs/train.sh",
      "sbatch --wrap='python train.py --experiment baseline' --test-only",
      "sbatch --job-name=baseline --wrap='echo baseline'",
      "sbatch --output jobs/baseline.sh jobs/other.sh",
      "srun echo --experiment baseline",
      "srun python report.py --experiment baseline",
      "tmux new-session -d -s demo echo 'python train.py --experiment baseline'",
      "ssh compute 'echo sbatch --job-name=baseline jobs/train.sh'",
    ])
      add({ command })
    expect(find("baseline", true)).toEqual([])
  })

  test("absolute config and result paths stay inside the project", () => {
    const { add, find, root } = history()
    const first = add({ command: `uv run train --config "${root}/configs/probe.yaml"` })
    const second = add({ command: `python train.py --output-dir="${root}/results/probe"` })
    add({ command: `uv run train --config "${root}-other/configs/probe.yaml"` })
    expect(find("probe", true)).toEqual([second, first])
  })

  test("recognizes a training module and a submitted job that wraps a run", () => {
    const { add, find } = history()
    const module = add({ command: "uv run python3 -m project.train --experiment-id trial_4" })
    const wrapped = add({ command: "sbatch --wrap='uv run python train.py --experiment trial_4'" })
    add({ command: "sbatch --wrap='echo python train.py --experiment trial_4'" })
    expect(find("trial_4", true)).toEqual([wrapped, module])
  })

  test("identifies cluster launches with exact names, scripts and result paths", () => {
    const { add, find } = history()
    const direct = add("sbatch jobs/sweep-3.slurm", { tool: "shell_command" })
    const ssh = add({
      command: "ssh compute 'cd ~/sample && sbatch --job-name=sweep-3 jobs/train.sh'",
    })
    const tmux = add({
      command:
        "tmux new-session -d -s batch 'CUDA_VISIBLE_DEVICES=1 uv run python train.py --results-dir results/sweep-3/'",
    })
    add({ command: "sbatch jobs/sweep-3-test.slurm" })
    expect(find("sweep-3", true)).toEqual([tmux, ssh, direct])
  })

  test("a repeated leaf requires its exact group and short names require a clear experiment argument", () => {
    const { add, find } = history()
    const leaf = add({ command: "python train.py --experiment a" })
    const qualified = add({ command: "uv run python train.py --config=configs/group/set/a.yml" })
    add({ command: "python train.py --experiment other/a" })
    add({ command: "uv run train a" })
    add({ command: "python train.py --name a" })
    expect(find("group/set/a", false)).toEqual([qualified])
    expect(find("group/set/a", true)).toEqual([qualified, leaf])
    expect(find("other/group/a", false)).toEqual([])
    expect(find("a", false)).toEqual([])
  })

  test("checks whole arguments, including spaces and non-Latin names, beyond the search snippet", () => {
    const { add, find } = history()
    const words = add({ command: ["python3", "train.py", "--experiment", "blue sky"] })
    const long = add({
      command: `python train.py --label ${"x".repeat(900)} --experiment '測試二'`,
    })
    expect(find("blue sky", true)).toEqual([words])
    expect(find("blue", true)).toEqual([])
    expect(find("測試二", true)).toEqual([long])
    expect(find("測試", true)).toEqual([])
  })
})
