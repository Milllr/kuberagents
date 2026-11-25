# Cheat sheet

**North star:** the live demo in docs/SPEC.md. Event times and rules: docs/EVENT.md.

## The three phases

1. **Spec:** everyone at one screen, `/spec <idea>`. Brainstorm the whole app until the mockups and features look right.
2. **Plan:** `/plan`, approve the task graph, then `hw phase build`.
3. **Build:** `hw build` on the laptop that stays plugged in. Everyone else runs `hw next`.

## Working a task

1. `.\hw next` (or `.\hw new 12`) from the main checkout
2. Read the plan, push back, approve. Claude posts it on the issue and builds.
3. "use the reviewer agent", then `/ship`
4. After it merges: `.\hw done 12`, then `.\hw next`

## Stopping

| Situation | Do this |
| --- | --- |
| Going to sleep or leaving | `/handoff`, then `.\hw release 12` |
| Out of usage | Nothing; the builder takes over in 5 minutes. Or `.\hw release 12` |
| Came back after a stall | `.\hw keep 12` |
| Pause the builder | `.\hw pause` (finish current work) or `.\hw pause --now` |
| Resume the builder | `.\hw resume`; if its laptop restarted, run `.\hw build` there again |
| Builder hit a usage limit | Use a reset, then `.\hw resume` |

From a phone: add or remove `builder:paused` or `builder:stop` on the pinned `hw control` issue.

## When something comes up

| Situation | Do this |
| --- | --- |
| Brief says contracts changed | `/sync` |
| Queue kicked your PR back | Same session: `/sync`, fix, `/ship` |
| Need a file outside your lane | Stop and say so; or `/contract` for a shape |
| Claude made a mistake you corrected | One line under Gotchas in CLAUDE.md |

## Useful commands

* `.\hw status` your worktrees, issues, PRs, main CI
* `.\hw build status` what the builder is doing (on its laptop)
* `/standup` every 3 hours
* `/usage` your plan limits

## This project

/plan fills this in once the stack is picked: how to run one part, what CI runs, where keys live.

* `.\hw next` gives you the best ready task. Tasks labelled `human` (hardware, logins) come first; add `--code` to skip them, `--lane web` to stay in one lane.
* Never type a key into a file or a chat.
