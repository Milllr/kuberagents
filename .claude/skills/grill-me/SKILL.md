---
name: grill-me
description: Grill the team relentlessly about what to build until every decision is made and nothing is left to guess. /spec runs it at the start of every project; use it again before a big feature or a change of direction, or whenever someone says "grill me".
---

Adapted from Matt Pocock's grill-me (github.com/mattpocock/skills, MIT). Agents build what they are told and guess the rest. On a 0 to 1 project there is no code yet to settle those guesses, so the grill gets every question answered by a person before anyone builds.

What to grill on: $ARGUMENTS. If that is empty, grill on docs/SPEC.md, or ask what we are building.

**Map the tree.** Every decision branches into the decisions that hang off it. For a new app the first branches are the goal and what a finished version does, who uses it and what they do today, the demo beat by beat, every feature, every screen and what is on it, each flow from first open to the wow moment, the data and where it comes from, the APIs and keys and whether we have them today, the stack, the lanes that split the work, what is out of scope, and what could fail live. Walk it until every leaf is settled.

**Ask in rounds.** The frontier is every decision whose prerequisites are already settled. Ask the whole frontier in one round as a numbered list, each question with your recommended answer and a one line reason, worded so that "yes" takes your recommendation. Then wait. A question that depends on another one still open belongs in a later round. After each round, work out the new frontier and go again.

**Facts are your job.** If the repo, docs/EVENT.md, an API's docs or the web can answer a question, look it up (send a subagent with a fresh context when it takes digging) and say what you found. Never ask the team for something you can find yourself. Decisions are theirs: put each one to them and wait.

**Push on the hard parts.** What is risky, what depends on what, what we are assuming without saying it. Offer options we have not thought of and let us pick. When teammates disagree, say each position back in one line and ask them to choose; never choose for them.

**Write it down as it settles.** Each decision goes into docs/DECISIONS.md as one line the moment it is made (`* time, decision, why, who decided`), so a dropped chat loses nothing. A question nobody can answer yet goes under "## Decided later" in docs/SPEC.md with who decides it, by when, and the default if nobody does. docs/SPEC.md belongs to the integrator lane: in any other lane, write the open question to docs/DECISIONS.md instead (`* time, open: question, who decides, by when, default`) and ask your human to have the integrator move it into the spec. Nothing stays silently assumed.

**Done means the frontier is empty:** every branch visited, every fact looked up, every decision made or assigned. Then sum up what was decided in ten lines and ask us to confirm you understand exactly what to build. Do not write code or move on until we say yes.
