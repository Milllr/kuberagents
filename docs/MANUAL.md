# kuberagents: the manual


A template repo for building a whole app at a hackathon with a team of any size and an autonomous builder. The team brainstorms the entire app once, the plan becomes a task graph on GitHub, and from then on the builder and any teammates work the same board until every feature is built, reviewed, merged and polished. Anyone can drop off at any time (sleep, out of usage, laptop dead) and their work is picked up where they left it.

It holds no application code: only the shared brain, guard rails and workflow scripts, so it is safe to set up before hacking starts. First used at Hack Western 13 (events/hackwestern13.md).

## How a project runs

**1. Spec (whole team, one screen).** `/spec <idea>` interviews the team about everything: end goals, users, every feature, every screen, the flows and the demo. It writes docs/SPEC.md, docs/features.json (each feature with acceptance steps and the unit tests that prove it), docs/UI.md with a static HTML mockup per screen in docs/ui/, docs/FLOWS.md and docs/ARCHITECTURE.md. You iterate until everyone agrees.

**2. Plan.** `/plan` writes the contracts (routes, shapes, schema, mocks) and breaks every feature into hour sized tasks inside one lane each, ordered skeleton first, then the demo path, then the rest, then polish. `hw plan apply` turns that into GitHub issues with dependencies.

**3. Build.** `hw build` on one laptop starts the builder. It runs up to N Claude workers at once, each in its own worktree on its own issue: build with unit tests, a fresh reviewer, fixes, then ship through the merge queue. Teammates join whenever they like with `hw next`. When the board runs empty, an auditor compares the app with the plan and files whatever is missing or rough. The builder stops when every feature is done and two audits in a row find nothing left.

## When people drop off

* Every session sends a heartbeat to its issue every 5 minutes and pushes a checkpoint commit every 10, so work is never only on one laptop.
* If a teammate's session stops on a usage limit, a hook marks their issue stalled. The builder takes it over after 5 minutes unless they come back.
* If a teammate just goes quiet (sleep, dead laptop), the builder takes the issue over after 20 minutes without a heartbeat.
* `hw release <issue>` hands an issue over right away. `hw keep <issue>` cancels a pending takeover.
* The builder continues from the pushed branch, the commits and any /handoff note on the issue.

## Pause, resume and crashes

* Anyone can pause from any laptop or the GitHub app on a phone, using labels on the pinned `hw control` issue: `builder:paused` finishes current tasks and starts nothing new, `builder:stop` saves work and stops every worker now. `hw pause`, `hw pause --now` and `hw resume` do the same.
* If the builder's laptop dies or restarts, run `hw build` again. It reloads its state, reattaches to workers that are still running, and resumes interrupted Claude sessions where they stopped.
* If the builder's account hits a usage limit, it stops, saves everything, and mentions you on the control issue. Use a limit reset (or wait), then `hw resume`.
* On Windows the builder keeps the laptop awake while it runs. Set the lid to "Do nothing" when plugged in, so closing it does not sleep the machine.

## Guard rails

* **Lanes.** hw/lanes.json maps each lane to the folders it owns. A hook blocks edits outside the lane, and CI fails any PR that changes files outside its lane. Lanes are areas of the code, not people, so any number of teammates can work in parallel.
* **Main is always green.** A ruleset requires a PR, the `check` job and the merge queue. Hooks and permission rules block commits on main, pushes to main, force pushes, `reset --hard`, interactive rebases, `--no-verify` and admin merges.
* **Every session gets a brief:** its lane, its issue, the last commits on main, and a warning when contracts changed since the branch started.
* **Quality gates:** unit tests for every acceptance step, a stop hook that runs the quick check before any agent may stop, a fresh reviewer before every merge, and CI in the merge queue.

## Requirements (each laptop)

* Git (on Windows, Git for Windows, which gives Git Bash for Claude Code's Bash tool and the hooks)
* Node 22, the GitHub CLI logged in (`gh auth login`)
* Claude Code (Windows: `irm https://claude.ai/install.ps1 | iex`; macOS or Linux: `curl -fsSL https://claude.ai/install.sh | bash`)

Inside a clone: `.\hw setup`, `.\hw selftest` (30 checks) and `.\hw simulate` (runs the whole builder loop against a fake GitHub and a fake Claude, 16 checks). Run `claude` once in the repo folder to accept the workspace trust prompt.

## Commands

Run from PowerShell as `.\hw <command>`, from Git Bash, macOS or Linux as `./hw.sh <command>`, or anywhere as `node hw/hw.mjs <command>`.

| Command | What it does |
| --- | --- |
| `setup` | Checks tools, logins and git settings; turns on rerere, pull rebase and fetch prune |
| `selftest` | Hooks, lane rules, scheduling and takeover rules against sample cases |
| `simulate` | The full builder loop against a fake GitHub and a fake Claude |
| `init <org>/<repo>` | Creates the public hack repo from this template, sets merges, labels, the main ruleset with the merge queue, and the control issue |
| `phase [spec, plan, build, done]` | Shows or sets the project phase |
| `plan apply <file>` | Creates the planned tasks as issues in dependency order (used by /plan) |
| `build` | Runs the builder until the project is complete; `build status` shows what it is doing |
| `pause [--now]`, `resume` | Pause or stop the builder, then resume it, from any laptop |
| `next [--lane x]` | Claims the best ready issue and opens it in a worktree |
| `new <issue> [--lane x] [--force]` | Claims a specific issue and opens it in a worktree with Claude in plan mode |
| `release <issue>`, `keep <issue>` | Hand an issue to the builder now, or cancel a pending takeover |
| `ship [--hold]` | Check, rebase, push, open the PR and queue it |
| `sync` | Fetches and rebases the current worktree on main |
| `status` | Your worktrees, issues, PRs and main's CI |
| `done <name or issue>` | Removes a merged task worktree and its branch |
| `standup [--hours 3]` | Raw data for /standup |
| `lanes`, `brief`, `labels`, `run <cmd>`, `lanecheck` | Helpers |

## Slash commands (skills) and agents

| Name | When | What it does |
| --- | --- | --- |
| `/spec <idea>` | Phase 1 | Brainstorms the whole app with the team and writes the full plan |
| `/plan` | Phase 2 | Writes the contracts and the task graph, then `hw plan apply` |
| `/ship [hold]` | A human finishing a task | Check, review, then `hw ship` |
| `/sync` | Contracts changed, or a PR was kicked back | Rebase on main with safe conflict rules |
| `/handoff` | Stuck, or stopping for now | Posts a structured note on the issue, then `hw release` |
| `/contract` | A shape is missing | Proposes a contract change, or makes it in the integrator lane |
| `/standup` | Every 3 hours | Summarizes merged, open, blocked, the builder and the demo path |
| reviewer agent | Before every merge | Reviews the diff against the issue, SPEC, mockups and contracts |
| auditor agent | Between waves and at the end | Compares the app with the plan and lists what is left |
| verifier agent | Optional | Runs the app and walks the acceptance steps with evidence |

## Using it at an event

**Once, ever.** Keep this repo public and marked as a template. Create a free GitHub organization for your hackathon team, because the merge queue needs a public repo owned by an organization.

**The day before.** Write events/<event>.md from docs/EVENT.md. Dry run: `.\hw init <org>/dryrun`, clone it, run `.\hw simulate`, create one issue labelled `lane:web`, `.\hw new <n>`, make a one line change, `/ship`, and watch the queue merge it. Delete the dry run repo. Everyone installs the requirements and runs `.\hw setup`.

**When hacking starts.** `.\hw init <org>/<name>`, clone, invite teammates, copy the event file to docs/EVENT.md, create issue 1 "Spec and plan" labelled `lane:integrator`, `.\hw new 1`, then `/spec <idea>` and `/plan` in that session. When the plan is applied, run `.\hw phase build` and `.\hw build` on the laptop that stays plugged in. Everyone else runs `.\hw next`.

## Builder settings (hw/config.json, `builder`)

| Key | Default | Meaning |
| --- | --- | --- |
| `workers` | 3 | Claude workers at once |
| `perLane` | 1 | Active tasks per lane, humans included |
| `leaseMinutes` | 20 | Silence before the builder takes over a teammate's issue |
| `stallGraceMinutes` | 5 | Wait after a teammate's session stops on a limit |
| `maxReviewRounds` | 3 | Review and fix rounds before shipping with notes |
| `maxAttempts` | 4 | Retries before an issue is parked as blocked for the next audit |
| `auditEvery` | 6 | Merges between audits while work is still flowing |
| `completeAfterCleanAudits` | 2 | Clean audits in a row that mean the project is done |
| `checkpointMinutes` | 10 | How often sessions push checkpoint commits (0 turns it off) |
| `model`, `reviewModel` | empty | Optional model overrides for workers and reviewers |
| `takeover`, `keepAwake` | true | Turn takeovers or keep awake off |

Also in hw/config.json: `setup`, `check` (full, also used by CI and before every merge), `quickCheck` (fast, used by the stop hook), `format` (use `{file}`), `dev` and `devPortBase`.

## Notes

* On a personal repo, `hw init` falls back to a ruleset that requires branches to be up to date, since the merge queue is not available there.
* Workers run `claude -p` in auto permission mode with no prompts; anything that would need a human is denied and the worker carries on or parks the issue.
* Hooks are best effort guard rails; the ruleset, the CI lane check and the merge queue are the hard backstops.
* `attribution` is empty in .claude/settings.json so commits carry no `Co-Authored-By` trailer; delete that key if the team wants it.
