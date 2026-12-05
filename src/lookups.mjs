// lookups.mjs — the two quick tools. Plain code, no AI inside: answers in seconds and costs no Claude usage.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';
import { CLAUDE_JSON } from './paths.mjs';
import { readJson } from './fsutil.mjs';
import { site } from './site.mjs';
import { UserError, parsePr, parseStoreQuery } from './validate.mjs';

const run = promisify(execFile);
const withTimeout = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new UserError(msg)), ms).unref())]);

// =====================================================================================================
// store_lookup
//
// This server is itself an MCP CLIENT here: it starts your existing read-only database MCP server (store_db.server
// in the site settings) and calls its mysql_query tool. So this server never holds a database password of its own:
// the launch entry (program + settings) is read from Claude Code's config at call time, handed to the child
// process, and never printed or stored. Writes are forced off on top of the server's own read-only login.
// Table and column names come from the site settings, which site.mjs checked to be plain names.
// =====================================================================================================
let db = null;
let idleTimer = null;

async function dbClient() {
  if (db) return db;
  const server = process.env.AJ_DB_SERVER || site().store_db.server;
  const entry = readJson(CLAUDE_JSON, {})?.mcpServers?.[server];
  if (!entry?.command) throw new UserError(`The ${server} server is not set up in Claude Code, so store_lookup cannot run.`);
  const transport = new StdioClientTransport({
    command: entry.command,
    args: entry.args || [],
    env: { ...getDefaultEnvironment(), ...(entry.env || {}),
      ALLOW_INSERT_OPERATION: 'false', ALLOW_UPDATE_OPERATION: 'false', ALLOW_DELETE_OPERATION: 'false' },
    stderr: 'ignore',
  });
  const client = new Client({ name: 'agent-jobs-store-lookup', version: '0.1.0' });
  await withTimeout(client.connect(transport), 30000, 'The database server did not start within 30 s. Is its network (VPN) connected?');
  db = client;
  return db;
}

function closeDbSoon() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { const c = db; db = null; c?.close().catch(() => {}); }, 60000);
  idleTimer.unref();
}

async function query(sql) {
  try {
    const client = await dbClient();
    const r = await withTimeout(client.callTool({ name: 'mysql_query', arguments: { sql } }), 30000, 'The database query took longer than 30 s.');
    const texts = (r.content || []).filter((c) => c.type === 'text').map((c) => c.text);
    if (r.isError) throw new UserError(`Database error: ${texts.join(' ').slice(0, 300)}`);
    return parseRows(texts);
  } catch (e) {
    const c = db; db = null; c?.close().catch(() => {}); // start fresh next time
    throw e;
  } finally { closeDbSoon(); }
}

// The mysql server answers with TWO text parts: the rows as JSON, then "Query execution time: 237.59 ms".
// Take the first part that is a JSON list of rows.
export function parseRows(texts) {
  const parts = Array.isArray(texts) ? texts : [texts];
  for (const t of parts) {
    let v;
    try { v = JSON.parse(t); } catch { continue; }
    if (Array.isArray(v)) return v;
    if (Array.isArray(v?.rows)) return v.rows;
  }
  throw new UserError(`Unexpected database answer: ${String(parts[0] ?? '').slice(0, 200)}`);
}

// Two queries: one store's settings by its key, or up to 10 stores whose search columns contain the text.
export function storeSql(q) {
  const s = site().store_db;
  if (q.code !== undefined) {
    if (!Number.isInteger(q.code)) throw new UserError('bad store code');
    return `SELECT ${s.detail.join(', ')} FROM ${s.table} WHERE ${s.key} = ${q.code} LIMIT 1`;
  }
  // Checked again here, right before it goes into the SQL: only a-z 0-9 . - can reach the quotes.
  if (!/^[a-z0-9][a-z0-9.-]{1,99}$/.test(q.text || '')) throw new UserError('bad store text');
  const like = `'%${q.text}%'`;
  return `SELECT ${s.list.join(', ')} FROM ${s.table} WHERE ${s.search.map((c) => `${c} LIKE ${like}`).join(' OR ')} `
    + `ORDER BY ${s.deleted} ASC, ${s.key} DESC LIMIT 10`;
}

// Account and vault ids (store_db.masked) are shown only as "set" / "empty": enough to read the config, nothing worth leaking.
const isSet = (v) => v !== null && v !== undefined && String(v).trim() !== '';
function mask(row) {
  const { masked } = site().store_db;
  const out = {};
  for (const [k, v] of Object.entries(row)) out[k] = masked.includes(k) ? (isSet(v) ? 'set' : 'empty') : v;
  return out;
}

// A hint applies when every `when` column equals its value and, with when_set, at least one listed column is set.
const same = (actual, wanted) => (typeof wanted === 'number' ? Number(actual) === wanted : String(actual) === String(wanted));
const applies = (h, row) => Object.entries(h.when || {}).every(([k, v]) => same(row[k], v))
  && (!h.when_set || h.when_set.some((k) => isSet(row[k])));

export function describeStore(row) {
  const config = mask(row);
  // {column} in a hint is filled from the MASKED values, so a hint can never print a hidden id.
  const hints = site().store_db.hints.filter((h) => applies(h, row))
    .map((h) => h.text.replace(/\{([A-Za-z0-9_]+)\}/g, (_, k) => String(config[k] ?? '')));
  return { config, hints };
}

export async function storeLookup(input) {
  const s = site().store_db;
  const q = parseStoreQuery(input);
  if (q.code !== undefined) {
    const rows = await query(storeSql(q));
    return rows.length ? { query: String(q.code), found: 1, store: describeStore(rows[0]) } : { query: String(q.code), found: 0 };
  }
  const rows = await query(storeSql(q));
  const deleted = (r) => Number(r[s.deleted]) === 1;
  const out = { query: q.text, found: rows.length, matches: rows.map((r) => ({ ...mask(r), [s.deleted]: deleted(r) })) };
  const live = rows.filter((r) => !deleted(r));
  if (live.length === 1) {
    const cfg = await query(storeSql({ code: Number(live[0][s.key]) }));
    if (cfg.length) out.store = describeStore(cfg[0]);
  } else if (live.length > 1) {
    out.note = 'Several live stores match. Call store_lookup again with the store code to see its settings.';
  }
  return out;
}

// =====================================================================================================
// pr_info — read-only `gh pr view` with your own GitHub login.
// =====================================================================================================
const GH_FIELDS = 'number,url,title,author,state,isDraft,headRefName,headRefOid,baseRefName,reviewDecision,mergeStateStatus,'
  + 'additions,deletions,changedFiles,files,statusCheckRollup,latestReviews,createdAt,updatedAt';

function gh(args) {
  const fake = process.env.AJ_FAKE_GH; // tests
  return run(fake ? process.execPath : 'gh', fake ? [fake, ...args] : args, { timeout: 30000, maxBuffer: 20 * 1024 * 1024, windowsHide: true });
}

export function summarizePr(repo, p, today = new Date()) {
  const { freezes, ticket_prefix: prefix } = site();
  const checks = p.statusCheckRollup || [];
  const st = (c) => String(c.conclusion || c.state || c.status || '').toUpperCase();
  const name = (c) => c.name || c.context || '?';
  const failed = checks.filter((c) => ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(st(c)));
  const passed = checks.filter((c) => ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(st(c)));
  const pending = checks.filter((c) => !failed.includes(c) && !passed.includes(c));
  const reviews = p.latestReviews || [];
  const by = (state) => reviews.filter((r) => r.state === state).map((r) => r.author?.login).filter(Boolean);
  const tickets = [...new Set(`${p.title || ''} ${p.headRefName || ''}`.toUpperCase().match(new RegExp(`${prefix}-\\d+`, 'g')) || [])];
  const day = today.toLocaleDateString('en-CA');
  const freeze = freezes.find((w) => day >= w.from && day <= w.to);
  const files = p.files || [];
  return {
    repo, number: p.number, url: p.url, title: p.title, author: p.author?.login,
    state: p.state, draft: p.isDraft, branch: p.headRefName, base: p.baseRefName, head_sha: p.headRefOid,
    review_decision: p.reviewDecision || null, merge_state: p.mergeStateStatus || null,
    size: { files: p.changedFiles, additions: p.additions, deletions: p.deletions },
    ci: { passed: passed.length, failed: failed.length, pending: pending.length, failing: failed.map(name).slice(0, 10) },
    approvals: by('APPROVED'), changes_requested: by('CHANGES_REQUESTED'),
    tickets,
    files: files.slice(0, 60).map((x) => ({ path: x.path, add: x.additions, del: x.deletions })),
    files_not_shown: Math.max(0, files.length - 60),
    freeze: freeze ? `Code freeze ${freeze.from} → ${freeze.to}: no merging or approving PRs on frozen paths.` : null,
    created: p.createdAt, updated: p.updatedAt,
  };
}

export async function prInfo(input) {
  const { org, repos: allowed } = site().github;
  const pr = parsePr(input);
  const repos = pr.repo ? [pr.repo] : allowed;
  for (const repo of repos) {
    try {
      const { stdout } = await gh(['pr', 'view', String(pr.number), '--repo', `${org}/${repo}`, '--json', GH_FIELDS]);
      return summarizePr(repo, JSON.parse(stdout));
    } catch (e) {
      const msg = String(e.stderr || e.message || e);
      if (!/could not resolve|not found|no pull requests? found/i.test(msg)) throw new UserError(`gh failed: ${msg.trim().slice(0, 300)}`);
    }
  }
  throw new UserError(`PR #${pr.number} was not found in ${repos.join(' or ')}.`);
}
