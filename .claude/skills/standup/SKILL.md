---
name: standup
description: Five minute team standup summary from GitHub. Run by the integrator every three hours.
disable-model-invocation: true
argument-hint: "[hours, default 3]"
---

Argument: $ARGUMENTS

1. Run `node hw/hw.mjs standup --hours <n>`, where n is the argument above, or 3 if it is empty.
2. Read docs/SPEC.md's demo section, the open issues labelled `demo`, and the builder's status comment on the `hw control` issue (`gh issue list --label hw:control`, then `gh issue view <n> --comments`).
3. Reply in at most 12 lines, no tables:
   * Shipped since last standup (PR titles).
   * In the queue or open PRs, and any with failing checks.
   * In progress, by person and by the builder.
   * Blocked, and what unblocks each.
   * Main's CI state.
   * Demo path: what is still missing, in order.
   * The single biggest risk to the next gate, and a proposed cut if one is needed.
4. Suggest the next issue for each person, demo path first. Do not change any issues yourself.
