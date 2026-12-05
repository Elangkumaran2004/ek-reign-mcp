// jobs.mjs — long work as "start now, check later" jobs.
//
// A support investigation or a PR review takes minutes, longer than one tool call should wait. So a *_start tool
// creates a job and returns its id at once, and job_status follows it.
//
// Each job = one hidden Claude session (`claude.exe -p`), started DETACHED with its output going straight to a file
// (jobs/<id>.out.jsonl, one JSON event per line). That means:
//   - the job survives this server stopping (for example, the Claude window that started it was closed);
//   - all state can be rebuilt from files: jobs/<id>.json (status) + the output file.
//
// Safety (see safety.mjs): the session starts with the deny rules for the LIVE mode it was started in, and this file
// watches every tool call the session makes. A blocked tool showing up at all means the protection failed, so the
// job is stopped at once (status "stopped_safety").
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { CLAUDE_EXE, JOBS_DIR, ROOT } from './paths.mjs';
import { site } from './site.mjs';
import { ensureDir, readJson, withLock, writeJson } from './fsutil.mjs';
import { isLive } from './switch.mjs';
import { isDenied, jobSettings } from './safety.mjs';
import { checkoutPrompt, parseResultBlock, prReviewPrompt } from './prompts.mjs';
import { UserError, checkJobId } from './validate.mjs';

export const MAX_RUNNING = Number(process.env.AJ_MAX_RUNNING || 2); // protects your Claude usage limit
export const JOB_TIMEOUT_MS = Number(process.env.AJ_JOB_TIMEOUT_MS || 45 * 60 * 1000);
const KIND_PREFIX = { checkout_support: 'cs', pr_review: 'pr' };
const META_FILE = /^(cs|pr)-\d{1,6}\.json$/;
const MAX_READ = 8 * 1024 * 1024; // read at most 8 MB of new output per check

const f = (id, ext) => path.join(JOBS_DIR, `${id}${ext}`);
const now = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readMeta = (id) => readJson(f(id, '.json'), null);

function claudeCommand() {
  if (process.env.AJ_FAKE_CLAUDE) return { cmd: process.execPath, pre: [process.env.AJ_FAKE_CLAUDE] }; // tests
  if (!fs.existsSync(CLAUDE_EXE)) throw new UserError(`Claude program not found at ${CLAUDE_EXE}.`);
  return { cmd: CLAUDE_EXE, pre: [] };
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// Stop a job session and everything it started (its subagents, its own MCP servers).
function killTree(pid) {
  if (!pidAlive(pid)) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else process.kill(-pid, 'SIGTERM');
  } catch { /* already gone */ }
}

// ---------- start ----------

export function startJob(kind, input) {
  const prefix = KIND_PREFIX[kind];
  if (!prefix) throw new Error(`unknown job kind ${kind}`);
  // A job session that has its own copy of this server must never start more jobs. The deny rule in safety.mjs
  // covers the usual server name; this check does not depend on the name it was registered under.
  if (process.env.AJ_JOB_ID) throw new UserError(`This server runs inside job ${process.env.AJ_JOB_ID}; a job cannot start more jobs.`);
  ensureDir(JOBS_DIR);
  const { cmd, pre } = claudeCommand();
  const live = isLive(); // read ONCE: a job keeps the mode it started with, even if the switch changes later

  // Under one lock: count running jobs and take the next id, so two starts at the same moment cannot both pass.
  const meta = withLock(path.join(JOBS_DIR, 'jobs.lock'), () => {
    const running = metaIds().map(refresh).filter((m) => m?.status === 'running');
    if (running.length >= MAX_RUNNING) {
      throw new UserError(`${running.length} jobs are already running (${running.map((m) => m.id).join(', ')}). `
        + 'Wait for one to finish, or stop one with job_cancel.');
    }
    const counter = readJson(path.join(JOBS_DIR, 'counter.json'), {});
    counter[prefix] = (counter[prefix] || 0) + 1;
    writeJson(path.join(JOBS_DIR, 'counter.json'), counter);
    const m = {
      id: `${prefix}-${counter[prefix]}`, kind, live, input, status: 'running', created: now(), ended: null,
      pid: null, session_id: randomUUID(), timeout_at: new Date(Date.now() + JOB_TIMEOUT_MS).toISOString(),
      out_offset: 0, steps: [], steps_total: 0, blocked: [], permission_denials: null, init: null, safety_stop: null,
      result: null, result_text: null, result_error: null, error: null, cost_usd: null, turns: null,
    };
    writeJson(f(m.id, '.json'), m);
    return m;
  });

  const prompt = kind === 'checkout_support'
    ? checkoutPrompt({ id: meta.id, thread: input.thread }, live)
    : prReviewPrompt({ id: meta.id, pr: input.pr, mode: input.mode }, live);
  fs.writeFileSync(f(meta.id, '.prompt.md'), prompt);
  writeJson(f(meta.id, '.settings.json'), jobSettings(live));

  const args = [...pre, '-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'auto',
    '--settings', f(meta.id, '.settings.json'), '--session-id', meta.session_id, '--name', `aj-${meta.id}`];
  const fds = [];
  try {
    fds.push(fs.openSync(f(meta.id, '.prompt.md'), 'r'), fs.openSync(f(meta.id, '.out.jsonl'), 'a'), fs.openSync(f(meta.id, '.err.log'), 'a'));
    const child = spawn(cmd, args, {
      cwd: process.env.AJ_JOB_CWD || site().job_cwd || ROOT, detached: true, windowsHide: true, stdio: fds,
      env: {
        ...process.env,
        ...site().job_env, // extra variables from the site settings
        CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: String(JOB_TIMEOUT_MS), // let background agents finish
        AJ_JOB_ID: meta.id, // marks the session as a job (see the check at the top of startJob)
      },
    });
    child.on('error', (e) => patch(meta.id, { status: 'failed', ended: now(), error: `could not start Claude: ${e.message}` }));
    child.unref();
    if (!child.pid) throw new Error('Claude did not start (no process id)');
    patch(meta.id, { pid: child.pid });
  } catch (e) {
    patch(meta.id, { status: 'failed', ended: now(), error: `could not start Claude: ${e.message}` });
    throw e;
  } finally {
    for (const fd of fds) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
  return view(refresh(meta.id));
}

function patch(id, changes) {
  withLock(f(id, '.lock'), () => {
    const m = readMeta(id);
    if (m) writeJson(f(id, '.json'), { ...m, ...changes });
  });
}

// ---------- follow ----------

// New complete lines of the output file since `offset`. Lines are only counted once they end with a newline.
function readNewEvents(id, offset) {
  const file = f(id, '.out.jsonl');
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return { events: [], offset }; }
  try {
    const size = fs.fstatSync(fd).size;
    const events = [];
    let pos = offset;
    while (pos < size) {
      const len = Math.min(size - pos, MAX_READ);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, pos);
      const lastNl = buf.lastIndexOf(10);
      if (lastNl < 0) {
        if (len < MAX_READ) break; // the line is not finished yet
        pos += len; // one giant line (a huge tool result): skip past it
        continue;
      }
      for (const line of buf.subarray(0, lastNl + 1).toString('utf8').split('\n')) {
        if (!line.trim()) continue;
        try { events.push(JSON.parse(line)); } catch { /* not JSON (should not happen) */ }
      }
      pos += lastNl + 1;
      if (events.length > 5000) break; // plenty for one check
    }
    return { events, offset: pos };
  } finally { fs.closeSync(fd); }
}

function describe(name, input = {}) {
  const pick = input.command || input.sql || input.query || input.pattern || input.file_path || input.description
    || input.skill || input.url || input.channel_id || input.issueIdOrKey || '';
  return String(pick).replace(/\s+/g, ' ').slice(0, 100);
}
const shortTool = (name) => (name.startsWith('mcp__') ? name.split('__').slice(1).join(' › ') : name);

function applyEvent(m, ev) {
  if (ev.type === 'system' && ev.subtype === 'init') {
    const tools = Array.isArray(ev.tools) ? ev.tools : [];
    const visible = tools.filter((t) => isDenied(t, m.live));
    m.init = { model: ev.model || null, tools_visible: tools.length,
      mcp_still_starting: (ev.mcp_servers || []).filter((s) => s.status === 'pending').map((s) => s.name) };
    if (visible.length) m.safety_stop = `blocked tools were visible in the session: ${visible.slice(0, 5).join(', ')}`;
    return;
  }
  if (ev.type === 'assistant') {
    for (const c of ev.message?.content || []) {
      if (c.type !== 'tool_use') continue;
      m.steps_total += 1;
      m.steps.push({ at: now(), sub: Boolean(ev.parent_tool_use_id), tool: shortTool(c.name), what: describe(c.name, c.input) });
      if (m.steps.length > 40) m.steps.splice(0, m.steps.length - 40);
      if (isDenied(c.name, m.live)) m.safety_stop = `the session called a blocked tool: ${c.name}`;
    }
    return;
  }
  if (ev.type === 'user') {
    for (const c of ev.message?.content || []) {
      if (c.type !== 'tool_result' || !c.is_error) continue;
      const text = typeof c.content === 'string' ? c.content : JSON.stringify(c.content);
      // Only Claude Code's own denial wording. A plain "word permission" match also caught a Slack read error
      // ("…your app may lack permission…") in the first live job, 5 Dec 2026. The final count comes from the
      // result event's permission_denials list (below), which is authoritative.
      if (/Permission to use .+ (has been|was) denied|requested permissions to use/i.test(text)) {
        m.blocked.push({ at: now(), text: text.slice(0, 200) });
        if (m.blocked.length > 20) m.blocked.shift();
      }
    }
    return;
  }
  if (ev.type === 'result') {
    m.status = ev.subtype === 'success' && !ev.is_error ? 'done' : 'failed';
    m.ended = now();
    m.cost_usd = ev.total_cost_usd ?? null;
    m.turns = ev.num_turns ?? null;
    m.result_text = String(ev.result || '').slice(0, 20000);
    if (Array.isArray(ev.permission_denials)) {
      m.permission_denials = ev.permission_denials.map((d) => ({ tool: shortTool(String(d.tool_name || '?')), what: describe(d.tool_name, d.tool_input) }));
    }
    const r = parseResultBlock(ev.result);
    if (r.ok) m.result = r.value; else m.result_error = r.error;
    if (m.status === 'failed') m.error = m.error || `the session ended with "${ev.subtype}"`;
  }
}

// Bring one job up to date from its output file. Returns the job (or null if there is none).
function refresh(id) {
  return withLock(f(id, '.lock'), () => {
    const m = readMeta(id);
    if (!m || m.status !== 'running') return m;
    const catchUp = () => { const r = readNewEvents(id, m.out_offset); for (const ev of r.events) applyEvent(m, ev); m.out_offset = r.offset; };
    catchUp();
    if (m.status === 'running' && m.pid && !pidAlive(m.pid)) {
      catchUp(); // the session may have written its last lines just before it exited
      if (m.status === 'running') {
        m.status = 'failed';
        m.ended = now();
        m.error = m.error || `the job session ended without a final result (see jobs/${id}.err.log)`;
      }
    }
    if (m.status === 'running' && Date.now() > Date.parse(m.timeout_at)) {
      killTree(m.pid);
      m.status = 'failed';
      m.ended = now();
      m.error = `timed out after ${Math.round(JOB_TIMEOUT_MS / 60000)} min`;
    }
    if (m.safety_stop && m.status !== 'stopped_safety') {
      killTree(m.pid);
      m.status = 'stopped_safety';
      m.ended = m.ended || now();
    }
    writeJson(f(id, '.json'), m);
    return m;
  });
}

const metaIds = () => {
  try { return fs.readdirSync(JOBS_DIR).filter((n) => META_FILE.test(n)).map((n) => n.slice(0, -5)); } catch { return []; }
};

function elapsed(m) {
  const s = Math.max(0, Math.round(((m.ended ? Date.parse(m.ended) : Date.now()) - Date.parse(m.created)) / 1000));
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

// What a tool call returns about a job.
function view(m, brief = false) {
  const last = m.steps[m.steps.length - 1];
  const step = (s) => `${s.sub ? '↳ ' : ''}${s.tool}${s.what ? `: ${s.what}` : ''}`;
  const out = {
    id: m.id,
    kind: m.kind,
    status: m.status,
    live_mode: m.live ? 'ON' : 'OFF',
    input: m.input.thread ? { thread_url: m.input.thread.url } : { pr: m.input.pr, mode: m.input.mode },
    started: m.created,
    elapsed: elapsed(m),
    current_step: m.status === 'running' && last ? step(last) : undefined,
    steps_total: m.steps_total,
  };
  if (brief) {
    out.headline = m.result?.verdict || m.result?.summary || m.error || undefined;
    return out;
  }
  return {
    ...out,
    recent_steps: m.steps.slice(-8).map(step),
    // Claude Code's own list once the job has finished; the live count from denial messages before that.
    blocked_attempts: m.permission_denials ? m.permission_denials.length : m.blocked.length,
    blocked_tools: m.permission_denials?.length ? m.permission_denials.map((d) => `${d.tool}${d.what ? `: ${d.what}` : ''}`) : undefined,
    safety_stop: m.safety_stop || undefined,
    result: m.result ?? undefined,
    result_text: m.result ? undefined : (m.result_text ? m.result_text.slice(-4000) : undefined),
    result_error: m.result_error || undefined,
    error: m.error || undefined,
    cost_usd: m.cost_usd ?? undefined,
    session_id: m.session_id,
  };
}

export async function getJob(idInput, waitSeconds = 0) {
  const id = checkJobId(idInput);
  const until = Date.now() + Math.min(Math.max(Number(waitSeconds) || 0, 0), 50) * 1000;
  for (;;) {
    const m = refresh(id);
    if (!m) throw new UserError(`No job ${id}.`);
    if (m.status !== 'running' || Date.now() >= until) return view(m);
    await sleep(1000);
  }
}

export function listJobs(limit = 10) {
  return metaIds()
    .map(refresh)
    .filter(Boolean)
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created))
    .slice(0, Math.min(Math.max(Number(limit) || 10, 1), 50))
    .map((m) => view(m, true));
}

export function cancelJob(idInput) {
  const id = checkJobId(idInput);
  const m = refresh(id);
  if (!m) throw new UserError(`No job ${id}.`);
  if (m.status !== 'running') return { ...view(m), note: `Job ${id} is already ${m.status}; nothing to stop.` };
  killTree(m.pid);
  patch(id, { status: 'cancelled', ended: now(), error: 'stopped with job_cancel' });
  return view(readMeta(id));
}

// While a server runs, check running jobs every 2 s so the safety watch reacts quickly even if nobody asks.
let monitor = null;
export function startMonitor() {
  if (monitor) return;
  monitor = setInterval(() => {
    for (const id of metaIds()) {
      try { const m = readMeta(id); if (m?.status === 'running') refresh(id); } catch (e) { process.stderr.write(`[agent-jobs] monitor ${id}: ${e.message}\n`); }
    }
  }, 2000);
  monitor.unref();
}
