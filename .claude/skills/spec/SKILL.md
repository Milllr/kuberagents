---
name: spec
description: Phase 1, right after the idea is picked. Grill the whole team until every decision about the app is made, then write the plan every agent builds from: SPEC, features with acceptance steps and tests, UI mockups, user flows and architecture. Run once by the integrator in an integrator lane worktree; rerun to revise.
disable-model-invocation: true
---

The team is at one screen. The idea is: $ARGUMENTS

On a 0 to 1 project there is no code to read yet, so the only source of truth is in the team's heads, and an agent fills every gap it finds with a guess. This phase turns every gap into a decision before anyone builds: after it, any agent or teammate can build any part of the app without asking a question. It is the cheapest hour of the project, so take the time it needs. Do not write application code.

1. Read docs/EVENT.md for the judging format, demo length, tracks and rules. If it is empty, ask for those first.
2. **The grill.** Read .claude/skills/grill-me/SKILL.md and grill us on the idea until the frontier is empty. Grow the tree from these branches:
   * the end goal: what a finished, polished version does, why it matters, and what we want judges to feel
   * the users and the problem they have today
   * every feature, including the small ones that make it feel finished (onboarding, empty states, settings, errors)
   * every screen and what is on it, the look and feel, and any product or brand we want it to feel like
   * the main user flows from first open to the wow moment
   * data: what we store, where it comes from, which APIs and keys we need, and whether we can get them right now
   * the demo, beat by beat, at the event's demo length
   * what is out of scope, what is risky, and what could fail live
   Do not go to step 3 until we confirm you understand exactly what to build.
3. Write the plan files from the decisions. Writing them will turn up questions the grill missed: grill us on each one right away instead of guessing.
   * **docs/SPEC.md**, at most one page (every session loads it): pitch, users, end goals, the demo script, scope, quality bar, then `## Open questions` (empty once the grill is done) and `## Decided later` (each with who decides, by when, and the default if nobody does).
   * **docs/features.json**: every feature with `id`, `title`, `lane`, `priority` (0 highest), `demo` (true if on the demo path), `story`, `acceptance` (observable steps), `tests` (the unit tests that prove it), `screens`, `depends` (feature ids).
   * **docs/UI.md**: design direction, design tokens (colours, type scale, spacing, radius), shared components, and the list of screens.
   * **docs/ui/<screen>.html**: one static mockup per screen, plain HTML and CSS using the tokens, realistic sample content. Open them in the browser with us and iterate until we say they look right.
   * **docs/FLOWS.md**: each user flow as numbered steps naming the screen and the data at every step, including the demo flow.
   * **docs/ARCHITECTURE.md**: stack and why, components, data flow, and lanes that split the work so lanes rarely touch the same files.
4. Propose kuba/lanes.json (folders per lane) and kuba/config.json (setup, check, quickCheck, format, dev, builder settings, and `rules.bans`) for the stack. Bans are patterns this stack should not use, each with the fix in its message, for example `{"pattern": "\\buseEffect\\(", "files": ["apps/web/**"], "message": "derive the value during render or use a query hook"}`. Ban what needs judgment to use well, so agents never have to judge it. Show both files and wait for approval before writing.
5. Fill the project name, event and one line pitch at the top of AGENTS.md.
6. Summarize the plan in ten lines. When we approve, commit, ship it with /ship, and run `node kuba phase plan`. It refuses while docs/SPEC.md has open questions or a feature has no acceptance steps or tests: settle each one with us, then run it again. The next step is /plan.
