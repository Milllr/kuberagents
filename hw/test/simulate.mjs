// hw simulate: runs the whole autopilot loop against a throwaway git remote, a fake GitHub and a fake Claude.
// It checks planning, takeover of a silent teammate, review and fix rounds, shipping and merging, a hard stop
// and resume, a builder crash and restart, a usage limit stop, an audit that files a gap, and completion.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const results = [];
const check = (label, cond) => {
  results.push([label, Boolean(cond)]);
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${label}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function simulate() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-sim-'));
  const origin = path.join(tmp, 'origin.git');
  const main = path.join(tmp, 'main');
  const db = path.join(tmp, 'db.json');
  try {
    sh('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    sh('git', ['clone', '-q', origin, main]);
    for (const f of sh('git', ['ls-files', '-co', '--exclude-standard'], KIT).split('\n').filter(Boolean)) {
      if (f.startsWith('.hw/') || f.startsWith('.claude/worktrees/') || !fs.existsSync(path.join(KIT, f))) continue;
      fs.mkdirSync(path.dirname(path.join(main, f)), { recursive: true });
      fs.copyFileSync(path.join(KIT, f), path.join(main, f));
    }
    const cfgFile = path.join(main, 'hw', 'config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    // Fixed sample lanes and no project commands, so the simulation passes whatever this project's lanes and stack are.
    fs.copyFileSync(path.join(KIT, 'hw', 'test', 'fixture-lanes.json'), path.join(main, 'hw', 'lanes.json'));
    for (const k of ['setup', 'check', 'quickCheck', 'format', 'dev']) cfg[k] = '';
    cfg.builder = { ...cfg.builder, workers: 2, perLane: 1, idleAuditMinutes: 0, keepAwake: false, maxAttempts: 4 };
    fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2));
    sh('git', ['config', 'user.email', 'sim@example.com'], main);
    sh('git', ['config', 'user.name', 'sim'], main);
    sh('git', ['add', '-A'], main);
    sh('git', ['commit', '-q', '-m', 'kit'], main);
    sh('git', ['push', '-q', 'origin', 'main'], main);
    sh('git', ['remote', 'set-head', 'origin', 'main'], main);

    const old = new Date(Date.now() - 2 * 3600e3).toISOString();
    fs.writeFileSync(db, JSON.stringify({ me: 'miller', seq: 0, issueSeq: 1, issues: [{ number: 1, title: 'hw control', body: '', labels: ['hw:control', 'phase:build'], assignees: [], state: 'OPEN', updatedAt: old }], comments: [], prs: [], merged: [] }, null, 2));
    process.env.HW_FAKE_DB = db;
    process.env.HW_GH = path.join(KIT, 'hw', 'test', 'fake-gh.mjs');
    process.env.HW_CLAUDE = path.join(KIT, 'hw', 'test', 'fake-claude.mjs');
    process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = 'sim';
    process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = 'sim@example.com';
    const DB = () => JSON.parse(fs.readFileSync(db, 'utf8'));
    const editDB = (fn) => {
      const d = DB();
      fn(d);
      fs.writeFileSync(db, JSON.stringify(d, null, 2));
    };

    // Plan: a skeleton, two lanes in parallel, one that depends on both, and a teammate's task.
    const plan = {
      tasks: [
        { id: 'T1', title: 'Skeleton: scaffold, CI, app shell', lane: 'integrator', kind: 'skeleton', priority: 0, demo: true, acceptance: ['app boots'] },
        { id: 'T2', title: 'Home screen', lane: 'web', feature: 'F1', priority: 0, demo: true, depends: ['T1'], acceptance: ['see home'] },
        { id: 'T3', title: 'Items API', lane: 'api', feature: 'F1', priority: 0, demo: true, depends: ['T1'], acceptance: ['GET /items'] },
        { id: 'T4', title: 'Smart suggestions', lane: 'ai', feature: 'F2', priority: 1, depends: ['T2', 'T3'], acceptance: ['suggests'] },
        { id: 'T5', title: 'Settings screen', lane: 'web', feature: 'F3', priority: 2, acceptance: ['see settings'] },
      ],
    };
    fs.mkdirSync(path.join(main, '.hw'), { recursive: true });
    fs.writeFileSync(path.join(main, '.hw', 'plan.json'), JSON.stringify(plan));
    sh(process.execPath, [path.join(main, 'hw', 'hw.mjs'), 'plan', 'apply', '.hw/plan.json'], main);
    let d = DB();
    check('plan apply created 5 issues in dependency order', d.issues.length === 6 && d.issues[1].title.startsWith('Skeleton'));
    const t4 = d.issues.find((i) => i.title === 'Smart suggestions');
    check('dependencies became issue numbers', /depends: 3, 4/.test(t4.body));
    const t5 = d.issues.find((i) => i.title === 'Settings screen');

    // A teammate claimed T5 two hours ago and went silent (no heartbeat).
    editDB((x) => {
      const i = x.issues.find((y) => y.number === t5.number);
      i.labels = i.labels.filter((l) => l !== 'status:todo').concat('status:doing');
      i.assignees = ['teammate'];
      i.updatedAt = old;
    });

    const { Builder } = await import('../builder.mjs');
    let b = new Builder(main, {});
    b.me = 'miller';
    const cycle = async (n = 1) => {
      let r;
      for (let i = 0; i < n; i++) {
        r = b.cycle();
        await sleep(400);
      }
      return r;
    };

    // Hard stop while workers are slow, then resume.
    fs.writeFileSync(path.join(tmp, 'slow.flag'), '4000');
    await cycle(1);
    const started = Object.values(b.state.tasks);
    check('builder started the skeleton and took over the silent teammate task', started.some((t) => t.issue === 2) && started.some((t) => t.issue === t5.number && t.takeover));
    check('takeover was announced on the issue', DB().comments.some((c) => c.issue === t5.number && /took this over/.test(c.body)));
    check('only one worker per lane plus integrator (perLane 1)', started.length === 2);
    editDB((x) => x.issues[0].labels.push('builder:stop'));
    await cycle(1);
    check('stop label killed workers and kept their tasks', Object.values(b.state.tasks).length === 2 && Object.values(b.state.tasks).every((t) => !b.running(t)));
    fs.rmSync(path.join(tmp, 'slow.flag'));
    editDB((x) => (x.issues[0].labels = x.issues[0].labels.filter((l) => l !== 'builder:stop')));

    // Crash: throw the builder away and start a fresh one from the saved state.
    b = new Builder(main, {});
    b.me = 'miller';
    await cycle(6);
    const calls = () => fs.readFileSync(path.join(tmp, 'claude-calls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    check('interrupted tasks resumed their Claude session after restart', calls().some((c) => c.kind === 'build' && c.resume));
    check('first review found a problem and the worker fixed it (resumed session)', calls().filter((c) => c.kind === 'review').length >= 2 && calls().filter((c) => c.kind === 'build' && c.resume).length >= 1);

    // Usage limit: the next worker run fails with a limit message.
    let sawLimit = false;
    for (let i = 0; i < 40 && !sawLimit; i++) {
      if (Object.values(b.state.tasks).some((t) => !b.running(t))) fs.writeFileSync(path.join(tmp, 'ratelimit.flag'), '1');
      const r = await cycle(1);
      if (r === 'stopped') sawLimit = true;
    }
    d = DB();
    check('usage limit stopped the builder with builder:stop', sawLimit && d.issues[0].labels.includes('builder:stop'));
    check('usage limit posted a note that mentions the owner', d.comments.some((c) => c.issue === 1 && /@miller/.test(c.body) && /usage limit/.test(c.body)));
    fs.rmSync(path.join(tmp, 'ratelimit.flag'));
    editDB((x) => (x.issues[0].labels = x.issues[0].labels.filter((l) => l !== 'builder:stop')));

    // Run to completion.
    let done = false;
    for (let i = 0; i < 300 && !done; i++) {
      for (const t of Object.values(b.state.tasks)) if (t.retryAt) t.retryAt = Date.now() - 1; // skip backoff waits in the simulation
      const r = await cycle(1);
      if (r === 'complete') {
        b.markComplete();
        done = true;
      }
    }
    d = DB();
    const work = d.issues.filter((i) => !i.labels.includes('hw:control'));
    check('builder reached completion', done);
    check('every planned task and the audit gap were merged and closed', work.length === 6 && work.every((i) => i.state === 'CLOSED'));
    check('the audit filed a polish gap issue', work.some((i) => i.labels.includes('gap')));
    check('dependent task started only after its dependencies merged', (() => {
      const order = d.merged;
      const idx = (n) => order.findIndex((b2) => b2.includes(`/${n}_`));
      return idx(t4.number) > idx(3) && idx(t4.number) > idx(4);
    })());
    check('control issue is marked phase:done', d.issues[0].labels.includes('phase:done'));
    check('no worktrees left behind', !fs.existsSync(path.join(main, '.claude', 'worktrees')) || fs.readdirSync(path.join(main, '.claude', 'worktrees')).length === 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const failed = results.filter(([, ok]) => !ok).length;
  console.log(failed ? `\n${failed} simulation check(s) failed.` : `\nAll ${results.length} simulation checks passed.`);
  return failed === 0;
}
