---
name: handoff
description: Write a handoff note on the task's GitHub issue so another person or a fresh session can continue. Use when stuck after two attempts, before a human sleeps or swaps tasks, or when asked.
---

Write the note to a temp file, then post it with `gh issue comment <issue> --body-file <file>`. The issue number is the digits after the slash in the branch name.

Use exactly these headings, short and factual:

* **State**: done, partly done, or blocked, in one line.
* **Branch and worktree**: the branch name and the last commit (`git log -1 --oneline`). Commit any work in progress first with a `wip:` message so nothing is lost.
* **Done so far**: what works now and how you verified it.
* **Left to do**: the remaining acceptance steps, in order.
* **What failed**: each approach you tried and why it did not work, so nobody repeats it.
* **How to run it**: the commands, the port, and any env values needed.
* **Next step**: the single most useful thing to do next.

If blocked, also run `gh issue edit <issue> --add-label status:blocked`. If your human is stopping for now (sleep, out of usage, leaving), run `node hw/hw.mjs release <issue>` after posting the note: it pushes the work and hands the issue to the builder. Then stop and tell your human the note is posted.
