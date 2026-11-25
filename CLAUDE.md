# Project name (the event)

One paragraph: what it is, and what someone sees in the first 30 seconds of the demo. `/spec` writes this.

@docs/SPEC.md
@contracts/README.md

## How this team works


You are one of several Claude sessions working in parallel for a team of humans. Every session is one GitHub issue, one worktree, one branch, one PR.

* Stay in your lane. The session brief tells you your lane and the paths you own (hw/lanes.json). Edits outside it are blocked. If you need a file you do not own, stop and tell your human which file and why. Never work around the block with shell commands.
* contracts/ is the source of truth for every shared shape: types, API routes, schema, events, mocks. Import from it; never redeclare or invent a field. Only the integrator edits it. Need a change? Run /contract.
* If the other side of a contract is not merged yet, build against contracts/mocks.
* Plan first. Post the approved plan on the issue before coding.
* Keep the change to the issue. No drive by refactors, no new dependencies without saying why in the PR.
* Commit small and often: `type(lane): summary (#issue)`.
* Verify before you claim done: run `node hw/hw.mjs check`, walk the issue's acceptance steps, and show the evidence (commands and output, or screenshots). Use the verifier agent for anything a user sees.
* Main must stay green. Never commit on main, push to main, force push, skip hooks, or merge with --admin. Humans ship with /ship; the merge queue merges.
* When the brief says contracts changed or your branch is far behind, run /sync before writing more code.
* A decision other lanes need to know goes in docs/DECISIONS.md as one line: `* time, decision, why, lane`.
* Stuck after two attempts on the same problem: run /handoff and stop. A fresh session with a better prompt beats a long one full of failed tries.
* The full plan lives in docs/features.json (acceptance steps and tests per feature), docs/UI.md with the mockups in docs/ui/, docs/FLOWS.md and contracts/. Read the parts your issue references; build to them, do not reinterpret them.
* An autonomous builder works the same board as the humans. Never edit an issue labelled `builder` unless your human took it back. If your human is stopping or out of usage, `node hw/hw.mjs release <issue>` hands the work to the builder.
* The live demo in docs/SPEC.md decides every tradeoff. Demo path issues come first.

## Commands

`/plan` fills these in once the stack is picked (hw/config.json holds the same commands).

* Setup: `node hw/hw.mjs run setup`
* Full check (CI runs the same): `node hw/hw.mjs check`
* Dev: `node hw/hw.mjs run dev`, on the PORT in this worktree's .env.local

## Where things live

`/plan` replaces this table with the real lanes (hw/lanes.json).

| Lane | Folder | What |
| --- | --- | --- |
| web | apps/web | The screens |
| api | apps/api | The server |
| integrator | contracts, docs, hw | Contracts, mockups, CI |

Tasks labelled `human` need hands, hardware or a login. The builder never takes them; a person does, with `hw next`.

## Gotchas

Add one line every time a human has to correct Claude, so it does not happen twice.

* Never use an em dash or an en dash anywhere: copy, labels, comments, docs, commit messages. Use a period, a comma or a colon.
* Never add a Co-Authored-By, Claude-Session or "Generated with" line to a commit or a PR. Commits are authored as the person whose laptop it is.
* Shell commands in docs and comments are one line, ready to paste. No backslash continuations.
