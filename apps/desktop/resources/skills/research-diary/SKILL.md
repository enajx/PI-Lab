---
name: research-diary
description: Add a short dated entry about today's work when the user asks to update the project's Research journal.
---

# Research journal

This is a placeholder skill. It will be designed later.

1. Find the journal file at `md/research-diary/diary.md` in the project folder, or
   `md/research-diary/diary.qmd` when the project uses Quarto. A MyST journal uses
   `diary.md` with YAML front matter at the top. Keep the front matter as it is.
2. Look for today's `## YYYY-MM-DD` heading (local date). Days are newest first, so it
   is near the top. If it is missing, add it at the top, below the front matter and the `# `
   title line if there are any.
3. Append a short entry under today's heading. Say what was done, what was found and what
   comes next. Keep it short and plain. The journal is less formal than RESEARCH.md.
4. Do not change older entries.
5. Only days with an entry have a heading. The app removes empty day headings when it
   saves the journal.
