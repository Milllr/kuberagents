<img src=".github/readme/kuberagents.gif" width="100%" alt="hw simulate running the whole builder loop against a fake GitHub and a fake Claude: tasks built, reviewed, fixed, queued and merged lane by lane, two takeovers, a usage limit, a comment caught by the code rules, the audits, and all 19 checks passing">

# kuberagents

Kubernetes for multiple people working on the same 0 -> 1 project. Large repos can scope features and agents won't generally interfere with each other but when building a 0 -> 1 full project, it's hard to have them not overlap domain. That's what kuberagents solves. Specialized for ad hoc, fast builds or hackathons.

<img src=".github/readme/kuberagents.svg" width="100%" alt="spec, plan, then build: teammates and Claude workers each stay in their own lane and everything lands on main through one merge queue">

## Try it

```
git clone https://github.com/Milllr/kuberagents && cd kuberagents
./hw.sh setup
./hw.sh simulate
```

On Windows it's `.\hw` instead. You need Git, Node 22, the GitHub CLI and Claude Code.

[the manual](docs/MANUAL.md) · [the cheat sheet](CHEATSHEET.md) · first used to build [reup](https://github.com/Milllr/reup) at Hack Western 13
