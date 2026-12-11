import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarizeRun } from '../builder/worker.mjs';
import { COMMANDS } from '../cli/commands.mjs';
import { findComments, isDirective, languageOf } from '../core/comments.mjs';
import { RULE_DEFAULTS, configProblems, loadConfig } from '../core/config.mjs';
import { copyTree } from '../core/files.mjs';
import { globToRegExp, laneDecision, loadLanes } from '../core/lanes.mjs';
import { IS_WINDOWS, batchCommandLine, launchSpec, run, versionAtLeast } from '../core/proc.mjs';
import { addedLines, checkSource, lintRepository } from '../core/rules.mjs';
import { loadFeatures, readinessProblems, specProblems, uncoveredFeatures } from '../core/spec.mjs';
import { startable, takeovers } from '../core/schedule.mjs';
import { formatHwBlock, parseHwBlock } from '../core/tasks.mjs';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LANES = JSON.parse(fs.readFileSync(path.join(KIT, 'hw', 'test', 'fixture-lanes.json'), 'utf8'));
const MINUTE = 60e3;

function meta(number, lane, extra = {}) {
  return { number, title: `t${number}`, lane, priority: 2, depends: [], paths: [], kind: 'build', demo: false, human: false, status: 'status:todo', builder: false, control: false, assignees: [], updatedAt: 0, ...extra };
}

function globsAndLanes(expect) {
  expect('glob ** matches nested files', globToRegExp('apps/web/**').test('apps/web/src/a.tsx'));
  expect('glob **/ matches a file at the root', globToRegExp('**/package.json').test('package.json'));
  expect('glob * stays in one folder', !globToRegExp('docs/*').test('docs/a/b.md'));
  const decide = (lane, file, onDefaultBranch = false) => laneDecision(LANES, { lane, file, branch: `${lane}/1_x`, onDefaultBranch }).allow;
  expect('lanes: web may edit its own folder and shared files', decide('web', 'apps/web/a.tsx') && decide('web', 'docs/DECISIONS.md'));
  expect('lanes: web may not edit another lane, contracts or the kit', !decide('web', 'apps/api/a.ts') && !decide('web', 'contracts/api.ts') && !decide('web', 'hw/hw.mjs'));
  expect('lanes: the integrator may edit anything, even on the default branch', decide('integrator', 'contracts/api.ts', true));
}

function scheduling(expect) {
  const lanes = ['web', 'api', 'ai', 'integrator'];
  const ready = startable([meta(2, 'web', { depends: [9] }), meta(3, 'web', { demo: true }), meta(4, 'api'), meta(5, 'web'), meta(9, 'api')], [], lanes, { slots: 5, perLane: 1 });
  expect('scheduler puts demo work first and keeps one task per lane', ready[0].number === 3 && ready.filter((task) => task.lane === 'web').length === 1);
  expect('scheduler waits while a dependency is still open', !ready.some((task) => task.number === 2));
  expect('scheduler treats a dependency that is no longer open as met', startable([meta(2, 'web', { depends: [9] })], [], lanes, { slots: 5, perLane: 1 })[0]?.number === 2);
  const overlapping = startable([meta(6, 'web', { paths: ['apps/web/home/**'] }), meta(7, 'web', { paths: ['apps/web/home/list.tsx'] })], [], lanes, { slots: 5, perLane: 2 });
  expect('scheduler never runs two tasks with overlapping paths in one lane', overlapping.length === 1);
  const hands = [meta(20, 'web', { human: true }), meta(21, 'api')];
  expect('the builder never starts a task that needs a person', startable(hands, [], lanes, { slots: 5, perLane: 1 }).every((task) => task.number !== 20));
  expect('a person is offered the task that needs a person first', startable(hands, [], lanes, { slots: 1, perLane: 2, audience: 'only' })[0]?.number === 20);
  const now = Date.now();
  const options = { now, leaseMinutes: 20, stallGraceMinutes: 5 };
  const taken = takeovers(
    [
      meta(6, 'web', { status: 'status:stalled' }),
      meta(7, 'api', { status: 'status:stalled', assignees: ['x'] }),
      meta(8, 'ai', { status: 'status:doing', assignees: ['y'] }),
      meta(9, 'web', { status: 'status:doing', assignees: ['z'] }),
    ],
    { ...options, heartbeats: new Map([[7, now - 10 * MINUTE], [8, now - 30 * MINUTE], [9, now - MINUTE]]), stalledAt: new Map([[7, now - 9 * MINUTE]]) },
  ).map((entry) => entry.meta.number);
  expect('takeover: released now, stalled after the grace period, silent after the lease, active never', taken.join() === '6,7,8');
  const human = takeovers([meta(22, 'web', { human: true, status: 'status:doing' })], { ...options, heartbeats: new Map([[22, now - 60 * MINUTE]]), stalledAt: new Map() });
  expect('takeover: never a task that needs a person', human.length === 0);
  const builders = takeovers(
    [meta(30, 'web', { builder: true, status: 'status:doing' }), meta(31, 'api', { builder: true, status: 'status:doing' }), meta(32, 'ai', { builder: true, status: 'status:doing' })],
    { ...options, owned: new Set([31]), heartbeats: new Map([[30, now - 60 * MINUTE], [31, now - 60 * MINUTE], [32, now - MINUTE]]), stalledAt: new Map() },
  );
  expect("takeover: a dead builder's task, never this builder's own or a live one", builders.map((entry) => entry.meta.number).join() === '30' && builders[0].reason.includes('builder'));
}

function runSummaries(expect, folder) {
  const write = (name, events) => {
    const file = path.join(folder, `${name}.jsonl`);
    fs.writeFileSync(file, events.map((event) => JSON.stringify(event)).join('\n'));
    return file;
  };
  const init = { type: 'system', subtype: 'init', session_id: 's1', permissionMode: 'auto' };
  const retry = { type: 'system', subtype: 'api_retry', error: 'rate_limit', session_id: 's1' };
  const finished = (extra) => ({ type: 'result', subtype: 'success', is_error: false, session_id: 's1', ...extra });
  const failed = (text) => ({ type: 'result', subtype: 'error_during_execution', is_error: true, result: text, session_id: 's1' });
  const outcome = (name, events) => summarizeRun(write(name, events)).outcome;
  expect('a run that retried a 429 and then succeeded is a success, not a usage limit', outcome('retry-ok', [init, retry, finished()]) === 'success');
  expect('a run that ran out of 429 retries stops the builder as a usage limit', outcome('retry-out', [init, retry, failed('API Error: 429')]) === 'limited');
  expect('a usage limit message stops the builder', outcome('limit', [init, failed('Claude usage limit reached. Your limit will reset at 3am.')]) === 'limited');
  expect('a sign in error stops the builder instead of retrying', outcome('auth', [init, failed("Authentication error: Claude Code isn't signed in")]) === 'account');
  expect('a worker that started outside the configured permission mode is caught', outcome('mode', [{ ...init, permissionMode: 'default' }, finished()]) === 'wrong-mode');
  expect('a worker with no output never started', outcome('empty', []) === 'not-started');
  const cut = summarizeRun(write('cut', [init]));
  expect('a worker cut off before its result is interrupted and keeps its session', cut.outcome === 'interrupted' && cut.sessionId === 's1');
  expect('any other error is retried later', outcome('other', [init, failed('Overloaded')]) === 'error');
}

function commentScanner(expect) {
  const cases = [
    ['TypeScript line and trailing comments', 'a.ts', "// hello\nconst url = 'http://x'; // site", [1, 2]],
    ['regex literals and URLs are not comments', 'a.ts', 'const re = /\\/\\//g;\nconst u = "https://x.dev";', []],
    ['template literals, even nested, are not comments', 'a.ts', 'const s = `a // b ${x ? `c // d` : "/* e */"} f`;\nconst prompt = `\n// Rules:\n`;', []],
    ['JSX text with a URL is not a comment, a JSX comment is', 'a.tsx', 'const A = () => (\n  <p>Visit https://example.com</p>\n  {/* note */}\n);', [3]],
    ['Python triple quoted strings are not comments', 'a.py', 'x = 1  # note\nPROMPT = """\n# Role\n"""\ns = f"{x}#"', [1]],
    ['shell heredocs and ${#array} are not comments', 'a.sh', '#!/bin/bash\nn=${#a[@]}\ncat <<EOF\n# inside\nEOF\necho "# no" # yes', [1, 6]],
    ['Go raw strings are not comments', 'a.go', 's := `raw // no`\n// yes', [2]],
    ['Rust lifetimes, raw strings and nested blocks', 'a.rs', "fn f<'a>(x: &'a str) {} // c\nlet s = r#\"a // b\"#;\n/* a /* b */ c */", [1, 3]],
    ['SQL comments, not dashes inside strings', 'a.sql', "SELECT '--no' -- yes\n/* block */", [1, 2]],
    ['PowerShell comments, not hashes in strings or here-strings', 'a.ps1', "$a = 'it''s # fine' # yes\n<# block\n#>\n$b = @\"\n# not\n\"@", [1, 2]],
    ['Lua long comments, not long strings', 'a.lua', '--[[ long\ncomment ]]\nlocal s = [[ -- not ]]\n-- yes', [1, 4]],
    ['Vue templates, scripts and styles', 'a.vue', '<template>\n  <!-- hi -->\n</template>\n<script>\nconst a = 1 // c\n</script>', [2, 5]],
    ['SCSS url() is not a comment', 'a.scss', 'a { background: url(//cdn/x.png); } // c', [1]],
  ];
  for (const [label, file, source, lines] of cases) {
    expect(`comments: ${label}`, JSON.stringify(findComments(source, languageOf(file)).map((comment) => comment.start)) === JSON.stringify(lines));
  }
  expect('comments: tool directives are allowed', ['// eslint-disable-next-line no-x', '# type: ignore', '//go:build linux', '// @ts-expect-error'].every(isDirective));
  expect('comments: a plain note is not a directive', !isDirective('// fetch the items first'));
  expect('comments: unknown file types are not scanned', languageOf('notes.md') === null && languageOf('data.json') === null);
}

function lintRules(expect) {
  const diff = [
    'diff --git a/apps/web/a.ts b/apps/web/a.ts',
    '--- a/apps/web/a.ts',
    '+++ b/apps/web/a.ts',
    '@@ -3,0 +4,2 @@',
    '+x',
    '+y',
    '@@ -10 +12 @@',
    '-a',
    '+b',
    '+++ "b/sp\\303\\251cial.ts"',
    '@@ -0,0 +1 @@',
    '+z',
  ].join('\n');
  const added = addedLines(diff);
  expect('diffs: added lines are read from every hunk, quoted paths included', [...added.get('apps/web/a.ts')].join() === '4,5,12' && added.get('spécial.ts')?.has(1));
  const rules = { ...RULE_DEFAULTS, comments: false, bans: [{ pattern: '\\buseEffect\\(', files: ['apps/web/**'], message: 'derive state instead' }] };
  const source = 'useEffect(() => {});\nconst a = 1;\nuseEffect(() => {});';
  const found = checkSource({ file: 'apps/web/a.tsx', source, lines: new Set([3]), rules });
  expect('bans: only changed lines are checked', found.length === 1 && found[0].line === 3 && found[0].message === 'derive state instead');
  expect('bans: only the listed files are checked', checkSource({ file: 'apps/api/a.ts', source, lines: null, rules }).length === 0);
  const commented = checkSource({ file: 'a.ts', source: 'const a = 1;\n// why\n// eslint-disable-next-line\nconst b = 2;', lines: null, rules: RULE_DEFAULTS });
  expect('rules: comments are reported, directives are not', commented.length === 1 && commented[0].line === 2);
  expect('rules: generated files are skipped', checkSource({ file: 'a.ts', source: '// @generated\n// anything', lines: null, rules: RULE_DEFAULTS }).length === 0);
  const broken = configProblems({ ...loadConfig(KIT), rules: { ...RULE_DEFAULTS, bans: [{ pattern: '(', message: '' }] } });
  expect('config: a broken ban pattern and a missing message are reported', broken.some((problem) => problem.includes('pattern')) && broken.some((problem) => problem.includes('message')));
}

function launching(expect) {
  expect('windows: a JSON argument survives cmd.exe and a batch file', batchCommandLine('x.cmd', ['{"type":"object","required":["ready"]}']) === '"x.cmd" "{""type"":""object"",""required"":[""ready""]}"');
  expect('windows: shell operators stay inside quotes', batchCommandLine('x.cmd', ['say "hi" & bye']) === '"x.cmd" "say ""hi"" & bye"');
  expect('windows: percent signs cannot expand variables', batchCommandLine('x.cmd', ['100%']) === '"x.cmd" "100%%cd:~,%"');
  expect('windows: a trailing backslash cannot escape the closing quote', batchCommandLine('x.cmd', ['C:\\dir\\']) === '"x.cmd" "C:\\dir\\\\"');
  expect('windows: the batch file path is normalized and quoted', batchCommandLine('C:/Program Files/nodejs/claude.cmd', []) === '"C:\\Program Files\\nodejs\\claude.cmd"');
  let refused = false;
  try {
    batchCommandLine('x.cmd', ['a\nb']);
  } catch {
    refused = true;
  }
  expect('windows: line breaks are refused instead of running as a second command', refused);
  expect('versions compare by number, not text', versionAtLeast('2.1.345', '2.1.259') && !versionAtLeast('2.1.99', '2.1.259') && versionAtLeast('2.31.0', '2.31'));
}

function batchRoundTrip(expect, folder) {
  if (!IS_WINDOWS) return;
  const dir = path.join(folder, 'batch');
  fs.mkdirSync(dir, { recursive: true });
  const script = path.join(dir, 'echo.mjs');
  const batch = path.join(dir, 'echo args.cmd');
  fs.writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
  fs.writeFileSync(batch, `@"${process.execPath}" "${script}" %*\r\n`);
  const args = ['{"type":"object","required":["ready"]}', 'say "hi" & bye', '100%', '%PATH%', 'C:\\dir\\', 'a b', '^caret|pipe<>', '!bang!', ''];
  const spec = launchSpec(batch, args);
  const result = run(spec.command, spec.args, { verbatim: spec.verbatim });
  expect('windows: every argument reaches a .cmd program exactly as sent', result.ok && result.out === JSON.stringify(args));
}

function metadata(expect) {
  const block = { feature: 'F3', lane: 'web', priority: 0, depends: [12, 14], paths: ['apps/web/**'], kind: 'build' };
  const parsed = parseHwBlock(formatHwBlock(block));
  expect('issue metadata survives a round trip', JSON.stringify(parsed) === JSON.stringify(block));
  expect('a written "Depends on #12, #14" line counts too', parseHwBlock('Depends on #12, #14').depends.join() === '12,14');
  expect('dependencies listed under a "Depends on" heading count', parseHwBlock('## Depends on\n\n#7, #9\n\n## Acceptance steps\n\n1. x').depends.join() === '7,9');
  expect('a numbered step after a dependency is not a dependency', parseHwBlock('Depends on #12\n\n1. do it\n2. check').depends.join() === '12');
  const commands = [...COMMANDS.values()];
  expect('every command has a usage line, a summary and a handler', commands.every((command) => command.usage.startsWith(command.name) && command.summary && typeof command.run === 'function'));
}

function specGates(expect, folder) {
  const root = path.join(folder, 'spec');
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  const lanes = ['web', 'api', 'integrator'];
  const write = (file, value) => fs.writeFileSync(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value));
  const board = { id: 'F1', title: 'Board', lane: 'web', acceptance: ['the count drops a second after a take'], tests: ['count.test.ts'] };
  const buyer = { id: 'F2', title: 'Buyer', lane: 'api', acceptance: ['a cart fills at the supplier'], tests: [] };
  expect('grill gate: with nothing written the plan cannot start', specProblems(root, lanes).some((problem) => problem.includes('docs/SPEC.md is missing')));
  write('docs/SPEC.md', '# SPEC\n\n## Open questions\n\n* Which two retailers pass the supplier test?\n\n## Decided later\n\n* The logo: Miller picks it by Saturday noon.\n');
  write('docs/features.json', { features: [board, buyer] });
  const blocked = specProblems(root, lanes);
  expect('grill gate: an open question blocks the plan, a decision assigned for later does not', blocked.some((problem) => problem.includes('Which two retailers')) && !blocked.some((problem) => problem.includes('logo')));
  expect('grill gate: a feature with no tests to prove it blocks the plan', blocked.some((problem) => problem.startsWith('F2') && problem.includes('tests')));
  write('docs/SPEC.md', '# SPEC\n\n## Open questions\n\nNone.\n');
  write('docs/features.json', [board, { ...buyer, tests: ['cart.test.ts'] }]);
  expect('grill gate: a finished grill lets the plan start', specProblems(root, lanes).length === 0);
  expect('build gate: a feature with no task blocks the build', uncoveredFeatures(loadFeatures(root), [{ body: formatHwBlock({ feature: 'F1', lane: 'web' }) }]).join() === 'F2');
  expect('build gate: no answer from GitHub blocks the build instead of passing it', readinessProblems('build', { root, lanes, issues: () => null }).length === 1);
}

function makeRepository(folder) {
  const git = (args, cwd) => execFileSync('git', args, { cwd, stdio: 'ignore' });
  const origin = path.join(folder, 'origin.git');
  const repo = path.join(folder, 'repo');
  git(['init', '-q', '--bare', '-b', 'main', origin], folder);
  git(['init', '-q', '-b', 'main', repo], folder);
  git(['config', 'user.email', 'selftest@example.com'], repo);
  git(['config', 'user.name', 'selftest'], repo);
  copyTree(path.join(KIT, 'hw'), path.join(repo, 'hw'));
  fs.copyFileSync(path.join(KIT, 'hw', 'test', 'fixture-lanes.json'), path.join(repo, 'hw', 'lanes.json'));
  fs.writeFileSync(path.join(repo, 'hw', 'config.json'), JSON.stringify({ setup: '', check: '', quickCheck: '', format: '', dev: '', builder: { checkpointMinutes: 0 }, rules: {} }));
  fs.mkdirSync(path.join(repo, 'apps', 'web'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'apps', 'web', 'legacy.ts'), '// an old comment from before the rules\nexport const legacy = 1;\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.hw/\n');
  git(['add', '.'], repo);
  git(['commit', '-q', '-m', 'init'], repo);
  git(['remote', 'add', 'origin', origin], repo);
  git(['push', '-q', '-u', 'origin', 'main'], repo);
  git(['remote', 'set-head', 'origin', 'main'], repo);
  return { repo, git: (args) => git(args, repo) };
}

function hooks(expect, folder) {
  const { repo, git } = makeRepository(folder);
  const hook = (name, payload, env = {}) => {
    const result = spawnSync(process.execPath, [path.join(KIT, '.claude', 'hooks', name)], {
      input: JSON.stringify(payload),
      encoding: 'utf8',
      cwd: repo,
      env: { ...process.env, HW_LANE: '', HW_ISSUE: '', HW_WORKER: '', ...env },
    });
    const out = (result.stdout ?? '').trim();
    return { code: result.status, denied: out.includes('"deny"'), out, err: result.stderr ?? '' };
  };
  const edit = (file) => ({ tool_name: 'Edit', cwd: repo, tool_input: { file_path: path.join(repo, file) } });
  const bash = (command) => ({ tool_name: 'Bash', cwd: repo, tool_input: { command } });
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  const hw = (...args) => spawnSync(process.execPath, [path.join(repo, 'hw', 'hw.mjs'), ...args], { cwd: repo, encoding: 'utf8' });

  expect('lane guard: edits on the default branch are blocked', hook('lane_guard.mjs', edit('apps/web/page.tsx')).denied);
  expect('lane guard: the integrator may edit on the default branch', !hook('lane_guard.mjs', edit('contracts/api.ts'), { HW_LANE: 'integrator' }).denied);
  expect('git guard: a commit on the default branch is blocked', hook('git_guard.mjs', bash('git add . && git commit -m x')).denied);

  git(['checkout', '-q', '-b', 'web/12_login_form']);
  expect('lane guard: web may edit apps/web and shared files', !hook('lane_guard.mjs', edit('apps/web/page.tsx')).denied && !hook('lane_guard.mjs', edit('docs/DECISIONS.md')).denied);
  expect('lane guard: web may not edit apps/api or contracts', hook('lane_guard.mjs', edit('apps/api/route.ts')).denied && hook('lane_guard.mjs', edit('contracts/api.ts')).denied);
  expect('lane guard: files outside the repo are ignored', !hook('lane_guard.mjs', { tool_name: 'Write', cwd: repo, tool_input: { file_path: path.join(os.tmpdir(), 'scratch.txt') } }).denied);
  const allowed = ['git commit -m "feat(web): login (#12)"', 'git push -u origin HEAD', 'git push --force-with-lease', 'gh pr merge --auto --squash', 'git checkout --ours package-lock.json', 'git restore --staged .', 'git clean -n', 'npm test'];
  for (const command of allowed) expect(`git guard allows: ${command}`, !hook('git_guard.mjs', bash(command)).denied);
  const blocked = [
    'git push --force origin web/12_login_form',
    'git push -uf origin HEAD',
    'git push origin +HEAD',
    'git push origin HEAD:main',
    'git fetch && git reset --hard origin/main',
    'git rebase -i origin/main',
    'git commit --no-verify -m x',
    'git -c core.hooksPath=/dev/null commit -m x',
    'gh pr merge 12 --admin --squash',
    'git checkout .',
    'git restore .',
    'git stash clear',
    'git clean -fd',
    'git worktree remove ../x',
    'git branch -D web/12_login_form',
  ];
  for (const command of blocked) expect(`git guard blocks: ${command}`, hook('git_guard.mjs', bash(command)).denied);

  const brief = hook('session_brief.mjs', { cwd: repo, hook_event_name: 'SessionStart' });
  expect('session brief: names the lane and the code rules', brief.code === 0 && brief.out.includes('Lane: web') && brief.out.includes('write no comments'));
  expect('stop check: nothing changed means no block', hook('stop_check.mjs', { cwd: repo, stop_hook_active: false }).code === 0);
  write('apps/web/legacy.ts', '// an old comment from before the rules\nexport const legacy = 1;\nexport const fresh = 2;\n');
  expect('lint: an old comment on an untouched line is not reported', lintRepository(repo, { base: 'origin/main' }).violations.length === 0);
  write('apps/web/page.ts', 'export const page = 1;\n// explain the page\n');
  const stopped = hook('stop_check.mjs', { cwd: repo, stop_hook_active: false });
  expect('stop check: a comment in new code keeps the agent working', stopped.code === 2 && stopped.err.includes('apps/web/page.ts') && stopped.err.includes('comment'));
  expect('stop check: never blocks twice in a row', hook('stop_check.mjs', { cwd: repo, stop_hook_active: true }).code === 0);
  const flagged = hook('after_edit.mjs', { tool_name: 'Write', cwd: repo, tool_input: { file_path: path.join(repo, 'apps/web/page.ts') } });
  expect('after edit: a new comment is reported to the agent right away', flagged.code === 2 && flagged.err.includes('explain the page'));
  write('apps/web/page.ts', 'export const page = 1;\n');
  expect('after edit: clean code passes', hook('after_edit.mjs', { tool_name: 'Write', cwd: repo, tool_input: { file_path: path.join(repo, 'apps/web/page.ts') } }).code === 0);
  expect('stop check: passes once the comment is gone', hook('stop_check.mjs', { cwd: repo, stop_hook_active: false }).code === 0);

  git(['add', '-A']);
  git(['commit', '-q', '-m', 'feat(web): page (#12)']);
  expect('lane check: a branch that stays in its lane passes', hw('lanecheck', 'origin/main', 'web/12_login_form').status === 0);
  write('apps/api/route.ts', 'export const route = 1;\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'feat(web): route (#12)']);
  expect('lane check: a branch that leaves its lane fails', hw('lanecheck', 'origin/main', 'web/12_login_form').status === 1);
  expect('hw lint: exits 1 on a violation and 0 when clean', hw('lint', 'origin/main').status === 0 && (write('apps/web/note.ts', '// x\n'), hw('lint', 'origin/main').status === 1));

  const planFile = path.join(repo, '.hw', 'plan.json');
  const applyPlan = (tasks) => {
    fs.mkdirSync(path.dirname(planFile), { recursive: true });
    fs.writeFileSync(planFile, JSON.stringify({ tasks }));
    const result = hw('plan', 'apply', planFile);
    return { code: result.status, text: `${result.stdout}${result.stderr}` };
  };
  const phase = hw('phase', 'plan');
  expect('phase plan: refuses until the grill has written the spec', phase.status === 1 && `${phase.stdout}${phase.stderr}`.includes('docs/SPEC.md is missing'));
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'features.json'), JSON.stringify([{ id: 'F1', title: 'Home', lane: 'web', acceptance: ['opens'], tests: ['home.test.ts'] }]));
  const unknownFeature = applyPlan([{ id: 'T1', title: 'Home', lane: 'web', feature: 'F9' }]);
  expect('plan apply: a task naming a feature that is not in docs/features.json stops the plan', unknownFeature.code === 1 && unknownFeature.text.includes('F9'));
  const missing = applyPlan([{ id: 'T1', title: 'Home', lane: 'web', depends: ['T9'] }]);
  expect('plan apply: a dependency on a task that does not exist stops the whole plan', missing.code === 1 && missing.text.includes('"T9"'));
  const cycle = applyPlan([{ id: 'T1', title: 'Home', lane: 'web', depends: ['T2'] }, { id: 'T2', title: 'API', lane: 'api', depends: ['T1'] }]);
  expect('plan apply: a dependency cycle stops the whole plan', cycle.code === 1 && cycle.text.includes('dependency cycle'));

  const beat = hook('heartbeat.mjs', { cwd: repo, hook_event_name: 'PostToolUse' }, { HW_GH: path.join(KIT, 'hw', 'test', 'noop.mjs') });
  expect('heartbeat: returns at once and records the beat', beat.code === 0 && fs.existsSync(path.join(repo, '.hw', 'hb', '12.json')));
  const failure = hook('stop_failure.mjs', { cwd: repo, hook_event_name: 'StopFailure', error: 'rate_limit', session_id: 's1' }, { HW_WORKER: 'builder' });
  expect('stop failure: records the limit event', failure.code === 0 && fs.readdirSync(path.join(repo, '.hw', 'events')).length === 1);
}

function codeFiles(folder) {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === 'worktrees' ? [] : codeFiles(full);
    return languageOf(entry.name) ? [full] : [];
  });
}

function kitHygiene(expect) {
  const files = [...codeFiles(path.join(KIT, 'hw')), ...codeFiles(path.join(KIT, '.claude')), path.join(KIT, 'hw.sh')];
  const found = files.flatMap((file) => checkSource({ file: path.relative(KIT, file), source: fs.readFileSync(file, 'utf8'), lines: null, rules: RULE_DEFAULTS }));
  const first = found[0] ? `: ${found[0].file} line ${found[0].line}` : '';
  expect(`the kit's own code has no comments (${files.length} files checked)${first}`, files.length > 30 && found.length === 0);
  expect("the kit's config and lanes are valid", configProblems(loadConfig(KIT), loadLanes(KIT)).length === 0);
}

async function removeWhenUnlocked(folder) {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      fs.rmSync(folder, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

const SECTIONS = [globsAndLanes, scheduling, runSummaries, commentScanner, lintRules, launching, batchRoundTrip, metadata, specGates, hooks, kitHygiene];

export async function runSelftest() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-selftest-'));
  let total = 0;
  let failures = 0;
  const expect = (label, passed) => {
    total += 1;
    if (!passed) failures += 1;
    console.log(`  ${passed ? 'ok  ' : 'FAIL'}  ${label}`);
  };
  try {
    for (const section of SECTIONS) section(expect, folder);
  } catch (error) {
    expect(`the self test ran without crashing (${error.message})`, false);
  } finally {
    await removeWhenUnlocked(folder);
  }
  console.log(failures ? `\n${failures} of ${total} check(s) failed.` : `\nAll ${total} checks passed.`);
  return failures === 0;
}
