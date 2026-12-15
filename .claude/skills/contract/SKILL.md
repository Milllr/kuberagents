---
name: contract
description: Propose or make a change to contracts/, the shared shapes every lane depends on. Use whenever the work needs a field, route, type or event that contracts/ does not have.
---

Find your lane from the branch prefix (or KUBA_LANE).

**If you are not the integrator lane:**

1. Do not edit contracts/; the lane guard will block it anyway.
2. Write the proposal to a temp file: why it is needed, the exact change as a diff against the current contract files, which lanes it affects, whether it is additive (safe) or breaking, and the new mock payload.
3. `gh issue create --title "contract: <summary>" --label contract --label status:todo --label lane:integrator --body-file <file>`.
4. Tell your human the issue number so they can say it to the integrator out loud.
5. Keep working: code against the proposed shape inside your own lane behind a small adapter in one file, so switching to the real contract later is a one line change. Name that file in the proposal issue instead of marking it with a comment: `node kuba lint` rejects comments.

**If you are the integrator lane:**

1. Make the change in contracts/, update or add the matching mock in contracts/mocks/, and keep it additive whenever possible.
2. Run `node kuba check`.
3. Ship it like any other task with the `contract` label, and close the proposal issue from the PR.
4. Remind your human to announce "contracts changed, everyone run /sync" to the team.
