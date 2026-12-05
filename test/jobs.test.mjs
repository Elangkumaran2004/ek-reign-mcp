// Job lifecycle with the fake claude.exe: start, follow, results, safety stop, crash, cancel, limits, timeout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-jobs-'));
process.env.AJ_HOME = home;
process.env.AJ_JOB_CWD = home;
process.env.AJ_SITE_FILE = path.resolve(import.meta.dirname, '../site.example.json');
process.env.AJ_FAKE_CLAUDE = path.resolve(import.meta.dirname, 'fakes/fake-claude.mjs');
process.env.AJ_MAX_RUNNING = '2';

const { startJob, getJob, cancelJob, listJobs } = await import('../src/jobs.mjs');
const { setLive } = await import('../src/switch.mjs');
const { UserError, parseCheckoutThread, parsePr } = await import('../src/validate.mjs');

const thread = parseCheckoutThread('https://example-team.slack.com/archives/C0123ABCDEF/p1764800000123456');
const jobFile = (id, ext) => path.join(home, 'jobs', `${id}${ext}`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withMode = async (mode, fn) => { process.env.FAKE_MODE = mode; try { return await fn(); } finally { delete process.env.FAKE_MODE; } };

test('OFF job: runs, follows, finishes with the parsed result', async () => {
  setLive(false);
  const started = startJob('checkout_support', { thread });
  assert.equal(started.id, 'cs-1');
  assert.equal(started.status, 'running');
  assert.equal(started.live_mode, 'OFF');
  const prompt = fs.readFileSync(jobFile('cs-1', '.prompt.md'), 'utf8');
  assert.match(prompt, /LIVE SWITCH: OFF/);
  assert.match(prompt, /Observe-only rules/);
  assert.ok(prompt.includes(thread.url));
  const deny = JSON.parse(fs.readFileSync(jobFile('cs-1', '.settings.json'), 'utf8')).permissions.deny;
  assert.ok(deny.includes('mcp__claude_ai_Slack__slack_send_message_draft'));

  const done = await getJob('cs-1', 15);
  assert.equal(done.status, 'done');
  assert.deepEqual(done.result, { summary: 'fake cs-1', live: false, settings: 'given' });
  assert.equal(done.steps_total, 2);
  assert.ok(done.recent_steps.some((s) => s.startsWith('↳ Bash')), 'subagent steps are marked');
  assert.equal(done.blocked_attempts, 1, 'only the real denial counts, not the Slack "lack permission" read error');
  assert.deepEqual(done.blocked_tools, ['Bash: gh pr merge 1'], 'taken from Claude Code\'s own permission_denials list');
});

test('ON job: prompt and rules follow the switch; the switch is read once per job', async () => {
  setLive(true);
  const s = startJob('checkout_support', { thread });
  setLive(false); // flipping now must not change the running job
  const deny = JSON.parse(fs.readFileSync(jobFile(s.id, '.settings.json'), 'utf8')).permissions.deny;
  assert.ok(!deny.includes('mcp__claude_ai_Slack__slack_send_message_draft'), 'draft allowed when ON');
  assert.ok(deny.includes('mcp__claude_ai_Slack__slack_send_message'), 'posting still blocked when ON');
  const done = await getJob(s.id, 15);
  assert.equal(done.live_mode, 'ON');
  assert.equal(done.result.live, true);
});

test('safety: a blocked tool visible at start stops the job', async () => {
  const s = await withMode('visible-write', () => startJob('checkout_support', { thread }));
  const r = await getJob(s.id, 10);
  assert.equal(r.status, 'stopped_safety');
  assert.match(r.safety_stop, /visible/);
  const { pid } = JSON.parse(fs.readFileSync(jobFile(s.id, '.json'), 'utf8'));
  await sleep(500);
  assert.equal(alive(pid), false, 'the session was killed');
});

test('safety: a call to a blocked tool stops the job', async () => {
  const s = await withMode('denied-call', () => startJob('checkout_support', { thread }));
  const r = await getJob(s.id, 10);
  assert.equal(r.status, 'stopped_safety');
  assert.match(r.safety_stop, /called a blocked tool: mcp__claude_ai_Slack__slack_send_message_draft/);
});

test('a session that dies without a result = failed', async () => {
  const s = await withMode('crash', () => startJob('pr_review', { pr: parsePr('101'), mode: 'lite' }));
  const r = await getJob(s.id, 10);
  assert.equal(r.status, 'failed');
  assert.match(r.error, /without a final result/);
});

test('cancel, and the running-jobs limit', async () => {
  const a = await withMode('hang', () => startJob('pr_review', { pr: parsePr('101'), mode: 'lite' }));
  const b = await withMode('hang', () => startJob('pr_review', { pr: parsePr('102'), mode: 'full' }));
  assert.throws(() => startJob('checkout_support', { thread }), (e) => e instanceof UserError && /already running/.test(e.message));
  const c = cancelJob(a.id);
  assert.equal(c.status, 'cancelled');
  const again = cancelJob(a.id);
  assert.match(again.note, /already cancelled/);
  cancelJob(b.id);
  const { pid } = JSON.parse(fs.readFileSync(jobFile(b.id, '.json'), 'utf8'));
  await sleep(500);
  assert.equal(alive(pid), false);
});

test('timeout', async () => {
  const s = await withMode('hang', () => startJob('pr_review', { pr: parsePr('101'), mode: 'lite' }));
  const meta = JSON.parse(fs.readFileSync(jobFile(s.id, '.json'), 'utf8'));
  fs.writeFileSync(jobFile(s.id, '.json'), JSON.stringify({ ...meta, timeout_at: new Date(Date.now() - 1000).toISOString() }));
  const r = await getJob(s.id, 0);
  assert.equal(r.status, 'failed');
  assert.match(r.error, /timed out/);
});

test('a job session cannot start more jobs, whatever this server is called', () => {
  process.env.AJ_JOB_ID = 'cs-9';
  try {
    assert.throws(() => startJob('checkout_support', { thread }), (e) => e instanceof UserError && /inside job cs-9/.test(e.message));
  } finally { delete process.env.AJ_JOB_ID; }
});

test('list, unknown and malformed ids', async () => {
  const list = listJobs(50);
  assert.ok(list.length >= 7);
  assert.ok(list.every((j) => j.status !== 'running'));
  await assert.rejects(() => getJob('cs-999'), /No job cs-999/);
  await assert.rejects(() => getJob('../../etc'), UserError);
});
