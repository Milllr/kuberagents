<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/hero-dark.svg">
  <img src="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/hero-light.svg" width="100%" alt="kuberagents. Teammates and AI agents build in their own lanes, an agent takes over when a teammate goes quiet, and every task lands on main through one merge queue.">
</picture>

<p align="center">Kubernetes for multiple people working on the same 0 -> 1 project. Specialized for ad hoc, fast builds or hackathons.</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/use-case-dark.svg">
  <img src="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/use-case-light.svg" width="100%" alt="Built for 0 to 1. Any team size. Any AI agent. Main stays green.">
</picture>

<p align="center"><a href="https://github.com/Milllr/kuberagents/actions/workflows/kit.yml"><picture><source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/actions/workflow/status/Milllr/kuberagents/kit.yml?branch=main&style=flat-square&label=kit%20tests&labelColor=2B2B28&color=FAFAF7"><img src="https://img.shields.io/github/actions/workflow/status/Milllr/kuberagents/kit.yml?branch=main&style=flat-square&label=kit%20tests&labelColor=DCDAD4&color=141412" alt="kit tests"></picture></a> <a href="LICENSE"><picture><source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/license/Milllr/kuberagents?style=flat-square&labelColor=2B2B28&color=FAFAF7"><img src="https://img.shields.io/github/license/Milllr/kuberagents?style=flat-square&labelColor=DCDAD4&color=141412" alt="MIT license"></picture></a> <a href="docs/MANUAL.md#requirements-each-laptop"><picture><source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/badge/node-22%20or%20newer-FAFAF7?style=flat-square&labelColor=2B2B28"><img src="https://img.shields.io/badge/node-22%20or%20newer-141412?style=flat-square&labelColor=DCDAD4" alt="Node 22 or newer"></picture></a></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/stats-dark.svg">
  <img src="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/stats-light.svg" width="100%" alt="0 dependencies. 12 AI agents built in, plus any CLI. 235 self checks. 27 simulation checks, run for every agent. 3 OSes in CI. 36 PRs merged at Hack Western 13.">
</picture>

## Try it

```
git clone https://github.com/Milllr/kuberagents && cd kuberagents
node kuba simulate --agent codex --review-agent gemini
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/demo-dark.svg">
  <img src="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/demo-light.svg" width="100%" alt="A real run of node kuba simulate with Codex building and Gemini CLI reviewing: plan apply files six issues, the builder takes over a quiet teammate and a dead builder, keeps a reviewer from committing or pushing, stops on a usage limit, catches a comment before shipping, fixes a failed CI run, reruns a flaky one, audits until two in a row come back clean and passes all 27 checks.">
</picture>

A real run, sped up, with fake agents that talk like Codex and Gemini CLI, against a fake GitHub. No accounts and nothing spent, only Node 22 and Git.

## Why 0 to 1

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/zero-dark.svg">
  <img src="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/zero-light.svg" width="100%" alt="In a big repo, agents need the same shared code, so they wait for each other. From an empty repo, kuberagents writes the contracts and the lanes first, so every agent builds at once.">
</picture>

A big repo already answers most questions, but its shared code makes parallel agents wait on each other. An empty repo answers nothing, so kuberagents grills the team, writes the contracts and draws the lanes first. Then everyone builds at once.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/grill-dark.svg">
  <img src="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/grill-light.svg" width="100%" alt="The grill. /spec asks the whole team in rounds, each answer can open new questions, and the plan only starts once no open question is left.">
</picture>

1. **`/spec`** The agent grills the whole team until nothing is left to guess (adapted from Matt Pocock's [grill-me](https://github.com/mattpocock/skills)). The plan cannot start with a question open.
2. **`/plan`** The spec becomes contracts and hour sized tasks, one lane each.
3. **`node kuba build`** Teammates and agents take tasks off one board and merge through one queue.

## Any AI, one board

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/board-dark.svg">
  <img src="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/board-light.svg" width="100%" alt="Any AI, one board. Claude Code, Codex, Gemini CLI, Copilot CLI and a teammate each take a task from the same board, and every task goes through the same review and merge.">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/works-with-dark.svg">
  <img src="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/works-with-light.svg" width="100%" alt="Works with Claude Code, Codex, Gemini CLI, Copilot CLI, Cursor CLI, Grok Build, OpenCode, Amp, Qwen Code, Droid, Goose, Aider and any other CLI.">
</picture>

Every laptop picks its own agent, and the builder can build with one and review with another. Any other CLI that takes a prompt works with one line of config.

```
node kuba setup --agent codex
```

## Why it holds up

* **Lanes.** Every task branch has one. A git hook refuses commits outside it, whatever agent wrote them, and CI fails a PR that strays.
* **One way onto main.** Pull requests through the merge queue. Nobody commits, pushes or force pushes to main, and admin merges are blocked.
* **Takeovers.** Hit a usage limit or go quiet and the builder picks up your task from your branch.
* **No comments in code.** Lauren Tan's rule from [All Code Is Slop (Except Mine)](https://www.youtube.com/watch?v=O_zcc6Xl12g), checked on every changed line before it ships and in CI.
* **Your name on every commit.** AI credit lines come out of every commit message and PR.
* **Pause from your phone.** A label on one pinned issue stops the builder.

## Built with it

[reup](https://github.com/Milllr/reup) at Hack Western 13. Three of us merged 36 pull requests in 36 hours, and it won Best Domain Name for wheredidallmyinventorygo.wtf. [Devpost](https://devpost.com/software/reup-w583kr)

## Set up

Each laptop needs Node 22, Git, the GitHub CLI and an AI coding agent, on macOS, Linux or Windows. `node kuba setup` checks all of it. The [manual](docs/MANUAL.md) has the rest.

<p align="center"><a href="docs/MANUAL.md">Manual</a> · <a href="CHEATSHEET.md">Cheat sheet</a> · <a href="LICENSE">MIT license</a></p>
