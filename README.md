<img src=".github/readme/kuberagents.gif" width="100%" alt="hw simulate running the whole builder loop against a fake GitHub and a fake Claude: tasks built, reviewed, fixed, queued and merged lane by lane, a takeover, a usage limit, two audits, and all 16 checks passing">

# kuberagents

A hackathon team system where everyone runs their own Claude sessions in parallel and nobody steps on each other.

<img src=".github/readme/kuberagents.svg" width="100%" alt="spec, plan, then build: teammates and Claude workers each stay in their own lane and everything lands on main through one merge queue">

## Try it

```
git clone https://github.com/Milllr/kuberagents && cd kuberagents
./hw.sh setup
./hw.sh simulate
```

On Windows it's `.\hw` instead. You need Git, Node 22, the GitHub CLI and Claude Code.

[the manual](docs/MANUAL.md) · [the cheat sheet](CHEATSHEET.md) · first used to build [reup](https://github.com/Milllr/reup) at Hack Western 13
