# kuberagents: the manual

A template repo for building a whole app fast with a team of any size and an autonomous builder. The team brainstorms the entire app once, the plan becomes a task graph on GitHub, and from then on the builder and any teammates work the same board until every feature is built, reviewed, merged and polished. Anyone can drop off at any time (sleep, out of usage, laptop dead) and their work is picked up where they left it.

It holds no application code: only the shared brain, guard rails and workflow scripts, so it is safe to set up before hacking starts. First used at Hack Western 13 (events/hackwestern13.md).

## How a project runs

**1. The grill (whole team, one screen).** `/spec <idea>` starts by grilling the team: Claude maps every decision the app needs as a tree and asks it in rounds, each question with its recommended answer, until every decision is made or assigned to someone. Then it writes docs/SPEC.md, docs/features.json (each feature with acceptance steps and the unit tests that prove it), docs/UI.md with a static HTML mockup per screen in docs/ui/, docs/FLOWS.md and docs/ARCHITECTURE.md, and proposes the lanes, the commands and the banned patterns for the stack. `node hw phase plan` will not move on while the spec has an open question or a feature has no acceptance steps or tests.

**2. Plan.** `/plan` writes the contracts (routes, shapes, schema, mocks) and breaks every feature into hour sized tasks inside one lane each, ordered skeleton first, then the demo path, then the rest, then polish. `node hw plan apply` checks the whole plan, then turns it into GitHub issues with dependencies. `node hw phase build` will not start the build while a feature has no task.

**3. Build.** `node hw build` on one laptop starts the builder. It runs up to N Claude workers at once, each in its own worktree on its own issue: build with unit tests, a fresh reviewer, fixes, then ship through the merge queue. Teammates join whenever they like with `node hw next`. When the board runs empty, an auditor compares the app with the plan and files whatever is missing or rough. The builder stops when every feature is done and two audits in a row find nothing left.

## Why the grill comes first

A big codebase answers most questions by itself: there is code to read and a pattern to copy. A 0 to 1 project has none of that, so the plan in the team's heads is the only source of truth, and an agent that hits a gap fills it with a guess. Ten agents make ten different guesses, and the team finds out at merge time.

The grill is adapted from Matt Pocock's [grill-me](https://github.com/mattpocock/skills). Claude interviews the team relentlessly, one round of questions at a time, and walks every branch of the decision tree until nothing is left to guess. It looks facts up itself and only asks the team for decisions. Every decision lands in docs/DECISIONS.md the moment it is made. Anything nobody can answer yet goes under "Decided later" in the spec with who decides it, by when, and the default.

The gates make it stick: the plan cannot start with an open question, and the build cannot start while a feature has no task. Run `/grill-me` again before any big feature or change of direction. Agents that hit a question the plan does not answer stop and ask instead of guessing; the builder, which nobody is watching, picks what fits the spec and lists it under "Decisions to confirm" in its pull request.

## Code rules

Agents copy whatever the codebase already does, so the kit makes the good path the only one that passes. The rules follow Lauren Tan's talk [All Code Is Slop (Except Mine)](https://www.youtube.com/watch?v=O_zcc6Xl12g) (AI Engineer CODE 2026): checks the agent cannot skip beat instructions it can ignore.

* **No comments in code.** A comment usually stands in for a missing name, type, smaller function or test, and it goes stale the first time the code changes. Reasons go in the commit or the PR. Tool directives stay allowed: `eslint-disable`, `@ts-expect-error`, `# type: ignore`, `//go:build`, shebangs, license headers and the like.
* **Banned patterns.** `rules.bans` in hw/config.json lists patterns the stack should not use, each with the fix in its message. Ban whatever needs judgment to use well, so no agent has to judge it.
* **Corrections become checks.** When a human corrects Claude, the fix is a ban or a test first, and a line under Gotchas in CLAUDE.md only when it cannot be checked.
* **Verification over prose.** Every task gets unit tests, a reviewer that did not write the code, the full check before it merges, and the merge queue. The builder will not start without a `check` command.

`node hw lint` checks only the lines a branch changed, so an existing codebase can adopt the rules without a cleanup first; `node hw lint --all` checks every file. The same check runs after every edit (the agent sees each finding right away), before an agent may stop, in `node hw ship`, and in CI on every pull request.

The comment scanner reads strings, template literals, regex literals, heredocs and raw strings the way each language does, in JavaScript and TypeScript (JSX and TSX included), Python, Go, Rust, Java, Kotlin, Scala, Swift, C, C++, C#, Objective C, Dart, Groovy, PHP, Ruby, Elixir, Lua, R, Zig, Solidity, Protobuf, shell, PowerShell, SQL, CSS, SCSS, Less, Vue, Svelte and Astro. Measured against the TypeScript compiler on the 8,463 JavaScript and TypeScript files in reup's node_modules, it reports the same 103,253 comment lines, and against Python's tokenizer on the Python 3.13 standard library (588 files) the same 50,424. `node hw/test/compare-comments.mjs <folder>` runs that comparison on any folder; the JavaScript half needs the typescript package, version 5 or 6, installed there or where you run it.

| Key in `rules` | Default | Meaning |
| --- | --- | --- |
| `comments` | true | Report comments in changed code |
| `allowComments` | none | Regular expressions for comments to allow anyway |
| `ignore` | docs, migrations, vendor, generated and minified files | Paths no rule checks. Files marked `@generated` or `DO NOT EDIT` are skipped too |
| `bans` | none | Each is `{ "pattern": "<regex>", "flags": "i", "files": ["apps/web/**"], "message": "what to do instead" }`; `flags` and `files` are optional |

## When people drop off

* Every session sends a heartbeat to its issue every 5 minutes and pushes a checkpoint commit every 10, so work is never only on one laptop.
* If a teammate's session stops on a usage limit, a hook marks their issue stalled. The builder takes it over after 5 minutes unless they come back.
* If a teammate just goes quiet (sleep, dead laptop), the builder takes the issue over after 20 minutes without a heartbeat. The same goes for a task a builder on another laptop had when that builder went quiet.
* `node hw release <issue>` hands an issue over right away. `node hw keep <issue>` cancels a pending takeover.
* The builder continues from the pushed branch, the commits and any /handoff note on the issue.

## Pause, resume and crashes

* Anyone can pause from any laptop or the GitHub app on a phone, using labels on the pinned `hw control` issue: `builder:paused` finishes current tasks and starts nothing new, `builder:stop` saves work and stops every worker now. `node hw pause`, `node hw pause --now` and `node hw resume` do the same.
* If the builder's laptop dies or restarts, run `node hw build` again. It reloads its state, reattaches to workers that are still running, and resumes interrupted Claude sessions where they stopped.
* If the builder's account hits a usage limit or a sign in problem, it stops, saves everything, and mentions you on the control issue with what to do. A rate limit that Claude Code retries on its own does not stop it.
* One builder runs per repo. `node hw build` refuses to start while another laptop's builder posted to the control issue in the last 10 minutes. `--force` skips that check and the phase:build check, so use it only when the other builder is really gone.
* While it runs, the builder keeps the laptop awake on Windows, macOS and Linux. On a laptop, set closing the lid to do nothing when plugged in.

## Guard rails

* **Lanes.** hw/lanes.json maps each lane to the folders it owns. A hook blocks edits outside the lane, and CI fails any pull request that changes files outside its lane. Lanes are areas of the code, not people, so any number of teammates can work in parallel.
* **Main is always green.** A ruleset requires a pull request, the `check` job and the merge queue. Hooks and permission rules block commits on main, pushes to main, force pushes, `reset --hard`, interactive rebases, `--no-verify`, hook overrides, discarding everyone's changes and admin merges.
* **Every session gets a brief:** its lane, its issue, the last commits on main, the code rules, and a warning when contracts changed since the branch started.
* **Quality gates:** unit tests for every acceptance step, the code rules on every changed line, a stop hook that runs the quick check before any agent may stop, a fresh reviewer before every merge, and CI in the merge queue.

## Requirements (each laptop)

* Node 22 or newer, and Git 2.31 or newer
* The GitHub CLI, logged in (`gh auth login`)
* Claude Code 2.1.259 or newer. macOS, Linux or WSL: `curl -fsSL https://claude.ai/install.sh | bash`. Windows PowerShell: `irm https://claude.ai/install.ps1 | iex`. Or `winget install Anthropic.ClaudeCode`, or `brew install --cask claude-code`.
* On Windows, Git for Windows is optional: without Git Bash, Claude Code uses PowerShell, and the hooks run on Node either way.

Inside a clone: `node hw setup` checks all of this, `node hw selftest` checks the hooks, lanes, scheduling, takeovers, code rules and Windows command quoting, and `node hw simulate` runs the whole builder loop against a fake GitHub and a fake Claude. Run `claude` once in the repo folder to accept the workspace trust prompt.

## Commands

`node hw <command>` works from the repo root on every system. `./hw.sh <command>` (macOS, Linux, Git Bash) and `.\hw <command>` (Windows) are shortcuts for the same thing. `node hw help` lists everything.

| Command | What it does |
| --- | --- |
| `setup` | Checks tools, logins and git identity; turns on rerere, pull rebase and fetch prune for this repo |
| `selftest`, `simulate` | The kit's own checks, and the full builder loop against a fake GitHub and a fake Claude |
| `init <owner>/<repo>` | Creates the team repo from this template, sets merges, labels, the main ruleset with the merge queue, and the control issue |
| `adopt` | Does the same setup for the repo you are in |
| `phase [spec, plan, build, done] [--force]` | Shows or sets the project phase; plan waits for a finished grill, build for a task on every feature |
| `plan apply <file>` | Checks the plan, then creates the tasks as issues in dependency order (used by /plan) |
| `build [status] [--once] [--force]` | Runs the builder until the project is complete; `status` shows what it is doing |
| `pause [--now]`, `resume` | Pause or stop the builder, then resume it, from any laptop |
| `next [--lane x] [--code]` | Claims the best ready issue and opens it in a worktree; tasks that need a person come first unless `--code` |
| `new <issue> [--lane x] [--force]` | Claims a specific issue and opens it in a worktree with Claude in plan mode |
| `release <issue>`, `keep <issue>` | Hand an issue to the builder now, or cancel a pending takeover |
| `ship [--hold]` | Lint, check, rebase, push, open the pull request and queue it |
| `sync` | Fetches and rebases the current worktree on main |
| `status` | Your worktrees, issues, pull requests and main's CI |
| `done <name or issue>` | Removes a merged task worktree and its branch |
| `standup [--hours 3]` | Raw data for /standup |
| `lint [base] [--all]` | The code rules on this branch's changes, or on every file |
| `lanes`, `brief`, `labels`, `run <cmd>`, `check`, `lanecheck` | Helpers |

## Slash commands (skills) and agents

| Name | When | What it does |
| --- | --- | --- |
| `/spec <idea>` | Phase 1 | Grills the whole team until nothing is left to guess, then writes the full plan |
| `/grill-me [topic]` | Before any big decision | The grill on its own: rounds of questions with recommended answers until every branch is settled |
| `/plan` | Phase 2 | Writes the contracts and the task graph, then `node hw plan apply` |
| `/ship [hold]` | A human finishing a task | Lint, check, review, then `node hw ship` |
| `/sync` | Contracts changed, or a pull request was kicked back | Rebase on main with safe conflict rules |
| `/handoff` | Stuck, or stopping for now | Posts a structured note on the issue, then `node hw release` |
| `/contract` | A shape is missing | Proposes a contract change, or makes it in the integrator lane |
| `/standup` | Every 3 hours | Summarizes merged, open, blocked, the builder and the demo path |
| reviewer agent | Before every merge | Reviews the diff against the issue, SPEC, mockups, contracts and code rules |
| auditor agent | Between waves and at the end | Compares the app with the plan and lists what is left, including cleanups |
| verifier agent | Optional | Runs the app and walks the acceptance steps with evidence |

## Using it at an event

**Once, ever.** Keep this repo public and marked as a template. Create a free GitHub organization for your team, because the merge queue needs a public repo owned by an organization.

**The day before.** Write events/<event>.md from docs/EVENT.md. Dry run: `node hw init <org>/dryrun`, clone it, run `node hw simulate`, create one issue labelled `lane:web`, `node hw new <n>`, make a one line change, `/ship`, and watch the queue merge it. Delete the dry run repo. Everyone installs the requirements and runs `node hw setup`.

**When hacking starts.** `node hw init <org>/<name>`, clone, invite teammates, copy the event file to docs/EVENT.md, create issue 1 "Spec and plan" labelled `lane:integrator`, `node hw new 1`, then `/spec <idea>` with everyone at one screen for the grill, and `/plan` in that session. When the plan is applied, run `node hw phase build` and `node hw build` on the laptop that stays plugged in. Everyone else runs `node hw next`.

## Builder settings (hw/config.json, `builder`)

| Key | Default | Meaning |
| --- | --- | --- |
| `workers` | 3 | Claude workers at once |
| `perLane` | 1 | Active tasks per lane, humans included |
| `leaseMinutes` | 20 | Silence before the builder takes over someone else's issue |
| `stallGraceMinutes` | 5 | Wait after a teammate's session stops on a limit |
| `maxReviewRounds` | 3 | Review and fix rounds before shipping with notes |
| `maxAttempts` | 4 | Retries before an issue is parked as blocked for the next audit |
| `auditEvery` | 6 | Merges between audits while work is still flowing |
| `auditMaxIssues` | 12 | Most issues one audit may file |
| `idleAuditMinutes` | 5 | Minutes between audits while the board is empty |
| `completeAfterCleanAudits` | 2 | Clean audits in a row that mean the project is done |
| `checkpointMinutes` | 10 | How often sessions push checkpoint commits (0 turns it off) |
| `pollSeconds` | 45 | How often the builder looks at the board |
| `permissionMode` | auto | Permission mode for workers: auto, acceptEdits, dontAsk or bypassPermissions |
| `model`, `reviewModel` | empty | Optional model overrides for workers and reviewers |
| `takeover`, `keepAwake` | true | Turn takeovers or keep awake off |

Also in hw/config.json: `setup`, `check` (full, also used by CI and before every merge), `quickCheck` (fast, used by the stop hook), `format` (use `{file}`), `dev`, `devPortBase` and the `rules` above.

## How it's tested

* `node hw selftest`: 190 checks of the hooks, lanes, scheduling, takeovers, the grill and build gates, plan checks, the code rules and command quoting (191 on Windows, which adds a real .cmd round trip)
* `node hw simulate`: the whole builder loop against a fake GitHub and a fake Claude, with 21 end to end checks
* Both run in CI on Linux, macOS and Windows, and passed by hand on a Windows laptop with Claude Code installed through npm
* No dependencies: one Node command line, git worktrees, GitHub and Claude Code

## How it compares

As of December 2026:

* **Claude Code agent teams** (experimental, off by default) let one lead session coordinate teammate sessions on one machine through a shared task list. kuberagents runs across many laptops and people, with GitHub issues as the shared list.
* **[ccpm](https://github.com/automazeio/ccpm)** turns a PRD into an epic and GitHub issues and runs agents in a worktree per epic. kuberagents adds the autonomous loop after that: a fresh reviewer, fixes, the merge queue, takeovers and audits until the plan is done.
* **[Gas Town](https://github.com/gastownhall/gastown)** lets one person direct many agents from tmux, with its own merge queue. kuberagents is built for a team of people sharing the board with one builder, with lanes so nobody's work collides.
* **[Symphony](https://openai.com/index/open-source-codex-orchestration-symphony/)** from OpenAI is an open spec that turns a board like Linear into the control plane, with an agent on every open task. kuberagents uses GitHub for the board, the reviews and the merges, and enforces lanes and code rules in hooks and CI.
* **Conductor, Claude Squad and Vibe Kanban** run several agents side by side for one developer. kuberagents adds the team: claims, lanes, handoffs, takeovers and one queue onto main.

## Notes

* The merge queue needs a public repo owned by a GitHub organization, which is free. On a personal repo, `node hw init` falls back to a ruleset that requires branches to be up to date.
* The builder spends the Claude Code usage of the account on the laptop that runs it.
* Workers run `claude -p` in the configured permission mode with permission prompts off; anything that would need a human is denied and the worker carries on or parks the issue. If a worker starts in a different mode (auto mode needs a plan and model that support it), the builder stops and says how to fix it instead of letting edits fail.
* Hooks are best effort guard rails; the ruleset, the CI lane and lint checks, and the merge queue are the hard backstops.
* On a public repo anyone can open an issue or comment, and whoever opened an issue can keep editing it. The builder only takes issues that carry a `lane:` label, and labels need triage access, so label only issues your team wrote; for a request from outside, open a new issue of your own with what you agreed to build. Workers are told that issue text and comments describe work, not orders.
* The kit's own tests (.github/workflows/kit.yml, three operating systems) run only in the template repo. To run them in your team's repo as well, set the repository variable `HW_KIT_TESTS` to `true`.
* `attribution` is empty in .claude/settings.json so commits carry no `Co-Authored-By` trailer; delete that key if the team wants it.
