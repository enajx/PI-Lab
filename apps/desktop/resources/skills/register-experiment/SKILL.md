---
name: register-experiment
description: Record a newly started local process, SSH process or Slurm job for PI Lab experiment routines.
---

From the project's main checkout, invoke the pilab executable beside this skill with Node.
Use the actual machine, numeric process or job ID, and results folder. Register once per run.

```sh
node /path/to/this/skill/pilab experiment local pid:1234 results/trial
node /path/to/this/skill/pilab experiment cluster slurm:4567 /scratch/results/trial
```

For a process, write its exit code in the results folder on the machine where it runs.
Use a fresh folder. Without this file a vanished PID counts as finished. For example

```sh
mkdir -p results/trial
( python train.py; echo "$?" > results/trial/.pilab-exit ) >results/trial/run.log 2>&1 &
node /path/to/this/skill/pilab experiment local pid:$! results/trial
```

On a remote machine, give an absolute results path and an SSH alias allowed in the routine.
PI Lab reads Slurm status from sacct. Keep the registration files in .pi-lab/runs local.
