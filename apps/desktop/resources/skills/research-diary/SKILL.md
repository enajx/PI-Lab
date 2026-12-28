---
name: research-diary
description: Update the project's Research journal with the latest code changes and experiment results.
---

# Update research journal v0.1

1. Read the latest journal entries. Use the requested project file, normally
   `md/research-diary/diary.md` or `md/research-diary/diary.qmd` for Quarto.
   If only the other file exists, update that file so there is still one journal.
2. Check what changed since the last entry. In Git projects inspect recent commits,
   `git diff` and `git diff --cached`. Check `EXPERIMENTS.md` and recent run logs
   or results where available. For a first entry, cover today's work.
3. Write at most two bullets, 40 words total. Use one for the main code change
   and one for the latest experiment outcome or current status. Include a measured
   result if available. Skip unsupported or repeated information. If nothing new
   is verified, report that and leave the journal unchanged.
4. Append under today's local `## YYYY-MM-DD` heading. If absent, insert it above
   prior days, below any YAML front matter and title. For a new MyST file, add
   YAML front matter with `title: Research journal`. Preserve all existing text.
   Edit only the journal. Report the file and the added bullets.
