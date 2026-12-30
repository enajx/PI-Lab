---
name: register-experiment
description: Track experiment commands when the PI Lab wrapper is enabled, or register an existing process or Slurm job for experiment routines.
---

## When PI Lab requests the wrapper

Run from the project root. Use the project's experiments file (default `EXPERIMENTS.md`) and results layout. Reuse the existing experiment ID for a repeat and choose a fresh run folder. Keep the experiment's description, parents and earlier results. If there is no index, start a Markdown table with id, title, server, status and command.

Use Node and the `pilab` file beside this skill. Give a project-relative path. The wrapper creates the run folder. Point the program at that folder using its existing options. Leave the training code alone.

```sh
node /path/to/this/skill/pilab track results/trial/run1 -- python -u train.py --output results/trial/run1
```

The wrapper saves the command, working directory, Git details, process status and heartbeat in `pi-lab-run.json`, both output streams in `pi-lab.log`, and numeric lines like `step=1 loss=0.4` in `pi-lab-metrics.csv`. Keep secrets out of arguments and logs.

For tracked edits it saves a limited preview of changes against HEAD in `pi-lab-changes.diff`. Hidden, untracked, large and sensitive-looking changes can be absent. Filtering cannot identify every secret. Set `PI_LAB_SKIP_DIFF=1` for sensitive projects.

Only if the researcher asks to expose unavailable or expensive measurements, use the [optional enhancement skill](../enhance-experiment-tracking/SKILL.md) in the adjacent skills folder.

Update the index at submission, start and completion as you observe them. Use QUEUED, RUNNING, COMPLETED, FAILED or ABORTED. Include the machine, job ID or session, commit and results path where possible. For concurrent runs, keep RUNNING while any run is active. Re-read the file before editing. Never infer success from submission.

For SSH or Slurm, wrap the training command on the run machine, inside the job. Use the wrapper there if Node and the script are available. If wrapping is unavailable or the program needs to create its own folder, tell the user and use basic tracking. Never launch a second copy of a job that already started.

For Slurm, record the SSH alias and job number in the server column, for example `cluster (job 123)`. For scratch jobs, export `PI_LAB_SOURCE_COMMIT=$(git rev-parse HEAD)` from the source checkout and pass it into the job before copying to scratch. Verify the value matches the code you copied. Set the node-local project path in the project's remote settings, for example `/scratch/{job}/repo`. Live reads use `srun --overlap`. Copy results back to the shared project results folder before the job exits.

## Register an existing job for routines

Run once in the local main checkout with the actual process or job ID and results folder.

```sh
node /path/to/this/skill/pilab experiment local pid:1234 results/trial/run1
node /path/to/this/skill/pilab experiment cluster slurm:4567 /scratch/results/trial
```

For a wrapped process register the wrapper PID. For a plain process write its exit code in a fresh results folder on the run machine. Without this file a vanished PID counts as finished.

```sh
mkdir -p results/trial
( python train.py; echo "$?" > results/trial/.pilab-exit ) >results/trial/run.log 2>&1 &
node /path/to/this/skill/pilab experiment local pid:$! results/trial
```

Use an allowed SSH alias and absolute results path for remote registrations. PI Lab reads Slurm status from sacct. Keep `.pi-lab/runs` local.
