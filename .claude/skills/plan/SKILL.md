---
name: plan
description: Phase 2. Turn the approved spec into contracts and a complete, dependency ordered task graph on GitHub that the builder and the team work through until the app is finished. Run by the integrator after /spec; rerun to add tasks when the spec changes.
disable-model-invocation: true
---

1. Read docs/SPEC.md, docs/features.json, docs/UI.md, docs/ui/, docs/FLOWS.md, docs/ARCHITECTURE.md, kuba/lanes.json and the open issues (`gh issue list --state open --limit 200`). Whenever the plan raises a question the grill did not settle, stop and grill us on it (.claude/skills/grill-me/SKILL.md) before you write the task. Never fill a gap with a guess.
2. Write the contracts in contracts/: every route with request and response shapes and error cases (contracts/api.md), shared types or models as code (zod in TypeScript, pydantic in Python), the data schema, events if any, and one mock payload per response in contracts/mocks/ that validates against its schema. Update contracts/README.md's file list. Every field a feature needs must exist here.
3. Break every feature into tasks. Each task:
   * fits in about an hour of agent work and sits inside one lane
   * is a thin vertical slice that can be tested on its own
   * names the feature id, the screens and flow steps it implements, the contract shapes it uses, and the paths it touches
   * has numbered acceptance steps and the unit tests that prove them
   Order the graph so that a walking skeleton comes first (project scaffold with kuba/ excluded from its tsconfig, linter and tests, CI check passing, deploy, app shell on mock data, `kind: skeleton`), then the demo path end to end, then the rest, then polish. Put real dependencies in `depends`; do not chain tasks that can run in parallel. Anything that needs hands, hardware or a login gets `kind: human`: the builder never takes those, and `node kuba next` offers them to people first.
4. Write the graph to `.kuba/plan.json` in this shape:
   `{"tasks":[{"id":"T1","title":"...","lane":"web","feature":"F2","priority":0,"demo":true,"kind":"skeleton|build|contract|polish|cleanup|human","depends":["T0"],"paths":["apps/web/src/screens/home/**"],"objective":"...","acceptance":["..."],"tests":["..."],"screens":["docs/ui/home.html","docs/FLOWS.md#onboarding"],"outOfScope":"...","notes":"..."}]}`
   Cover every feature in docs/features.json; nothing in the spec should be left without a task.
5. Show us a summary: tasks per lane, the demo path tasks in order, and the longest dependency chain. Wait for approval, adjust, then run `node kuba plan apply .kuba/plan.json` (it checks the whole plan first, then creates the issues in dependency order, skips ones already created, and records the mapping).
6. Commit the contracts and any plan doc changes and ship them with /ship. Then run `node kuba phase build`. It refuses while a feature in docs/features.json has no task: add the missing tasks, apply the plan again, and rerun it. The builder (`node kuba build` on the integrator's laptop) and anyone with `node kuba next` start working through the board.
