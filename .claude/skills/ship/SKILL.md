---
name: ship
description: Finish the current issue. Verify, review, then rebase, push, open the PR and put it in the merge queue. Only runs when a human types /ship.
disable-model-invocation: true
argument-hint: "[hold]"
---

Ship the work on this branch. Argument: $ARGUMENTS (if it is `hold`, open the PR but do not queue it, so humans review it first).

1. Check where you are: `git rev-parse --abbrev-ref HEAD` must start with a lane such as `web/` and must not be main. The issue number is the digits after the slash.
2. Run `node kuba lint` and `node kuba check`. Fix every failure at its root. Never delete, skip or weaken a test to get green, and never answer a lint finding by disabling the rule: move what the comment said into a name, a type or a test.
3. Walk the issue's acceptance steps; use the verifier agent for anything a user sees. Keep the evidence: exact commands and output, or screenshots.
4. Use the reviewer agent on `git diff origin/main...HEAD`. Fix only findings that affect correctness, the acceptance criteria or the UI matching the mockups.
5. Write the PR description to `.kuba/pr-body.md`: `Closes #<issue>`, what changed in plain words, how you verified it with the real evidence, contract impact (`none` or the contract issue), and follow ups.
6. Run `node kuba ship` (add `--hold` for a hold). It runs the lint and the check again, rebases on main, pushes, opens the PR and queues it. If it reports a conflict, resolve it with the /sync rules and run it again. If a check fails, fix it and run it again.
7. Reply with the PR URL and one line on anything the integrator should watch. Then stop.
