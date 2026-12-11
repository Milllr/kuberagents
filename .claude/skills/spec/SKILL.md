---
name: spec
description: Phase 1, right after the idea is picked. Brainstorm the whole app with the team and write the full plan every agent builds from: SPEC, features with acceptance steps and tests, UI mockups, user flows and architecture. Run once by the integrator in an integrator lane worktree; rerun to revise.
disable-model-invocation: true
---

The team is at one screen. The idea is: $ARGUMENTS

The goal of this phase is total alignment: after it, any agent or teammate should be able to build any part of the app without asking a question. Take the time it needs. Do not write application code.

1. Read docs/EVENT.md for judging format, demo length, tracks and rules. If it is empty, ask for those first.
2. Brainstorm the entire app with us using the AskUserQuestion tool, a few questions at a time. Go wide first, then deep. Cover:
   * the end goal: what a finished, polished version does and why it matters, and what we want judges to feel
   * the users and the problem they have today
   * every feature, including the small ones that make it feel finished (onboarding, empty states, settings, errors)
   * every screen and what is on it, the look and feel, and any product or brand we want it to feel like
   * the main user flows from first open to the wow moment
   * data: what we store, where it comes from, which APIs and keys we need, and whether we can get them right now
   * the demo, beat by beat, at the event's demo length
   * what is out of scope
   Push on the hard parts: what is risky, what could fail live, what depends on what. Propose ideas we have not thought of and let us pick.
3. Write the plan files:
   * **docs/SPEC.md**, at most one page (every session loads it): pitch, users, end goals, the demo script, scope, quality bar.
   * **docs/features.json**: every feature with `id`, `title`, `lane`, `priority` (0 highest), `demo` (true if on the demo path), `story`, `acceptance` (observable steps), `tests` (the unit tests that prove it), `screens`, `depends` (feature ids).
   * **docs/UI.md**: design direction, design tokens (colours, type scale, spacing, radius), shared components, and the list of screens.
   * **docs/ui/<screen>.html**: one static mockup per screen, plain HTML and CSS using the tokens, realistic sample content. Open them in the browser with us and iterate until we say they look right.
   * **docs/FLOWS.md**: each user flow as numbered steps naming the screen and the data at every step, including the demo flow.
   * **docs/ARCHITECTURE.md**: stack and why, components, data flow, and lanes that split the work so lanes rarely touch the same files.
4. Propose hw/lanes.json (folders per lane) and hw/config.json (setup, check, quickCheck, format, dev, builder settings, and `rules.bans`) for the stack. Bans are patterns this stack should not use, each with the fix in its message, for example `{"pattern": "\\buseEffect\\(", "files": ["apps/web/**"], "message": "derive the value during render or use a query hook"}`. Ban what needs judgment to use well, so agents never have to judge it. Show both files and wait for approval before writing.
5. Fill the project name, event and one line pitch at the top of CLAUDE.md.
6. Summarize the plan in ten lines and list anything still uncertain. When we approve, commit, ship it with /ship, and run `node hw phase plan`. The next step is /plan.
