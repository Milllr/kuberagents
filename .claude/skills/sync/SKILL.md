---
name: sync
description: Bring this task branch up to date with main without losing anyone's work. Use when the session brief says contracts changed or the branch is behind, when the merge queue kicks a PR back, or inside /ship.
---

1. Make sure you are on a lane branch, not main.
2. `git fetch origin` then `git rebase --autostash origin/main`.
3. If it stops on conflicts, list them with `git diff --name-only --diff-filter=U` and handle each file:
   * Lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `uv.lock`, `poetry.lock`): take main's copy with `git checkout --ours <file>` (during a rebase, "ours" is main). After the rebase finishes, run `node hw/hw.mjs run setup` to regenerate it with your packages and commit the result.
   * Files in your lane: keep main's changes and reapply your intent on top. Read both sides before choosing; never drop someone else's code.
   * Files outside your lane, contracts/ and cross cutting files: take main's copy with `git checkout --ours <file>`, then change your own code to fit it.
   * `git add <file>` then `git rebase --continue`.
4. If the same conflict comes back twice, or a contract change breaks your plan, run `git rebase --abort`, run /handoff explaining the conflict, and tell your human. The integrator resolves cross lane conflicts.
5. Run `node hw/hw.mjs check` and report the result in one line.
