# Project name (the event)

One paragraph: what it is, and what someone sees in the first 30 seconds of the demo. `/spec` writes this.

Read docs/SPEC.md and contracts/README.md before you start.

## How this team works

You are one of several AI agent sessions working in parallel for a team of humans. Every session is one GitHub issue, one worktree, one branch, one PR. People pick their own agents (Claude Code, Codex, Gemini CLI, Copilot and others), and these rules are the same for every one of them.

* Start every session with `node kuba brief`: your lane, the paths you own, and what changed on main.
* The team's playbooks live in .claude/skills/. When a rule here says /name, read .claude/skills/name/SKILL.md and follow it. In Claude Code they are slash commands.
* Stay in your lane. The session brief tells you your lane and the paths you own (kuba/lanes.json). A git hook refuses commits that touch anything else, and CI checks it again. If you need a file you do not own, stop and tell your human which file and why. Never work around the block.
* contracts/ is the source of truth for every shared shape: types, API routes, schema, events, mocks. Import from it; never redeclare or invent a field. Only the integrator edits it. Need a change? Run /contract.
* If the other side of a contract is not merged yet, build against contracts/mocks.
* Plan first. Post the approved plan on the issue before coding.
* Keep the change to the issue. No drive by refactors, no new dependencies without saying why in the PR.
* Commit small and often: `type(lane): summary (#issue)`.
* Write no comments in code. Say it with a name, a type, a smaller function or a test; reasons go in the commit or the PR. `node kuba lint` checks every line you change: run it after each change.
* Verify before you claim done: run `node kuba lint` and `node kuba check`, walk the issue's acceptance steps, and show the evidence (commands and output, or screenshots). Use the verifier agent (.claude/agents/verifier.md) for anything a user sees.
* Main must stay green. Never commit on main, push to main, force push, skip hooks (`--no-verify`), or merge with --admin. Git hooks refuse commits and pushes to main. Humans ship with /ship; the merge queue merges.
* When the brief says contracts changed or your branch is far behind, run /sync before writing more code.
* A decision other lanes need to know goes in docs/DECISIONS.md as one line: `* time, decision, why, lane`.
* Stuck after two attempts on the same problem: run /handoff and stop. A fresh session with a better prompt beats a long one full of failed tries.
* The full plan lives in docs/features.json (acceptance steps and tests per feature), docs/UI.md with the mockups in docs/ui/, docs/FLOWS.md and contracts/. Read the parts your issue references; build to them, do not reinterpret them.
* Every line of the plan came out of a grill with the team. If your task raises a question the plan does not answer, do not guess: stop and ask your human, who can settle it with /grill-me.
* An autonomous builder works the same board as the humans. Never edit an issue labelled `builder` unless your human took it back. If your human is stopping or out of usage, `node kuba release <issue>` hands the work to the builder.
* The live demo in docs/SPEC.md decides every tradeoff. Demo path issues come first.

## Commands

`/plan` fills these in once the stack is picked (kuba/config.json holds the same commands).

* Setup: `node kuba run setup`
* Code rules on your changes: `node kuba lint`
* Full check (CI runs the same): `node kuba check`
* Dev: `node kuba run dev`, on the PORT in this worktree's .env.local

## Where things live

`/plan` replaces this table with the real lanes (kuba/lanes.json).

| Lane | Folder | What |
| --- | --- | --- |
| web | apps/web | The screens |
| api | apps/api | The server |
| integrator | contracts, docs, kuba | Contracts, mockups, CI |

Tasks labelled `human` need hands, hardware or a login. The builder never takes them; a person does, with `node kuba next`.

## Gotchas

When a human has to correct an agent, make the correction a check first, so it can never happen again: a ban in kuba/config.json (`rules.bans`: a pattern, the files it covers, and a message that says what to do instead) or a test. kuba/config.json belongs to the integrator, so from any other lane ask your human to have the integrator add the ban. Only when it cannot be checked, add one line here.

* Never use an em dash or an en dash anywhere: copy, labels, comments, docs, commit messages. Use a period, a comma or a colon.
* Never add a Co-Authored-By, a session or thread line, or a "Generated with" line to a commit or a PR. Commits are authored as the person whose laptop it is, and a git hook takes such lines out.
* Shell commands in docs and comments are one line, ready to paste. No backslash continuations.
* kuba/ is the kit, with its own tsconfig. Keep it out of the project's tools: a root tsconfig excludes it (`"exclude": ["kuba"]`), and so does any linter or test config that would reach it, or the project's type check fails on kit files. `node kuba setup` warns when a root tsconfig reaches into it.
