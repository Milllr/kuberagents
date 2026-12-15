# kuberagents: the manual

A template repo for building a whole app fast with a team of any size, any AI agent and an autonomous builder. The team brainstorms the entire app once, the plan becomes a task graph on GitHub, and from then on the builder and any teammates work the same board until every feature is built, reviewed, merged and polished. Anyone can drop off at any time (sleep, out of usage, laptop dead) and their work is picked up where they left it.

It holds no application code: only the shared brain, guard rails and workflow scripts, so it is safe to set up before hacking starts. First used at Hack Western 13.

## Cheat sheet

The live demo in docs/SPEC.md decides every tradeoff. Event times and rules live in docs/EVENT.md.

1. **Grill:** everyone at one screen, `/spec <idea>`. Answer every round until nothing is left to guess. `node kuba phase plan` refuses while a question is open.
2. **Plan:** `/plan`, approve the task graph, then `node kuba phase build` (it refuses while a feature has no task).
3. **Build:** `node kuba build` on the laptop that stays plugged in. Everyone else runs `node kuba next`, works the task with their agent, then `/ship`. After it merges: `node kuba done <issue>`, then `node kuba next` again.

| Situation | Do this |
| --- | --- |
| A new teammate | `node kuba invite <github user>`, and they paste the line it prints |
| Going to sleep or out of usage | `/handoff`, then `node kuba release <issue>` |
| Back after a stall | `node kuba keep <issue>` |
| Pause or stop the builder | `node kuba pause` or `node kuba pause --now`, then `node kuba resume`. From a phone: the `builder:paused` and `builder:stop` labels on the pinned `kuba control` issue |
| The brief says contracts changed, or the queue kicked a PR back | `/sync`, fix, `/ship` |
| You need a file outside your lane | Stop and say so, or `/contract` for a shape |
| The plan does not answer a question | Do not guess: `/grill-me <the question>` with whoever owns it |
| You corrected an agent | Make it a check: a ban in `rules.bans` or a test |
| Not on Claude Code | `node kuba setup --agent codex` (any name from `node kuba agents`); slash commands are .claude/skills/<name>/SKILL.md |

/plan adds what this project needs below it: how to run each part, what CI runs and where keys live. Never type a key into a file or a chat.

## How a project runs

**1. The grill (whole team, one screen).** `/spec <idea>` starts by grilling the team: the agent maps every decision the app needs as a tree and asks it in rounds, each question with its recommended answer, until every decision is made or assigned to someone. Then it writes docs/SPEC.md, docs/features.json (each feature with acceptance steps and the unit tests that prove it), docs/UI.md with a static HTML mockup per screen in docs/ui/, docs/FLOWS.md and docs/ARCHITECTURE.md, and proposes the lanes, the commands and the banned patterns for the stack. `node kuba phase plan` will not move on while the spec has an open question or a feature has no acceptance steps or tests.

**2. Plan.** `/plan` writes the contracts (routes, shapes, schema, mocks) and breaks every feature into hour sized tasks inside one lane each, ordered skeleton first, then the demo path, then the rest, then polish. `node kuba plan apply` checks the whole plan, then turns it into GitHub issues with dependencies. `node kuba phase build` will not start the build while a feature has no task.

**3. Build.** `node kuba build` on one laptop starts the builder. It runs up to N agent workers at once (Claude Code unless you pick another agent), each in its own worktree on its own issue: build with unit tests, a fresh reviewer, fixes, then ship through the merge queue. Teammates join whenever they like with `node kuba next`. When the board runs empty, an auditor compares the app with the plan and files whatever is missing or rough. The builder stops when every feature is done and two audits in a row find nothing left.

## Why the grill comes first

A big codebase answers most questions by itself: there is code to read and a pattern to copy. A 0 to 1 project has none of that, so the plan in the team's heads is the only source of truth, and an agent that hits a gap fills it with a guess. Ten agents make ten different guesses, and the team finds out at merge time.

The grill is adapted from Matt Pocock's [grill-me](https://github.com/mattpocock/skills). The agent interviews the team relentlessly, one round of questions at a time, and walks every branch of the decision tree until nothing is left to guess. It looks facts up itself and only asks the team for decisions. Every decision lands in docs/DECISIONS.md the moment it is made. Anything nobody can answer yet goes under "Decided later" in the spec with who decides it, by when, and the default.

The gates make it stick: the plan cannot start with an open question, and the build cannot start while a feature has no task. Run `/grill-me` again before any big feature or change of direction. Agents that hit a question the plan does not answer stop and ask instead of guessing; the builder, which nobody is watching, picks what fits the spec and lists it under "Decisions to confirm" in its pull request.

## Code rules

Agents copy whatever the codebase already does, so the kit makes the good path the only one that passes. The rules follow Lauren Tan's talk [All Code Is Slop (Except Mine)](https://www.youtube.com/watch?v=O_zcc6Xl12g) (AI Engineer CODE 2026): checks the agent cannot skip beat instructions it can ignore.

* **No comments in code.** A comment usually stands in for a missing name, type, smaller function or test, and it goes stale the first time the code changes. Reasons go in the commit or the PR. Tool directives stay allowed: `eslint-disable`, `@ts-expect-error`, `# type: ignore`, `//go:build`, shebangs, license headers and the like.
* **Banned patterns.** `rules.bans` in kuba/config.json lists patterns the stack should not use, each with the fix in its message. Ban whatever needs judgment to use well, so no agent has to judge it.
* **Corrections become checks.** When a human corrects an agent, the fix is a ban or a test first, and a line under Gotchas in AGENTS.md only when it cannot be checked.
* **Verification over prose.** Every task gets unit tests, a reviewer that did not write the code, the full check before it merges, and the merge queue. The builder will not start without a `check` command.

`node kuba lint` checks only the lines a branch changed, so an existing codebase can adopt the rules without a cleanup first; `node kuba lint --all` checks every file. The same check runs in `node kuba ship` and in CI on every pull request, and in Claude Code also after every edit and before the agent may stop.

The comment scanner reads strings, template literals, regex literals, heredocs and raw strings the way each language does, in JavaScript and TypeScript (JSX and TSX included), Python, Go, Rust, Java, Kotlin, Scala, Swift, C, C++, C#, Objective C, Dart, Groovy, PHP, Ruby, Elixir, Lua, R, Zig, Solidity, Protobuf, shell, PowerShell, SQL, CSS, SCSS, Less, Vue, Svelte and Astro. Measured against the TypeScript compiler on the 8,463 JavaScript and TypeScript files in reup's node_modules, it reports the same 103,253 comment lines, and against Python's tokenizer on the Python 3.13 standard library (588 files) the same 50,424.

| Key in `rules` | Default | Meaning |
| --- | --- | --- |
| `comments` | true | Report comments in changed code |
| `allowComments` | none | Regular expressions for comments to allow anyway |
| `ignore` | docs, migrations, vendor, generated and minified files | Paths no rule checks. Files marked `@generated` or `DO NOT EDIT` are skipped too |
| `bans` | none | Each is `{ "pattern": "<regex>", "flags": "i", "files": ["apps/web/**"], "message": "what to do instead" }`; `flags` and `files` are optional |

## When people drop off

* Every session sends a heartbeat to its issue every 5 minutes while it works and pushes a checkpoint commit every 10, so work is never only on one laptop. Claude Code sends them from its hooks. For other agents the builder sends them while its worker runs, and `node kuba new` and `node kuba next` send them while the worktree keeps changing and for 40 minutes after the last change. Checkpoints pause while the builder reviews or ships a task, so a review's scratch edits never reach GitHub.
* If a teammate's Claude Code session stops on a usage limit, a hook marks their issue stalled and the builder takes it over after 5 minutes unless they come back. With other agents, run `node kuba release <issue>` when you run out, or the builder takes over once the heartbeats stop for 20 minutes.
* If a teammate just goes quiet (sleep, dead laptop), the builder takes the issue over after 20 minutes without a heartbeat. The same goes for a task a builder on another laptop had when that builder went quiet.
* `node kuba release <issue>` hands an issue over right away. `node kuba keep <issue>` cancels a pending takeover.
* The builder continues from the pushed branch, the commits and any /handoff note on the issue.

## Pause, resume and crashes

* Anyone can pause from any laptop or the GitHub app on a phone, using labels on the pinned `kuba control` issue: `builder:paused` finishes current tasks and starts nothing new, `builder:stop` saves work and stops every worker now. `node kuba pause`, `node kuba pause --now` and `node kuba resume` do the same.
* If the builder's laptop dies or restarts, run `node kuba build` again. It reloads its state, reattaches to workers that are still running, and resumes interrupted agent sessions where they stopped.
* If the builder's account hits a usage limit or a sign in problem, it stops, saves everything, and mentions you on the control issue with what to do. A rate limit that Claude Code retries on its own does not stop it.
* One builder runs per repo. `node kuba build` refuses to start while another laptop's builder posted to the control issue in the last 10 minutes. `--force` skips that check and the phase:build check, so use it only when the other builder is really gone.
* While it runs, the builder keeps the laptop awake on Windows, macOS and Linux. On a laptop, set closing the lid to do nothing when plugged in.

## Guard rails

* **Lanes.** kuba/lanes.json maps each lane to the folders it owns. Claude Code's hooks block edits outside the lane, a git hook refuses such commits from any agent, and CI fails any pull request that changes files outside its lane. Lanes are areas of the code, not people, so any number of teammates can work in parallel.
* **Main is always green.** A ruleset requires a pull request, the `check` job and the merge queue. Git hooks refuse commits on main and pushes to main from any agent, and in Claude Code hooks and permission rules also block commits on main, pushes to main, force pushes, `reset --hard`, interactive rebases, `--no-verify`, hook overrides, discarding everyone's changes and admin merges.
* **Every session gets a brief:** its lane, its issue, the last commits on main, the code rules, and a warning when contracts changed since the branch started.
* **Quality gates:** unit tests for every acceptance step, the code rules on every changed line, in Claude Code a stop hook that runs the quick check before the agent may stop, a fresh reviewer before every merge, and CI in the merge queue.

## Requirements (each laptop)

* Node 22.18 or newer, and Git 2.31 or newer
* The GitHub CLI, logged in (`gh auth login`)
* An AI coding agent. Claude Code 2.1.259 or newer is the default: macOS, Linux or WSL `curl -fsSL https://claude.ai/install.sh | bash`, Windows PowerShell `irm https://claude.ai/install.ps1 | iex`. Any agent under [Any AI agent](#any-ai-agent) works too.
* On Windows, git comes from Git for Windows, which also runs the git hooks. Claude Code uses its Git Bash when it finds it, and PowerShell otherwise.

Inside a clone: `node kuba join` is the one command a new teammate needs: it runs `node kuba setup`, which checks all of this and installs the git hooks, asks which installed agent they want, and opens it on the best ready task. `node kuba invite <github user>` adds them to the repo and prints the line they paste to get there. Beyond that, `node kuba agents` lists the agents and which ones are installed, `node kuba selftest` checks the hooks, lanes, scheduling, takeovers, agent adapters, code rules and Windows command quoting, and `node kuba simulate` runs the whole builder loop against a fake GitHub and a fake agent. Open your agent once in the repo folder to accept its workspace trust prompt.

## Commands

`node kuba <command>` works from the repo root on every system. `node kuba help` lists everything.

| Command | What it does |
| --- | --- |
| `setup [--agent x]` | Checks tools, logins, git identity and your agent; turns on rerere, pull rebase and fetch prune and installs the git hooks for this repo; `--agent` picks your agent |
| `invite <user>...` | Adds teammates to the repo with push access and prints one line for each: it accepts the invite, clones, and runs `join` |
| `join [--agent x]` | For a new teammate: setup, pick an agent, then `next` |
| `agents` | Lists every agent kuberagents can run, which are installed, and which one builds and reviews |
| `selftest`, `simulate [--agent x] [--review-agent y]` | The kit's own checks, and the full builder loop against a fake GitHub and a fake agent that talks like the one you name |
| `init <owner>/<repo>` | Creates the team repo from this template, sets merges, labels, the main ruleset with the merge queue, and the control issue |
| `adopt` | Does the same setup for the repo you are in |
| `phase [spec, plan, build, done] [--force]` | Shows or sets the project phase; plan waits for a finished grill, build for a task on every feature |
| `plan apply <file>` | Checks the plan, then creates the tasks as issues in dependency order (used by /plan) |
| `build [status] [--agent x] [--review-agent y] [--once] [--force]` | Runs the builder until the project is complete; `status` shows what it is doing |
| `pause [--now]`, `resume` | Pause or stop the builder, then resume it, from any laptop |
| `next [--lane x] [--code] [--agent x] [--no-agent]` | Claims the best ready issue and opens it in a worktree with your agent; tasks that need a person come first unless `--code` |
| `new <issue> [--lane x] [--force] [--agent x] [--no-agent]` | Claims a specific issue and opens it in a worktree with your agent, plan first |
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
| `/plan` | Phase 2 | Writes the contracts and the task graph, then `node kuba plan apply` |
| `/ship [hold]` | A human finishing a task | Lint, check, review, then `node kuba ship` |
| `/sync` | Contracts changed, or a pull request was kicked back | Rebase on main with safe conflict rules |
| `/handoff` | Stuck, or stopping for now | Posts a structured note on the issue, then `node kuba release` |
| `/contract` | A shape is missing | Proposes a contract change, or makes it in the integrator lane |
| `/standup` | Every 3 hours | Summarizes merged, open, blocked, the builder and the demo path |
| reviewer agent | Before every merge | Reviews the diff against the issue, SPEC, mockups, contracts and code rules |
| auditor agent | Between waves and at the end | Compares the app with the plan and lists what is left, including cleanups |
| verifier agent | Optional | Runs the app and walks the acceptance steps with evidence |

In Claude Code these are slash commands and subagents. Every other agent reads the same playbooks from .claude/skills/<name>/SKILL.md, as AGENTS.md tells it, and the builder runs the reviewer and auditor from .claude/agents/ with whichever agent reviews.

## Using it at an event

**Once, ever.** Keep this repo public and marked as a template. Create a free GitHub organization for your team, because the merge queue needs a public repo owned by an organization.

**The day before.** Dry run: `node kuba init <org>/dryrun`, clone it, run `node kuba simulate`, create one issue labelled `lane:web`, `node kuba new <n>`, make a one line change, `/ship`, and watch the queue merge it. Delete the dry run repo. Everyone installs the requirements and runs `node kuba setup`.

**When hacking starts.** `node kuba init <org>/<name>`, clone, `node kuba invite <each teammate>` and send them their lines, fill in docs/EVENT.md from the hacker package, create issue 1 "Spec and plan" labelled `lane:integrator`, `node kuba new 1`, then `/spec <idea>` with everyone at one screen for the grill, and `/plan` in that session. When the plan is applied, run `node kuba phase build` and `node kuba build` on the laptop that stays plugged in. Everyone else runs `node kuba next`.

## Builder settings (kuba/config.json, `builder`)

| Key | Default | Meaning |
| --- | --- | --- |
| `agent` | claude | The agent workers run with (see [Any AI agent](#any-ai-agent)) |
| `reviewAgent` | empty | A different agent for reviews and audits; empty means the same one |
| `workers` | 3 | Agent workers at once |
| `workerMemoryGB` | 2 | Memory each worker may need. The builder runs no more workers than fit in the machine's memory with about 2 GB left free, so a laptop with 8 GB runs 3 and one with 4 GB runs 1; 0 turns the limit off |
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
| `permissionMode` | auto | Permission mode for workers: auto, acceptEdits, dontAsk or bypassPermissions; each agent maps it to its own unattended mode |
| `model`, `reviewModel` | empty | Optional model overrides for workers and reviewers |
| `takeover`, `keepAwake` | true | Turn takeovers or keep awake off |

Also in kuba/config.json: `setup`, `check` (full, also used by CI and before every merge), `quickCheck` (fast, used by the stop hook), `format` (use `{file}`), `dev`, `devPortBase`, the `rules` above and `agents`.

## Any AI agent

Each laptop can use a different agent, and the builder can build with one and review with another. These are built in:

| Agent | Name | How the builder runs it |
| --- | --- | --- |
| Claude Code | `claude` | `claude -p` with stream JSON, a JSON schema for reviews, sessions resume |
| Codex | `codex` | `codex exec --json` in its workspace sandbox with network on and `--approve-for-me`, a strict output schema for reviews, threads resume |
| Gemini CLI | `gemini` | `gemini -p` with stream JSON and YOLO approvals, sessions resume |
| Qwen Code | `qwen` | Headless stream JSON in YOLO approval mode, since its other headless modes cannot edit or run commands, sessions resume |
| GitHub Copilot CLI | `copilot` | `copilot -p` with JSON output, `--allow-all` and a session id kuberagents picks |
| Cursor CLI | `cursor` | `cursor-agent -p --force --trust` with stream JSON, chats resume |
| Grok Build | `grok` | `grok -p --always-approve` with a session id kuberagents picks |
| OpenCode | `opencode` | `opencode run --format json --auto`, sessions resume |
| Amp | `amp` | `amp -x --stream-json` with a settings file that allows its tools and turns its credit lines off, threads resume |
| Factory Droid | `droid` | `droid exec --auto medium` with JSON output, sessions resume |
| Goose | `goose` | `goose run` in auto mode with a named session; people start in chat mode |
| Aider | `aider` | `aider --message-file --yes-always` with `node kuba check` as its test command, its git hooks on and its credit lines off, chat history restored |

Which one runs: `--agent` on the command, then `KUBA_AGENT`, then `git config kuba.agent` on this laptop (`node kuba setup --agent codex` sets it), then `builder.agent` in kuba/config.json for the team, then Claude Code. `builder.reviewAgent` or `--review-agent` picks the reviewer.

Any other command line agent goes under `agents` in kuba/config.json:

```json
"agents": {
  "mycli": { "command": "mycli", "args": ["run", "--yes", "{prompt}"], "newSession": ["--session", "{session}"], "resume": ["--session", "{session}"], "output": "plain", "limit": "rate limit", "account": "not logged in" }
}
```

`{prompt}` becomes an instruction to read .kuba/prompt.md, `{promptFile}` its path, and without either the prompt goes on stdin. `{session}` is an id kuberagents keeps per task, and `{model}` the model setting. `output` is `plain`, where the exit code decides, or one of `claude`, `codex`, `gemini`, `opencode` and `copilot` for an agent that prints one of those event streams. `limit` and `account` are patterns for the text that means a usage limit or a sign in problem, `review` adds arguments for reviews and audits, and `interactive` sets the arguments `node kuba new` opens it with.

What every agent gets:

* The team rules in AGENTS.md. Claude Code reads it through CLAUDE.md, Gemini CLI and Qwen Code through .gemini and .qwen settings, Aider through `--read`, and the rest read AGENTS.md on their own. Prompts point every agent there too.
* The session brief from `node kuba brief`.
* Git hooks in kuba/githooks: commits outside the lane, on main or as an AI identity are refused, AI credit lines and dashes leave commit messages, and pushes to main are refused. `git config kuba.guards false` turns them off for one clone, the kit's own repo for example.
* Reviews that cannot change the work: the builder commits the work first, a review or audit run can neither commit nor push, and the builder undoes anything a reviewer leaves behind. An agent without a schema option is told the exact JSON to answer with, and a reply with more than one answer counts as none.
* Heartbeats and checkpoints: the builder posts them for its workers, and `node kuba new` and `node kuba next` post them while the worktree changes.

Two agents need a note. Codex keeps .git read only inside its sandbox, so its commits and rebases go through its own automatic reviewer; set `builder.permissionMode` to `bypassPermissions` to run it without the sandbox. Aider cannot run shell commands unattended, so the builder puts the issue and its comments in Aider's prompt, Aider checks its edits with `node kuba check`, and a branch that conflicts with main goes to a person.

Only Claude Code also has hooks around each tool call: lanes before an edit, the git guard before a command, lint findings after an edit and the quick check before it stops. Other agents meet the lane and main rules at commit, and the code rules and the check at `node kuba ship` and in CI.

## How it's tested

* `node kuba selftest`: 251 checks of the hooks, lanes, scheduling, takeovers, the grill and build gates, plan checks, every agent adapter, the git hooks, invites, the code rules, log pruning and command quoting (252 on Windows, which adds a real .cmd round trip)
* `node kuba simulate`: the whole builder loop against a fake GitHub and a fake agent, with 27 end to end checks. `--agent` makes the fake talk like any built in agent
* CI type checks the kit with TypeScript 7 in strict mode, runs the self test and the simulation on Linux, macOS and Windows with Node 22, and on Linux with Node 22.18.0 and Node 26 too, with Claude Code and with Codex building while Gemini CLI reviews, and the simulation once more for each of the other agents
* Nothing to install: TypeScript that Node runs as it is, git worktrees, GitHub and the agent you already use

## How it compares

As of December 2026:

* **Claude Code agent teams** (experimental, off by default) let one lead session coordinate teammate sessions on one machine through a shared task list. kuberagents runs across many laptops and people, with GitHub issues as the shared list.
* **[ccpm](https://github.com/automazeio/ccpm)** turns a PRD into an epic and GitHub issues and runs agents in a worktree per epic. kuberagents adds the autonomous loop after that: a fresh reviewer, fixes, the merge queue, takeovers and audits until the plan is done.
* **[Gas Town](https://github.com/gastownhall/gastown)** lets one person direct many agents from tmux, with its own merge queue. kuberagents is built for a team of people sharing the board with one builder, with lanes so nobody's work collides.
* **[Symphony](https://openai.com/index/open-source-codex-orchestration-symphony/)** from OpenAI is an open spec that turns a board like Linear into the control plane, with an agent on every open task. kuberagents uses GitHub for the board, the reviews and the merges, and enforces lanes and code rules in hooks and CI.
* **Conductor, Claude Squad and Vibe Kanban** run several agents side by side for one developer. kuberagents adds the team: claims, lanes, handoffs, takeovers and one queue onto main.

## Notes

* The kit is TypeScript that Node runs directly: Node 22.18 and newer strip the types at load, so there is no build step and nothing to install, and the code uses only syntax Node can strip. kuba/index.js is the one JavaScript file, so an older Node prints which version to install instead of a syntax error. kuba/package.json pins TypeScript and the Node types for the type check in CI.
* The kit keeps its footprint small: the builder deletes worker logs older than 3 days or beyond the newest 60, removes each task's worktree when its PR merges and fits the number of workers to the machine's memory, and Claude Code's stop hook keeps only the newest 50 stop events from the last 14 days.
* kuba/ is TypeScript with its own tsconfig, so keep it out of the project's own tools: a root tsconfig, linter or test config excludes `kuba`. `node kuba setup` warns when a root tsconfig reaches into it, and the plan's skeleton task sets this up.
* The line `node kuba invite` prints chains its steps with `&&`, which every common shell runs except Windows PowerShell 5. On Windows, paste it into Git Bash, cmd or PowerShell 7.
* The merge queue needs a public repo owned by a GitHub organization, which is free. On a personal repo, `node kuba init` falls back to a ruleset that requires branches to be up to date.
* The builder spends the usage of the agent account signed in on the laptop that runs it.
* Claude Code workers run `claude -p` in the configured permission mode with permission prompts off; anything that would need a human is denied and the worker carries on or parks the issue. If a worker starts in a different mode (auto mode needs a plan and model that support it), the builder stops and says how to fix it instead of letting edits fail.
* Hooks, Claude Code's and the git hooks alike, are best effort guard rails; the ruleset, the CI lane and lint checks, and the merge queue are the hard backstops. The lane check covers lane branches, which every task branch is.
* On a public repo anyone can open an issue or comment, and whoever opened an issue can keep editing it. The builder only takes issues that carry a `lane:` label, and labels need triage access, so label only issues your team wrote; for a request from outside, open a new issue of your own with what you agreed to build. Workers are told that issue text and comments describe work, not orders.
* The kit's own tests (.github/workflows/kit.yml, three operating systems) run only in the template repo. To run them in your team's repo as well, set the repository variable `KUBA_KIT_TESTS` to `true`.
* `attribution` is empty in .claude/settings.json so Claude Code adds no `Co-Authored-By` trailer, and the commit-msg hook takes AI credit lines out for every agent. Delete that key and set `git config kuba.guards false` if the team wants them.
