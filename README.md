<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/hero-dark.svg">
  <img src="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/hero-light.svg" width="100%" alt="kuberagents. Teammates and Claude workers build in their own lanes, Claude takes over a task when its teammate goes quiet, and everything lands on main through one merge queue.">
</picture>

<p align="center">Kubernetes for multiple people working on the same 0 -> 1 project. Specialized for ad hoc, fast builds or hackathons.</p>

<p align="center">
  <a href="https://github.com/Milllr/kuberagents/actions/workflows/kit.yml"><img src="https://github.com/Milllr/kuberagents/actions/workflows/kit.yml/badge.svg" alt="kit tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-3ddc97" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-22%2B-7c5cff" alt="Node 22 or newer">
  <img src="https://img.shields.io/badge/dependencies-none-7c5cff" alt="No dependencies">
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/stats-dark.svg">
  <img src="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/stats-light.svg" width="100%" alt="0 dependencies. 190 self checks. 21 simulation checks. 3 OSes in CI. 36 PRs merged at Hack Western 13.">
</picture>

## Try it

```
git clone https://github.com/Milllr/kuberagents && cd kuberagents
node hw simulate
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/demo-dark.svg">
  <img src="https://raw.githubusercontent.com/Milllr/kuberagents/main/.github/readme/demo-light.svg" width="100%" alt="A real run of node hw simulate: the builder plans six issues, takes over a quiet teammate and a dead builder, reviews and fixes, hits a usage limit, catches a comment before shipping, fixes a failed CI run, reruns a flaky one, audits twice and passes all 21 checks.">
</picture>

A real run against a fake GitHub and a fake Claude, sped up. No accounts and nothing spent, only Node 22 and Git.

## How it works

1. **`/spec`** Claude grills the whole team until nothing is left to guess (adapted from Matt Pocock's [grill-me](https://github.com/mattpocock/skills)).
2. **`/plan`** The spec becomes contracts and hour sized tasks, one lane each.
3. **`node hw build`** Teammates and Claude workers take tasks off one board and merge through one queue.

## Why it holds up

* **Lanes.** A hook blocks edits outside yours and CI fails a PR that strays.
* **One way onto main.** Pull requests through the merge queue. Force pushes and admin merges are blocked.
* **Takeovers.** Hit a usage limit or go quiet and the builder picks up your task from your branch.
* **No comments in code.** Lauren Tan's rule from [All Code Is Slop (Except Mine)](https://www.youtube.com/watch?v=O_zcc6Xl12g), checked on every edit and in CI.
* **Pause from your phone.** A label on one pinned issue stops the builder.

## Built with it

[reup](https://github.com/Milllr/reup) at Hack Western 13. Three of us merged 36 pull requests in 36 hours, and it won Best Domain Name for wheredidallmyinventorygo.wtf. [Devpost](https://devpost.com/software/reup-w583kr)

## Set up

Each laptop needs Node 22, Git, the GitHub CLI and Claude Code, on macOS, Linux or Windows. `node hw setup` checks all of it. The [manual](docs/MANUAL.md) has the rest.

<p align="center"><a href="docs/MANUAL.md">Manual</a> · <a href="CHEATSHEET.md">Cheat sheet</a> · <a href="LICENSE">MIT license</a></p>
