#!/usr/bin/env node
// hw: the team's hackathon workflow CLI (kuberagents).
// Windows: .\hw <command>   Git Bash: ./hw.sh <command>   Anywhere: node hw/hw.mjs <command>
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  IS_WIN,
  currentBranch,
  defaultBranch,
  formatHwBlock,
  gh,
  ghJSON,
  git,
  globToRegExp,
  issueFromBranch,
  laneDecision,
  laneFromBranch,
  loadConfig,
  loadLanes,
  mainCheckout,
  repoRoot,
  run,
  runShell,
} from './lib.mjs';
import * as G from './github.mjs';
import { issueMeta, startable, takeovers } from './plan.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KIT_ROOT = path.resolve(HERE, '..');
const [, , cmd, ...argv] = process.argv;

const VALUE_FLAGS = new Set(['--lane', '--template', '--hours', '--issue', '--reason']);
function flag(name) {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return undefined;
  if (!VALUE_FLAGS.has(`--${name}`)) return true;
  return argv[i + 1];
}
function positional(n) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (VALUE_FLAGS.has(argv[i])) {
      i++;
      continue;
    }
    if (!argv[i].startsWith('--')) out.push(argv[i]);
  }
  return out[n];
}
function die(msg) {
  console.error(`hw: ${msg}`);
  process.exit(1);
}
function ok(msg) {
  console.log(`  ok    ${msg}`);
}
function bad(msg) {
  console.log(`  FAIL  ${msg}`);
}
function here() {
  const root = repoRoot(process.cwd());
  if (!root) die('run this inside the repo');
  return root;
}
function slugify(s) {
  const slug = String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24)
    .replace(/_+$/g, '');
  return slug || 'task';
}
function quoteWin(a) {
  return /[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a;
}

function configureRepo(repo) {
  const patch = gh(['api', '-X', 'PATCH', `repos/${repo}`, '-F', 'allow_squash_merge=true', '-F', 'allow_merge_commit=false', '-F', 'allow_rebase_merge=false', '-F', 'allow_auto_merge=true', '-F', 'delete_branch_on_merge=true', '-f', 'squash_merge_commit_title=PR_TITLE', '-f', 'squash_merge_commit_message=PR_BODY']);
  patch.ok ? ok('merge settings: squash only, auto merge on, delete merged branches') : bad(`merge settings: ${patch.err}`);
  commands.labels(repo);
  const existing = gh(['api', `repos/${repo}/rulesets`, '--jq', '[.[] | select(.name == "main")] | length']);
  if (existing.ok && existing.out !== '0') ok('main ruleset already there');
  else {
    const rulesFile = path.join(KIT_ROOT, 'hw', 'ruleset.json');
    let rs = gh(['api', '-X', 'POST', `repos/${repo}/rulesets`, '--input', rulesFile]);
    if (rs.ok) ok('main ruleset with merge queue');
    else {
      const rules = JSON.parse(readFileSync(rulesFile, 'utf8'));
      rules.rules = rules.rules.filter((r) => r.type !== 'merge_queue');
      rules.rules = rules.rules.map((r) => (r.type === 'required_status_checks' ? { ...r, parameters: { ...r.parameters, strict_required_status_checks_policy: true } } : r));
      const fallback = path.join(os.tmpdir(), 'hw-ruleset-fallback.json');
      writeFileSync(fallback, JSON.stringify(rules));
      rs = gh(['api', '-X', 'POST', `repos/${repo}/rulesets`, '--input', fallback]);
      if (rs.ok) bad('no merge queue here (it needs a public repo owned by an organization). Applied a ruleset that requires up to date branches; the builder keeps waiting PRs up to date in its place');
      else if (/upgrade|public/i.test(rs.err)) bad('GitHub will not enforce branch rules on this repo (a private repo on a free plan). Make it public or upgrade, then run hw adopt again. Until then nothing stops a push to main');
      else bad(`ruleset: ${rs.err}`);
    }
  }
  const ctl = gh(['issue', 'list', '--repo', repo, '--label', 'hw:control', '--json', 'number', '--jq', 'length'], undefined);
  if (ctl.out === '0') {
    const created = gh(['issue', 'create', '--repo', repo, '--title', 'hw control', '--label', 'hw:control', '--label', 'phase:spec', '--body', 'This issue controls the hw builder. Do not close it. Pause: add builder:paused (or hw pause). Stop now: add builder:stop (or hw pause --now). Resume: remove both (or hw resume).']);
    created.ok ? ok('control issue created') : bad(`control issue: ${created.err}`);
    const n = /\/issues\/(\d+)/.exec(created.out);
    if (n) gh(['issue', 'pin', n[1], '--repo', repo]);
  } else if (ctl.ok) ok('control issue already there');
}

const LABELS = [
  ['status:todo', 'ededed', 'Not started'],
  ['status:doing', 'fbca04', 'Claimed, in a worktree'],
  ['status:review', '0e8a16', 'PR open or in the merge queue'],
  ['status:blocked', 'b60205', 'Needs a human'],
  ['demo', '5319e7', 'On the 3 minute demo path'],
  ['contract', '1d76db', 'Changes contracts/'],
  ['ultra', '0052cc', 'Heavy job for the Ultra machine'],
  ['night', '000000', 'Night shift, review before merge'],
  ['status:stalled', 'd93f0b', 'Its session stopped; the builder takes it over soon'],
  ['builder', '5319e7', 'Owned by the autonomous builder'],
  ['gap', 'c2e0c6', 'Filed by an audit: missing or unpolished work'],
  ['human', 'd4c5f9', 'Needs hands, hardware or a login: the builder never takes it'],
  ['hw:control', '000000', 'The builder control issue'],
  ['builder:paused', 'fbca04', 'Builder finishes current tasks, starts nothing new'],
  ['builder:stop', 'b60205', 'Builder saves work and stops now'],
  ['phase:spec', 'bfdadc', 'Brainstorming the whole app'],
  ['phase:plan', 'bfdadc', 'Turning the spec into contracts and tasks'],
  ['phase:build', 'bfdadc', 'The builder is building'],
  ['phase:done', 'bfdadc', 'Everything is built and polished'],
];

const commands = {
  help() {
    console.log(`hw commands
  setup                 check tools, logins and git settings on this machine (and set the git settings)
  selftest              run the hooks and lane rules against sample inputs
  init <org/repo>       create the hack repo from this template and configure merges, labels and the main ruleset
  adopt                 set up the repo you are in (it already exists and holds the kit): merges, labels, ruleset, control issue
  labels                create or update the team labels in the current repo
  new <issue> [--lane x] [--no-claude] [--force]
                        claim an issue, make a fresh worktree off main, run setup, open Claude in plan mode
  sync                  fetch and rebase the current worktree on main
  status                worktrees, your issues and PRs, and main's CI
  done <name|issue> [--force]
                        remove a merged task worktree and its local branch
  standup [--hours 3]   print what merged, what is open and what is blocked (used by /standup)
  lanes                 print lanes and owned paths
  lanecheck <base> <branch>
                        CI: fail if the branch changed files outside its lane
  run <setup|check|quickCheck|dev>
                        run a command from hw/config.json in the current checkout
  brief                 print the session brief for the current checkout

autopilot
  phase [spec|plan|build|done]
                        show or set the project phase on the control issue
  plan apply <file>     create the planned tasks as GitHub issues (used by /plan)
  build [--once] [--force]
                        run the autonomous builder until the project is complete
  build status          what the builder on this machine is doing
  pause [--now]         pause the builder (finish current tasks), or stop it now; works from any laptop
  resume                resume the builder
  next [--lane x] [--code]
                        claim the best ready issue and open it (like hw new); tasks that need a person come first
  release <issue>       hand your issue to the builder (use when you stop or run out of usage)
  keep <issue>          you are back: cancel a pending takeover
  ship [--hold]         check, rebase, push, open the PR and queue it (used by /ship and the builder)
  simulate              run the whole autopilot loop against a fake GitHub and a fake Claude`);
  },

  setup() {
    let failures = 0;
    const need = (label, cond, hint) => {
      if (cond) ok(label);
      else {
        bad(`${label}${hint ? `  ->  ${hint}` : ''}`);
        failures++;
      }
    };
    const nodeMajor = Number(process.versions.node.split('.')[0]);
    need(`node ${process.versions.node}`, nodeMajor >= 20, 'install Node 22 LTS');
    const g = run('git', ['--version']);
    need(g.out || 'git', g.ok, 'install Git for Windows');
    const ghv = run('gh', ['--version']);
    need((ghv.out || 'gh').split('\n')[0], ghv.ok, 'install the GitHub CLI');
    const auth = run('gh', ['auth', 'status']);
    need('gh logged in', auth.ok, 'run: gh auth login');
    const cl = run(IS_WIN ? 'where' : 'which', ['claude']);
    const clv = cl.ok ? runShell('claude --version', { timeout: 20000 }) : { ok: false, out: '' };
    need(`claude ${clv.out.split('\n')[0] || ''}`.trim(), clv.ok, 'install: irm https://claude.ai/install.ps1 | iex');
    if (IS_WIN) {
      const bashPaths = ['C:\\Program Files\\Git\\bin\\bash.exe', process.env.CLAUDE_CODE_GIT_BASH_PATH].filter(Boolean);
      need('Git Bash found (hooks and the Bash tool use it)', bashPaths.some((p) => existsSync(p)) || run('where', ['bash']).ok, 'install Git for Windows or set CLAUDE_CODE_GIT_BASH_PATH');
    }
    need('ANTHROPIC_API_KEY is not set (usage comes from your plan)', !process.env.ANTHROPIC_API_KEY, 'remove the ANTHROPIC_API_KEY environment variable');
    for (const [k, v] of [['rerere.enabled', 'true'], ['pull.rebase', 'true'], ['fetch.prune', 'true']]) {
      const cur = git(['config', '--global', '--get', k]);
      if (cur.out !== v) git(['config', '--global', k, v]);
      ok(`git config --global ${k} ${v}`);
    }
    const name = git(['config', '--global', '--get', 'user.name']);
    need('git user.name set', name.ok && name.out, 'git config --global user.name "Your Name"');
    console.log(failures ? `\n${failures} problem(s) to fix.` : '\nThis machine is ready.');
    process.exit(failures ? 1 : 0);
  },

  selftest() {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'hw-selftest-'));
    let failures = 0;
    const expect = (label, cond) => {
      if (cond) ok(label);
      else {
        bad(label);
        failures++;
      }
    };
    try {
      // globs
      expect('glob ** matches nested', globToRegExp('apps/web/**').test('apps/web/src/a.tsx'));
      expect('glob **/ matches root file', globToRegExp('**/package.json').test('package.json'));
      expect('glob * stays in one folder', !globToRegExp('docs/*').test('docs/a/b.md'));

      // scheduling rules
      const mk = (number, lane, extra = {}) => ({ number, title: `t${number}`, lane, priority: 2, depends: [], paths: [], kind: 'build', demo: false, status: 'status:todo', builder: false, control: false, assignees: [], updatedAt: 0, ...extra });
      const ready = startable([mk(2, 'web', { depends: [9] }), mk(3, 'web', { demo: true }), mk(4, 'api'), mk(5, 'web')], new Set(), [], ['web', 'api'], { slots: 5, perLane: 1 });
      expect('scheduler puts demo work first and keeps one task per lane', ready[0].number === 3 && ready.filter((m) => m.lane === 'web').length === 1);
      const blockedByDep = startable([mk(2, 'web', { depends: [3] }), mk(3, 'api', { status: 'status:doing', assignees: ['x'] })], new Set(), [], ['web', 'api'], { slots: 5, perLane: 1 });
      expect('scheduler does not start a task whose dependency is still open', blockedByDep.length === 0);
      const nowMs = Date.now();
      const tk = takeovers(
        [mk(6, 'web', { status: 'status:stalled', assignees: [] }), mk(7, 'api', { status: 'status:stalled', assignees: ['x'] }), mk(8, 'ai', { status: 'status:doing', assignees: ['y'] }), mk(9, 'web', { status: 'status:doing', assignees: ['z'] })],
        new Map([[7, nowMs - 10 * 60e3], [8, nowMs - 30 * 60e3], [9, nowMs - 60e3]]),
        new Map([[7, nowMs - 9 * 60e3]]),
        nowMs,
        { leaseMinutes: 20, stallGraceMinutes: 5 },
      ).map((t) => t.meta.number);
      expect('takeover: released now, stalled after grace, silent after lease, active never', tk.includes(6) && tk.includes(7) && tk.includes(8) && !tk.includes(9));
      const hands = [mk(20, 'web', { human: true }), mk(21, 'api')];
      expect('scheduler: the builder never starts a task that needs a person', startable(hands, new Set(), [], ['web', 'api'], { slots: 5, perLane: 1 }).every((m) => m.number !== 20));
      expect('scheduler: a person is offered the task that needs a person', startable(hands, new Set(), [], ['web', 'api'], { slots: 1, perLane: 2, human: 'only' })[0]?.number === 20);
      expect('takeover: the builder never takes over a task that needs a person', takeovers([mk(22, 'web', { human: true, status: 'status:doing', assignees: ['y'] })], new Map([[22, nowMs - 60 * 60e3]]), new Map(), nowMs, { leaseMinutes: 20, stallGraceMinutes: 5 }).length === 0);

      // a throwaway repo with the kit's lanes and hooks
      git(['init', '-q', '-b', 'main'], tmp);
      git(['config', 'user.email', 'selftest@example.com'], tmp);
      git(['config', 'user.name', 'selftest'], tmp);
      mkdirSync(path.join(tmp, 'hw'), { recursive: true });
      for (const f of ['hw.mjs', 'lib.mjs', 'github.mjs', 'plan.mjs']) copyFileSync(path.join(KIT_ROOT, 'hw', f), path.join(tmp, 'hw', f));
      // The self test runs on fixed sample lanes and an empty config, so it passes whatever this project's lanes and commands are.
      copyFileSync(path.join(KIT_ROOT, 'hw', 'test', 'fixture-lanes.json'), path.join(tmp, 'hw', 'lanes.json'));
      writeFileSync(path.join(tmp, 'hw', 'config.json'), JSON.stringify({ setup: '', check: '', quickCheck: '', format: '', dev: '', devPortBase: 3000, builder: {} }));
      writeFileSync(path.join(tmp, 'README.md'), 'x\n');
      git(['add', '.'], tmp);
      git(['commit', '-q', '-m', 'init'], tmp);

      const hook = (name, payload, env = {}) => {
        const r = spawnSync(process.execPath, [path.join(KIT_ROOT, '.claude', 'hooks', name)], {
          input: JSON.stringify(payload),
          encoding: 'utf8',
          env: { ...process.env, HW_LANE: '', HW_ISSUE: '', ...env },
          cwd: tmp,
        });
        const out = (r.stdout || '').trim();
        return { code: r.status, denied: out.includes('"deny"'), out, err: r.stderr };
      };
      const edit = (file) => ({ tool_name: 'Edit', cwd: tmp, tool_input: { file_path: path.join(tmp, file) } });
      const bash = (command) => ({ tool_name: 'Bash', cwd: tmp, tool_input: { command } });

      expect('lane guard: edits on main are blocked', hook('lane_guard.mjs', edit('apps/web/page.tsx')).denied);
      expect('lane guard: integrator may edit on main', !hook('lane_guard.mjs', edit('contracts/api.ts'), { HW_LANE: 'integrator' }).denied);
      expect('git guard: commit on main is blocked', hook('git_guard.mjs', bash('git add . && git commit -m x')).denied);

      git(['checkout', '-q', '-b', 'web/12_login_form'], tmp);
      expect('lane guard: web may edit apps/web', !hook('lane_guard.mjs', edit('apps/web/page.tsx')).denied);
      expect('lane guard: web may edit shared DECISIONS.md', !hook('lane_guard.mjs', edit('docs/DECISIONS.md')).denied);
      expect('lane guard: web may not edit apps/api', hook('lane_guard.mjs', edit('apps/api/route.ts')).denied);
      expect('lane guard: web may not edit contracts', hook('lane_guard.mjs', edit('contracts/api.ts')).denied);
      expect('lane guard: files outside the repo are ignored', !hook('lane_guard.mjs', { tool_name: 'Write', cwd: tmp, tool_input: { file_path: path.join(os.tmpdir(), 'scratch.txt') } }).denied);
      expect('git guard: commit on a lane branch is fine', !hook('git_guard.mjs', bash('git commit -m "feat(web): login (#12)"')).denied);
      expect('git guard: push of own branch is fine', !hook('git_guard.mjs', bash('git push -u origin HEAD')).denied);
      expect('git guard: force with lease is fine', !hook('git_guard.mjs', bash('git push --force-with-lease')).denied);
      expect('git guard: force push is blocked', hook('git_guard.mjs', bash('git push --force origin web/12_login_form')).denied);
      expect('git guard: push to main is blocked', hook('git_guard.mjs', bash('git push origin HEAD:main')).denied);
      expect('git guard: reset --hard is blocked', hook('git_guard.mjs', bash('git fetch && git reset --hard origin/main')).denied);
      expect('git guard: interactive rebase is blocked', hook('git_guard.mjs', bash('git rebase -i origin/main')).denied);
      expect('git guard: --no-verify is blocked', hook('git_guard.mjs', bash('git commit --no-verify -m x')).denied);
      expect('git guard: admin merge is blocked', hook('git_guard.mjs', bash('gh pr merge 12 --admin --squash')).denied);
      expect('git guard: auto merge is fine', !hook('git_guard.mjs', bash('gh pr merge --auto --squash')).denied);
      expect('git guard: taking main during a rebase is fine', !hook('git_guard.mjs', bash('git checkout --ours package-lock.json')).denied);
      expect('git guard: non git commands pass', !hook('git_guard.mjs', bash('npm test')).denied);

      const brief = hook('session_brief.mjs', { cwd: tmp, hook_event_name: 'SessionStart' });
      expect('session brief: names the lane', brief.code === 0 && brief.out.includes('Lane: web'));
      const stop = hook('stop_check.mjs', { cwd: tmp, stop_hook_active: false });
      expect('stop check: no quickCheck configured means no block', stop.code === 0);
      const hb = hook('heartbeat.mjs', { cwd: tmp, hook_event_name: 'PostToolUse' }, { HW_GH: path.join(KIT_ROOT, 'hw', 'test', 'noop.mjs') });
      expect('heartbeat hook returns at once and records the beat', hb.code === 0 && existsSync(path.join(tmp, '.hw', 'hb', '12.json')));
      const sf = hook('stop_failure.mjs', { cwd: tmp, hook_event_name: 'StopFailure', error: 'rate_limit', session_id: 's1' }, { HW_WORKER: 'builder' });
      expect('stop failure hook records the limit event', sf.code === 0 && readdirSync(path.join(tmp, '.hw', 'events')).length === 1);
    } finally {
      // On Windows the heartbeat hook's background process can still hold the folder for a moment.
      try { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* the OS clears its temp folder */ }
    }
    console.log(failures ? `\n${failures} check(s) failed.` : '\nAll hook checks passed.');
    process.exit(failures ? 1 : 0);
  },

  init() {
    const repo = positional(0);
    if (!repo || !repo.includes('/')) die('usage: hw init <org>/<repo> [--template <org>/<kit>]');
    let template = flag('template');
    if (!template || template === true) {
      const v = gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], KIT_ROOT);
      if (!v.ok) die('could not tell which repo is the template; pass --template <org>/<kit>');
      template = v.out;
    }
    console.log(`Creating ${repo} from template ${template} ...`);
    const c = gh(['repo', 'create', repo, '--public', '--template', template], undefined, 60000);
    if (!c.ok && !/already exists/i.test(c.err)) die(c.err);
    configureRepo(repo);
    console.log(`\nNext: gh repo clone ${repo}, then everyone runs .\\hw setup inside it.`);
  },

  // Set up a repo that already exists and already holds the kit: merge settings, labels, the main ruleset and the control issue.
  adopt() {
    const v = gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], here());
    if (!v.ok) die(`could not tell which repo this is: ${v.err}`);
    console.log(`Setting up ${v.out} ...`);
    configureRepo(v.out);
    console.log('\nNext: everyone runs .\\hw setup inside their clone.');
  },

  labels(repoArg) {
    const repo = typeof repoArg === 'string' ? repoArg : positional(0);
    const lanes = loadLanes(repo ? KIT_ROOT : here());
    const all = [...Object.keys(lanes.lanes).map((l) => [`lane:${l}`, 'c5def5', `Lane ${l}`]), ...LABELS];
    for (const [name, color, desc] of all) {
      const args = ['label', 'create', name, '--color', color, '--description', desc, '--force'];
      if (repo) args.push('--repo', repo);
      const r = gh(args, repo ? undefined : here());
      r.ok ? ok(`label ${name}`) : bad(`label ${name}: ${r.err}`);
    }
  },

  new() {
    const issue = positional(0);
    if (!issue || !/^\d+$/.test(issue)) die('usage: hw new <issue number> [--lane <lane>] [--no-claude] [--force]');
    const root = mainCheckout(process.cwd());
    if (!root) die('run this inside the repo');
    const lanes = loadLanes(root);
    const cfg = loadConfig(root);

    console.log('Fetching origin ...');
    const f = git(['fetch', 'origin', '--prune'], root, 60000);
    if (!f.ok) die(`git fetch failed: ${f.err}`);
    const base = `origin/${defaultBranch(root)}`;

    const v = gh(['issue', 'view', issue, '--json', 'number,title,labels,assignees,state'], root, 20000);
    if (!v.ok) die(`could not read issue #${issue}: ${v.err}`);
    const info = JSON.parse(v.out);
    if (info.state !== 'OPEN') die(`issue #${issue} is ${info.state}`);
    const me = gh(['api', 'user', '--jq', '.login'], root).out;
    const others = (info.assignees || []).map((a) => a.login).filter((l) => l !== me);
    if (others.length && !flag('force')) die(`issue #${issue} is already claimed by ${others.join(', ')}. Pick another, or pass --force after you agree.`);
    const isBuilder = (info.labels || []).some((x) => x.name === 'builder');
    if (isBuilder && !flag('force')) die(`the builder is working on #${issue}. Pick another with hw next, or pass --force to take it back (the builder stops its worker).`);
    if (isBuilder) gh(['issue', 'edit', issue, '--remove-label', 'builder'], root);

    let lane = flag('lane');
    if (!lane || lane === true) {
      const l = (info.labels || []).map((x) => x.name).find((n) => n.startsWith('lane:'));
      lane = l ? l.slice(5) : undefined;
    }
    if (!lane) die(`issue #${issue} has no lane:<name> label; add one or pass --lane`);
    if (!lanes.lanes[lane]) die(`unknown lane "${lane}". Lanes: ${Object.keys(lanes.lanes).join(', ')}`);

    const name = `${lane}_${issue}`;
    const branch = `${lane}/${issue}_${slugify(info.title)}`;
    const wtRoot = path.join(root, '.claude', 'worktrees');
    const wt = path.join(wtRoot, name);

    if (existsSync(wt)) {
      console.log(`Worktree ${name} already exists; resuming it.`);
    } else {
      mkdirSync(wtRoot, { recursive: true });
      const add = git(['worktree', 'add', '-b', branch, wt, base], root, 60000);
      if (!add.ok) die(`git worktree add failed: ${add.err}`);
      ok(`worktree .claude/worktrees/${name} on ${branch} from ${base}`);

      // copy gitignored local files listed in .worktreeinclude (literal paths)
      try {
        const inc = readFileSync(path.join(root, '.worktreeinclude'), 'utf8')
          .split('\n')
          .map((s) => s.trim())
          .filter((s) => s && !s.startsWith('#') && !s.includes('*'));
        for (const rel of inc) {
          const src = path.join(root, rel);
          if (existsSync(src)) {
            mkdirSync(path.dirname(path.join(wt, rel)), { recursive: true });
            copyFileSync(src, path.join(wt, rel));
            ok(`copied ${rel}`);
          }
        }
      } catch {
        // no .worktreeinclude
      }

      // give every worktree its own dev port, stable per issue
      const port = Number(cfg.devPortBase || 3000) + (Number(issue) % 1000);
      const envLocal = path.join(wt, '.env.local');
      const prev = existsSync(envLocal) ? readFileSync(envLocal, 'utf8').split('\n').filter((l) => !l.startsWith('PORT=')) : [];
      writeFileSync(envLocal, [...prev.filter(Boolean), `PORT=${port}`, ''].join('\n'));
      ok(`dev port ${port} written to .env.local`);

      if (cfg.setup) {
        console.log(`Running setup: ${cfg.setup}`);
        const s = runShell(cfg.setup, { cwd: wt, inherit: true });
        s.ok ? ok('setup') : bad('setup failed; the agent can retry it');
      }
    }

    gh(['issue', 'edit', issue, '--add-assignee', '@me', '--add-label', 'status:doing'], root);
    for (const l of ['status:todo', 'status:stalled', 'status:blocked']) gh(['issue', 'edit', issue, '--remove-label', l], root);
    ok(`issue #${issue} claimed`);

    if (flag('no-claude')) {
      console.log(`\nWorktree ready: ${wt}\nStart Claude with: claude --worktree ${name}`);
      return;
    }
    const prompt = `You are on issue ${issue} in lane ${lane}. Read the issue and its comments with gh issue view ${issue} --comments, then read the contracts and files it touches. Present a short plan: the files you will change, the contract shapes you will use, and how you will verify each acceptance step. After I approve, first post the plan to the issue with gh issue comment ${issue}, then build in small commits.`;
    const args = ['--worktree', name, '--permission-mode', 'plan', prompt];
    const env = { ...process.env, HW_LANE: lane, HW_ISSUE: issue };
    console.log(`\nOpening Claude in ${name} (plan mode) ...\n`);
    const r = IS_WIN
      ? spawnSync(['claude', ...args.map(quoteWin)].join(' '), { cwd: root, stdio: 'inherit', env, shell: true })
      : spawnSync('claude', args, { cwd: root, stdio: 'inherit', env });
    process.exit(r.status ?? 0);
  },

  sync() {
    const root = here();
    const branch = currentBranch(root);
    if (['main', 'master'].includes(branch)) die('sync runs inside a task worktree, not on main');
    const f = git(['fetch', 'origin', '--prune'], root, 60000);
    if (!f.ok) die(f.err);
    const base = `origin/${defaultBranch(root)}`;
    const r = git(['rebase', '--autostash', base], root, 120000);
    if (r.ok) {
      ok(`rebased ${branch} on ${base}`);
      return;
    }
    const conflicts = git(['diff', '--name-only', '--diff-filter=U'], root).out;
    console.log(`Rebase stopped on conflicts:\n${conflicts}\nAsk Claude to run /sync to resolve them, or run git rebase --abort.`);
    process.exit(1);
  },

  status() {
    const root = mainCheckout(process.cwd()) || here();
    console.log(git(['worktree', 'list'], root).out);
    console.log('\nMy open issues:');
    console.log(gh(['issue', 'list', '--assignee', '@me', '--state', 'open'], root).out || '  none');
    console.log('\nMy open PRs:');
    console.log(gh(['pr', 'list', '--author', '@me'], root).out || '  none');
    console.log('\nLatest CI on main:');
    console.log(gh(['run', 'list', '--branch', defaultBranch(root), '--limit', '1'], root).out || '  no runs yet');
  },

  done() {
    const key = positional(0);
    if (!key) die('usage: hw done <worktree name or issue number> [--force]');
    const root = mainCheckout(process.cwd());
    const wtRoot = path.join(root, '.claude', 'worktrees');
    const name = existsSync(path.join(wtRoot, key)) ? key : (existsSync(wtRoot) ? readdirSync(wtRoot) : []).find((n) => n.endsWith(`_${key}`));
    if (!name) die(`no worktree matches ${key}`);
    const wt = path.join(wtRoot, name);
    const branch = currentBranch(wt);
    if (!flag('force')) {
      const pr = gh(['pr', 'view', branch, '--json', 'state', '--jq', '.state'], root);
      if (pr.out !== 'MERGED') die(`PR for ${branch} is ${pr.out || 'not found'}; pass --force to remove anyway`);
    }
    const rm = git(['worktree', 'remove', ...(flag('force') ? ['--force'] : []), wt], root, 60000);
    if (!rm.ok) die(rm.err);
    git(['branch', '-D', branch], root);
    ok(`removed ${name} and ${branch}`);
  },

  standup() {
    const root = mainCheckout(process.cwd()) || here();
    const hours = Number(flag('hours')) || 3;
    const since = new Date(Date.now() - hours * 3600e3).toISOString().slice(0, 16);
    const show = (title, args) => {
      const r = gh(args, root, 20000);
      console.log(`\n## ${title}\n${r.ok ? r.out || 'none' : r.err}`);
    };
    show(`Merged in the last ${hours}h`, ['pr', 'list', '--state', 'merged', '--search', `merged:>=${since}`, '--limit', '50']);
    show('Open PRs', ['pr', 'list', '--state', 'open', '--json', 'number,title,author,headRefName,statusCheckRollup', '--jq', '.[] | "#\\(.number) \\(.title) [\\(.author.login)] checks: \\([.statusCheckRollup[]?.conclusion] | join(","))"']);
    show('In progress', ['issue', 'list', '--label', 'status:doing', '--json', 'number,title,assignees', '--jq', '.[] | "#\\(.number) \\(.title) [\\([.assignees[].login] | join(","))]"']);
    show('Blocked', ['issue', 'list', '--label', 'status:blocked']);
    show('Demo path still open', ['issue', 'list', '--label', 'demo', '--state', 'open']);
    show('Main CI', ['run', 'list', '--branch', defaultBranch(root), '--limit', '3']);
  },

  lanes() {
    const lanes = loadLanes(here());
    for (const [k, v] of Object.entries(lanes.lanes)) console.log(`${k.padEnd(12)} ${String(v.owner || '').padEnd(10)} ${v.paths.join(', ')}`);
    console.log(`${'shared'.padEnd(12)} ${''.padEnd(10)} ${(lanes.shared || []).join(', ')}`);
    console.log(`${'integrator'.padEnd(12)} ${'only'.padEnd(10)} ${(lanes.integratorOnly || []).join(', ')}`);
  },

  lanecheck() {
    const base = positional(0);
    const branch = positional(1);
    if (!base || !branch) die('usage: hw lanecheck <base ref> <branch>');
    const root = here();
    const lanes = loadLanes(root);
    const lane = laneFromBranch(branch, lanes);
    if (!lane) {
      console.log(`Branch ${branch} has no lane prefix; lane check skipped. Team branches look like web/12_login.`);
      return;
    }
    const diff = git(['diff', '--name-only', `${base}...HEAD`], root, 60000);
    if (!diff.ok) die(diff.err);
    const files = diff.out.split('\n').filter(Boolean);
    const offenders = files.filter((f) => !laneDecision(lanes, lane, f, branch).allow);
    if (offenders.length) {
      console.log(`Lane ${lane} changed files it does not own:\n${offenders.map((f) => `  ${f}`).join('\n')}\nMove those changes to the owning lane, or rename the branch to integrator/... with the integrator's agreement.`);
      process.exit(1);
    }
    ok(`${files.length} changed file(s), all inside lane ${lane}`);
  },

  run() {
    const which = positional(0);
    const root = here();
    const cfg = loadConfig(root);
    if (!['setup', 'check', 'quickCheck', 'dev'].includes(which)) die('usage: hw run <setup|check|quickCheck|dev>');
    if (!cfg[which]) {
      console.log(`hw/config.json has no "${which}" command yet; skipping. Fill it in once the stack is picked.`);
      return;
    }
    console.log(`> ${cfg[which]}`);
    const r = runShell(cfg[which], { cwd: root, inherit: true, timeout: 1800000 });
    process.exit(r.code ?? 1);
  },

  check() {
    argv.unshift('check');
    commands.run();
  },

  phase() {
    const root = mainCheckout(process.cwd()) || here();
    const ctl = G.ensureControlIssue(root);
    if (!ctl) die('could not find or create the control issue');
    const want = positional(0);
    const current = ctl.labels.filter((l) => l.startsWith('phase:'));
    if (!want) {
      console.log(current.join(', ') || 'no phase label');
      return;
    }
    if (!['spec', 'plan', 'build', 'done'].includes(want)) die('phase must be spec, plan, build or done');
    G.edit(root, ctl.number, { add: [`phase:${want}`], remove: current.filter((l) => l !== `phase:${want}`) });
    G.comment(root, ctl.number, `Phase is now ${want}.`);
    ok(`phase:${want}`);
  },

  plan() {
    if (positional(0) !== 'apply' || !positional(1)) die('usage: hw plan apply <plan.json>');
    const root = mainCheckout(process.cwd()) || here();
    const file = path.resolve(process.cwd(), positional(1));
    const planned = JSON.parse(readFileSync(file, 'utf8'));
    const tasks = planned.tasks || planned;
    const mapFile = path.join(root, '.hw', 'plan-map.json');
    mkdirSync(path.dirname(mapFile), { recursive: true });
    const map = existsSync(mapFile) ? JSON.parse(readFileSync(mapFile, 'utf8')) : {};
    const lanes = Object.keys(loadLanes(root).lanes || {});
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const done = new Set(Object.keys(map));
    const order = [];
    const visit = (t, stack = new Set()) => {
      if (done.has(t.id) || order.includes(t)) return;
      if (stack.has(t.id)) die(`dependency cycle at ${t.id}`);
      stack.add(t.id);
      for (const d of t.depends || []) if (byId.has(d)) visit(byId.get(d), stack);
      stack.delete(t.id);
      order.push(t);
    };
    for (const t of tasks) visit(t);
    for (const t of order) {
      if (!lanes.includes(t.lane)) die(`task ${t.id} has unknown lane ${t.lane}`);
      const deps = (t.depends || []).map((d) => map[d] || (/^\d+$/.test(String(d)) ? Number(d) : null)).filter(Boolean);
      const list = (xs) => (xs && xs.length ? xs : null);
      const body = [
        formatHwBlock({ feature: t.feature, lane: t.lane, priority: t.priority ?? 2, depends: deps, paths: t.paths || [], kind: t.kind || 'build' }),
        '',
        '## Objective',
        '',
        t.objective || t.title,
        '',
        `## Feature`,
        '',
        t.feature ? `${t.feature} in docs/features.json` : 'none',
        '',
        '## Acceptance steps',
        '',
        ...(list(t.acceptance) || ['(see the feature)']).map((a, i) => `${i + 1}. ${a}`),
        '',
        '## Unit tests to write',
        '',
        ...(list(t.tests) || ['one per acceptance step']).map((a) => `* ${a}`),
        '',
        '## Screens and flows',
        '',
        ...(list(t.screens) || ['none']).map((a) => `* ${a}`),
        '',
        '## Depends on',
        '',
        deps.length ? deps.map((d) => `#${d}`).join(', ') : 'nothing',
        '',
        '## Out of scope',
        '',
        t.outOfScope || 'anything not listed above',
        ...(t.notes ? ['', '## Notes', '', t.notes] : []),
      ].join('\n');
      const labels = [`lane:${t.lane}`, 'status:todo', ...(t.demo ? ['demo'] : []), ...(t.heavy ? ['ultra'] : []), ...(t.kind === 'human' ? ['human'] : [])];
      const n = G.createIssue(root, { title: t.title, body, labels });
      if (!n) die(`could not create ${t.id} (${t.title})`);
      map[t.id] = n;
      writeFileSync(mapFile, JSON.stringify(map, null, 2));
      ok(`#${n} ${t.title} [${t.lane}]`);
    }
    console.log(`\n${order.length} issue(s) created; ${Object.keys(map).length} planned in total.`);
  },

  async build() {
    const { Builder } = await import('./builder.mjs');
    if (positional(0) === 'status') {
      const b = new Builder(process.cwd(), {});
      const tasks = Object.values(b.state.tasks);
      console.log(tasks.length ? tasks.map((t) => `#${t.issue} ${t.lane} ${t.stage} ${b.running(t) ? 'working' : t.retryAt ? 'waiting to retry' : 'idle'}`).join('\n') : 'no tasks in flight');
      console.log(`audit: ${b.state.audit ? 'running' : 'none'}; merged since last audit: ${b.state.mergedSinceAudit}; clean audits in a row: ${b.state.cleanAudits}`);
      return;
    }
    await new Builder(process.cwd(), { once: Boolean(flag('once')), force: Boolean(flag('force')) }).run();
  },

  pause() {
    const root = mainCheckout(process.cwd()) || here();
    const ctl = G.ensureControlIssue(root);
    G.edit(root, ctl.number, { add: [flag('now') ? 'builder:stop' : 'builder:paused'] });
    ok(flag('now') ? 'builder told to save work and stop now' : 'builder paused: it finishes current tasks and starts nothing new');
  },

  resume() {
    const root = mainCheckout(process.cwd()) || here();
    const ctl = G.ensureControlIssue(root);
    G.edit(root, ctl.number, { remove: ['builder:paused', 'builder:stop'] });
    ok('builder resumed (it picks up within a minute; on its own laptop, run hw build if it is not running)');
  },

  next() {
    const root = mainCheckout(process.cwd()) || here();
    const cfg = { perLane: 1, ...(loadConfig(root).builder || {}) };
    const open = G.openIssues(root).map(issueMeta);
    const closed = G.closedIssueNumbers(root);
    const lanes = Object.keys(loadLanes(root).lanes || {}).filter((l) => !flag('lane') || l === flag('lane'));
    const active = open.filter((m) => ['status:doing', 'status:review', 'status:stalled'].includes(m.status));
    // A person gets the work only a person can do first (hardware, cameras, logins); --code skips those.
    const ask = (human) => startable(open, closed, active, lanes, { slots: 1, perLane: cfg.perLane + 1, human })[0];
    const pick = (flag('code') ? null : ask('only')) || ask(flag('code') ? 'exclude' : 'include');
    if (!pick) {
      console.log('Nothing is ready right now (everything open is claimed or waiting on dependencies).');
      return;
    }
    console.log(`Next up: #${pick.number} ${pick.title} [${pick.lane}]`);
    argv.length = 0;
    argv.push(String(pick.number));
    return commands.new();
  },

  release() {
    const issue = positional(0) || (flag('issue') !== true && flag('issue'));
    if (!issue) die('usage: hw release <issue>');
    const root = mainCheckout(process.cwd()) || here();
    const wt = path.join(root, '.claude', 'worktrees');
    const name = existsSync(wt) ? readdirSync(wt).find((n) => n.endsWith(`_${issue}`)) : null;
    if (name) {
      const dir = path.join(wt, name);
      if (git(['status', '--porcelain'], dir).out) {
        git(['add', '-A'], dir);
        git(['commit', '-q', '-m', `wip: handing off (#${issue})`], dir);
      }
      const p = git(['push', '-u', 'origin', 'HEAD'], dir, 60000);
      if (!p.ok) git(['push', '--force-with-lease', '-u', 'origin', 'HEAD'], dir, 60000);
      ok('work pushed');
    }
    G.edit(root, Number(issue), { add: ['status:stalled'], remove: ['status:doing'], unassign: ['@me'] });
    G.comment(root, Number(issue), `<!-- hw:stalled -->\nReleased by ${G.me(root)}${flag('reason') && flag('reason') !== true ? `: ${flag('reason')}` : ''}. The builder continues from the pushed branch and the notes on this issue.`);
    ok(`#${issue} released to the builder`);
  },

  keep() {
    const issue = positional(0);
    if (!issue) die('usage: hw keep <issue>');
    const root = mainCheckout(process.cwd()) || here();
    G.edit(root, Number(issue), { add: ['status:doing'], remove: ['status:stalled'], assign: ['@me'] });
    G.upsertMarkedComment(root, Number(issue), G.HEARTBEAT, `Last heartbeat at ${new Date().toISOString()} from ${G.me(root)} (human)`);
    ok(`#${issue} is yours again`);
  },

  stall() {
    const issue = flag('issue');
    if (!issue || issue === true) return;
    const root = mainCheckout(process.cwd()) || here();
    const info = G.viewIssue(root, issue);
    if (!info || (info.labels || []).some((l) => l.name === 'builder')) return;
    G.edit(root, Number(issue), { add: ['status:stalled'], remove: ['status:doing'] });
    G.comment(root, Number(issue), `<!-- hw:stalled -->\nThe session working on this stopped (${flag('reason') || 'unknown'}). The builder takes it over in a few minutes unless someone runs hw keep ${issue}.`);
  },

  heartbeat() {
    const issue = flag('issue');
    if (!issue || issue === true) return;
    const root = repoRoot(process.cwd());
    if (!root) return;
    const branch = currentBranch(root);
    const who = G.me(root);
    G.upsertMarkedComment(root, Number(issue), G.HEARTBEAT, `Last heartbeat at ${new Date().toISOString()} from ${who} (${process.env.HW_WORKER ? 'builder' : 'human'}) on ${branch}`);
    const info = G.viewIssue(root, issue);
    if (info && (info.labels || []).some((l) => l.name === 'status:stalled') && !process.env.HW_WORKER) {
      G.edit(root, Number(issue), { add: ['status:doing'], remove: ['status:stalled'] });
    }
    if (flag('checkpoint') && !['main', 'master'].includes(branch) && branch.includes('/')) {
      const gp = (p) => path.resolve(root, git(['rev-parse', '--git-path', p], root).out);
      if (existsSync(gp('rebase-merge')) || existsSync(gp('rebase-apply')) || existsSync(gp('MERGE_HEAD')) || existsSync(gp('index.lock'))) return;
      if (git(['status', '--porcelain'], root).out) {
        git(['add', '-A'], root);
        git(['commit', '-q', '-m', `wip: checkpoint (#${issue})`], root);
      }
      const p = git(['push', '-u', 'origin', 'HEAD'], root, 60000);
      if (!p.ok) git(['push', '--force-with-lease', '-u', 'origin', 'HEAD'], root, 60000);
    }
  },

  ship() {
    const root = here();
    const branch = currentBranch(root);
    if (['main', 'master'].includes(branch)) die('ship runs on a task branch, not main');
    const lanes = loadLanes(root);
    const lane = laneFromBranch(branch, lanes) || 'integrator';
    const issue = Number(flag('issue') !== true && flag('issue')) || issueFromBranch(branch);
    const base = `origin/${defaultBranch(root)}`;
    const cfg = loadConfig(root);
    const queue = (n) => {
      const a = gh(['pr', 'merge', String(n), '--auto', '--squash'], root, 60000);
      if (!a.ok) gh(['pr', 'merge', String(n), '--auto'], root, 60000);
    };
    if (flag('requeue')) {
      const pr = ghJSON(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number'], root, [])[0];
      if (pr) queue(pr.number);
      return;
    }
    const check = () => {
      if (!cfg.check || flag('skip-check')) return;
      const r = runShell(cfg.check, { cwd: root, timeout: 1500000 });
      if (!r.ok) {
        console.log(`CHECK FAILED: ${cfg.check}\n${r.out.split('\n').slice(-150).join('\n')}`);
        process.exit(3);
      }
    };
    check();
    if (git(['status', '--porcelain'], root).out) {
      git(['add', '-A'], root);
      git(['commit', '-q', '-m', `chore(${lane}): finish #${issue}`], root);
    }
    git(['fetch', 'origin', '--prune'], root, 120000);
    const baseBefore = git(['merge-base', 'HEAD', base], root).out;
    const rb = git(['rebase', '--autostash', base], root, 300000);
    if (!rb.ok) {
      const files = git(['diff', '--name-only', '--diff-filter=U'], root).out;
      git(['rebase', '--abort'], root);
      console.log(`CONFLICT rebasing on ${base}:\n${files}`);
      process.exit(4);
    }
    if (git(['merge-base', 'HEAD', base], root).out !== baseBefore) check();
    let push = git(['push', '-u', 'origin', 'HEAD'], root, 120000);
    if (!push.ok) push = git(['push', '--force-with-lease', '-u', 'origin', 'HEAD'], root, 120000);
    if (!push.ok) {
      console.log(`PUSH FAILED: ${push.err}`);
      process.exit(5);
    }
    let pr = ghJSON(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number,url'], root, [])[0];
    if (!pr) {
      const info = issue ? G.viewIssue(root, issue) : null;
      const title = `feat(${lane}): ${info ? info.title : branch}${issue ? ` (#${issue})` : ''}`;
      const bodyFile = path.join(root, '.hw', 'pr-body.md');
      let body = existsSync(bodyFile) ? readFileSync(bodyFile, 'utf8') : '';
      if (issue && !new RegExp(`(close[sd]?|fix(e[sd])?|resolve[sd]?) #${issue}\\b`, 'i').test(body)) body = `Closes #${issue}\n\n${body}`;
      const tmp = path.join(os.tmpdir(), `hw-pr-${process.pid}.md`);
      writeFileSync(tmp, body || `Closes #${issue}`);
      const args = ['pr', 'create', '--head', branch, '--title', title, '--body-file', tmp];
      if (git(['diff', '--name-only', `${base}...HEAD`, '--', 'contracts'], root).out) args.push('--label', 'contract');
      if (flag('hold')) args.push('--label', 'night');
      const c = gh(args, root, 60000);
      if (!c.ok) {
        console.log(`PR FAILED: ${c.err}`);
        process.exit(5);
      }
      pr = ghJSON(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number,url'], root, [])[0] || { url: c.out.trim() };
    }
    if (!flag('hold') && pr.number) queue(pr.number);
    if (issue) G.edit(root, issue, { add: ['status:review'], remove: ['status:doing'] });
    console.log(pr.url || 'PR opened');
  },

  async simulate() {
    const { simulate } = await import('./test/simulate.mjs');
    const okAll = await simulate();
    process.exit(okAll ? 0 : 1);
  },

  brief() {
    const r = spawnSync(process.execPath, [path.join(KIT_ROOT, '.claude', 'hooks', 'session_brief.mjs')], {
      input: JSON.stringify({ cwd: process.cwd() }),
      encoding: 'utf8',
    });
    try {
      console.log(JSON.parse(r.stdout).hookSpecificOutput.additionalContext);
    } catch {
      console.log(r.stdout || r.stderr);
    }
  },
};

(commands[cmd] || commands.help)();
