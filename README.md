<img src=".github/readme/kuberagents.gif" width="100%" alt="hw simulate running the whole builder loop against a fake GitHub and a fake Claude: tasks built, reviewed, fixed, queued and merged lane by lane, two takeovers, a usage limit, a comment caught by the code rules, a failed CI run fixed and a flaky one rerun, the audits, and all 21 checks passing">

# kuberagents

[![kit tests](https://github.com/Milllr/kuberagents/actions/workflows/kit.yml/badge.svg)](https://github.com/Milllr/kuberagents/actions/workflows/kit.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-3ddc97)](LICENSE)
![Node 22 or newer](https://img.shields.io/badge/node-22%2B-7c5cff)
![No dependencies](https://img.shields.io/badge/dependencies-none-7c5cff)

Kubernetes for multiple people working on the same 0 -> 1 project. Large repos can scope features and agents won't generally interfere with each other but when building a 0 -> 1 full project, it's hard to have them not overlap domain. That's what kuberagents solves. Specialized for ad hoc, fast builds or hackathons.

Your team and a builder that runs Claude Code workers on its own share one GitHub board. Everyone stays in their own lane, and everything lands on main through one merge queue. Anyone can drop off mid task and their work gets picked up from their pushed branch.

## Grill first, then build

A 0 -> 1 project has no code yet to answer questions, so the only plan is in the team's heads. An agent that hits a gap fills it with a guess, and ten agents make ten different guesses. So kuberagents starts every project with a grill.

1. **Grill.** Everyone at one screen runs `/spec <idea>`. Claude maps every decision the app needs and asks them in rounds, each question with its recommended answer, until nothing is left to guess. Then it writes the spec, the features with their acceptance steps and tests, a mockup for every screen and the flows. The plan can't start while a question is still open.
2. **Plan.** `/plan` turns the spec into contracts and hour sized tasks, one lane each, filed as GitHub issues in dependency order. The build can't start while a feature has no task.
3. **Build.** `node hw build` runs Claude workers on the board, each in its own worktree: build, a fresh review, fixes, then the merge queue. Teammates grab work with `node hw next`. When the board runs empty, an auditor compares the app with the plan and files whatever is missing. It stops when two audits in a row find nothing left.

The grill is adapted from Matt Pocock's [grill-me](https://github.com/mattpocock/skills). Run `/grill-me` again before any big feature or change of direction.

<img src=".github/readme/kuberagents.svg" width="100%" alt="spec, plan, then build: teammates and Claude workers each stay in their own lane and everything lands on main through one merge queue">

## Try it in a minute

```
git clone https://github.com/Milllr/kuberagents && cd kuberagents
node hw simulate
```

That runs the whole loop against a fake GitHub and a fake Claude: the plan, two takeovers, reviews and fixes, a usage limit, a comment caught before it merged, a failed CI run and a flaky one, the audits, done. It needs Node 22 or newer and Git, no accounts, and it spends nothing. The animation at the top is a real run.

## What keeps it from falling apart

* **Lanes.** Each lane owns its folders. A hook blocks an edit outside your lane, and CI fails any pull request that strays.
* **One way onto main.** Pull requests only, through the merge queue, after the full check. Force pushes, `reset --hard`, skipped hooks and admin merges are blocked.
* **Nobody's work gets stuck.** Every session sends a heartbeat every 5 minutes and pushes a checkpoint every 10. A teammate who hits a usage limit or goes quiet gets taken over from their branch and their notes.
* **Clean code, enforced.** No comments in code and no banned patterns, checked after every edit, before an agent stops, before it ships and in CI. This comes from Lauren Tan's talk [All Code Is Slop (Except Mine)](https://www.youtube.com/watch?v=O_zcc6Xl12g): a check the agent can't skip beats an instruction it can ignore.
* **Pause it from your phone.** Labels on one pinned GitHub issue pause or stop the builder from anywhere.

## Built with it

[reup](https://github.com/Milllr/reup) at Hack Western 13. Three of us, 36 hours, 36 pull requests merged: a camera that counts parts on a board, a Cloudflare Worker that decides when to reorder, TinyFish browsers that shop real stores, a React app, a store we built so it could check out for real, and QNX on a Raspberry Pi 5. It also won best domain name for wheredidallmyinventorygo.wtf. [Devpost](https://devpost.com/software/reup-w583kr)

## How it's tested

* More than 150 self checks: the hooks, lanes, scheduling, takeovers, the grill and build gates, plan checks, the code rules and Windows command quoting (`node hw selftest`)
* 21 end to end checks in the simulation above (`node hw simulate`)
* Both run on Linux, macOS and Windows in CI, and passed by hand on Windows with Claude Code installed through npm
* The comment checker agrees line for line with the TypeScript compiler on the 8,463 JavaScript and TypeScript files in reup's node_modules (103,253 comment lines) and with Python's tokenizer on the Python 3.13 standard library (588 files, 50,424 lines). Run the same comparison on your own code with `node hw/test/compare-comments.mjs <folder>`
* No dependencies: one Node command line, git worktrees, GitHub and Claude Code

## How it compares

* **Claude Code agent teams** (experimental) run a lead session and its teammates on one machine.
* **[ccpm](https://github.com/automazeio/ccpm)** turns a PRD into GitHub issues and runs agents in a worktree per epic.
* **[Gas Town](https://github.com/gastownhall/gastown)** has one person directing many agents from tmux.
* **[Symphony](https://openai.com/index/open-source-codex-orchestration-symphony/)** from OpenAI hands every open task on a board like Linear to an agent.
* **Conductor, Claude Squad and Vibe Kanban** run several agents side by side for one developer.

kuberagents is for the case in between: a whole team and an autonomous builder on the same board, with lanes, takeovers and one queue onto main.

## Set up

Each laptop needs Node 22 or newer, Git 2.31 or newer, the GitHub CLI logged in, and Claude Code 2.1.259 or newer, on macOS, Linux or Windows. `node hw setup` checks all of it. `./hw.sh` on macOS and Linux and `.\hw` on Windows work as shortcuts for `node hw`.

Good to know:

* The merge queue needs a public repo owned by a GitHub organization, which is free. On a personal repo it falls back to branches that must be up to date.
* The builder spends your Claude Code usage. When it hits a limit it stops, saves everything and tells you on the control issue.
* The hooks are guard rails. The ruleset, CI and the merge queue are the hard backstops.

[The manual](docs/MANUAL.md) · [the cheat sheet](CHEATSHEET.md) · [the grill](.claude/skills/grill-me/SKILL.md) · MIT license
