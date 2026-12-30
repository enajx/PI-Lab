---
name: enhance-experiment-tracking
description: Help a researcher expose missing metrics or progress with the smallest optional changes to an existing experiment. Use only when requested.
---

1. Ask which measurements are missing if that is unclear. Read the experiment index and a small sample from a recent run. Check the existing logger, available output flags and how frequently records reach disk. Avoid reading secrets and private data.
2. Prefer configuring Analysis to read existing files. If the wrapper is enabled, it already captures output such as `step=1 loss=0.5` and `epoch=2 accuracy=0.9`. If the program already provides the requested information, explain how to see it and stop.
3. For a value only available in memory, show the proposed edit and get approval before changing source. Reuse the project's logger. Otherwise write one line per measurement with a step or epoch, using the standard library. For frequent updates, append to a CSV in the existing run folder and flush at a reasonable interval. For example, a `metrics.csv` could contain:

```csv
step,loss
1,0.5
2,0.25
```

4. Keep the program independent of PI Lab. Preserve original output, training behaviour, random seeds, checkpoint and resume logic. Use a single writer per file. Avoid overwriting earlier runs or printing secrets. Report logging failures without stopping the experiment.
5. Test a small local example without PI Lab running. Check that the values match the program and that the file updates during execution. When available, verify the curve in Experiments. Report what changed, what you verified, and how to remove the edit.
