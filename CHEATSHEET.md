# Cheat sheet

**North star:** the live demo in docs/SPEC.md. Event times and rules: docs/EVENT.md.

## The three phases

1. **Grill:** everyone at one screen, `/spec <idea>`. Answer every round until nothing is left to guess, then check the mockups and features. `node hw phase plan` refuses while a question is open.
2. **Plan:** `/plan`, approve the task graph, then `node hw phase build` (it refuses while a feature has no task).
3. **Build:** `node hw build` on the laptop that stays plugged in. Everyone else runs `node hw next`.

## Working a task

1. `node hw next` (or `node hw new 12`) from the main checkout
2. Read the plan, push back, approve. Your agent posts it on the issue and builds.
3. Ask for a review (in Claude Code: "use the reviewer agent"), then `/ship` (it runs `node hw lint` and the check first)
4. After it merges: `node hw done 12`, then `node hw next`

## Stopping

| Situation | Do this |
| --- | --- |
| Going to sleep or leaving | `/handoff`, then `node hw release 12` |
| Out of usage | `node hw release 12`. In Claude Code you can also do nothing: the builder takes over in 5 minutes |
| Came back after a stall | `node hw keep 12` |
| Pause the builder | `node hw pause` (finish current work) or `node hw pause --now` |
| Resume the builder | `node hw resume`; if its laptop restarted, run `node hw build` there again |
| Builder hit a usage limit | Wait for the reset (or use one), then `node hw resume` |

From a phone: add or remove `builder:paused` or `builder:stop` on the pinned `hw control` issue.

## When something comes up

| Situation | Do this |
| --- | --- |
| Brief says contracts changed | `/sync` |
| Queue kicked your PR back | Same session: `/sync`, fix, `/ship` |
| Need a file outside your lane | Stop and say so; or `/contract` for a shape |
| The plan does not answer a question | Do not guess: `/grill-me <the question>` with whoever owns it |
| An agent made a mistake you corrected | Make it a check: a ban in hw/config.json `rules.bans` or a test. If it cannot be checked, one line under Gotchas in AGENTS.md |
| Not on Claude Code | `node hw setup --agent codex` (or any name from `node hw agents`). Slash commands become .claude/skills/<name>/SKILL.md |

## Useful commands

* `node hw status` your worktrees, issues, PRs, main CI
* `node hw build status` what the builder is doing (on its laptop)
* `/standup` every 3 hours
* `/usage` your plan limits in Claude Code
* `node hw agents` which agents are installed, and which one builds and reviews

## This project

/plan fills this in once the stack is picked: how to run one part, what CI runs, where keys live.

* `node hw next` gives you the best ready task. Tasks labelled `human` (hardware, logins) come first; add `--code` to skip them, `--lane web` to stay in one lane.
* Never type a key into a file or a chat.
