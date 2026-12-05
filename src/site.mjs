// site.mjs — everything that belongs to one workspace (Slack, GitHub, database, skills), in one file.
//
// The code holds no workspace values. They come from config/site.json, which is git-ignored, so a real workspace never
// ends up in the repository. Without that file the server uses site.example.json (made-up values), which is also what
// the tests run against. AJ_SITE_FILE points to another file.
//
// The file is checked when it is read: some of its values become SQL column names or URL patterns, so a wrong value
// stops the server with a clear message instead of reaching a query.
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, ROOT } from './paths.mjs';

export const EXAMPLE_FILE = path.join(ROOT, 'site.example.json');

const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/; // a plain table or column name
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function check(s, file) {
  const bad = (what) => { throw new Error(`Site settings ${file}: ${what}`); };
  const str = (v, re, what) => { if (typeof v !== 'string' || !re.test(v)) bad(what); };
  const list = (v, re, what, { empty = false } = {}) => {
    if (!Array.isArray(v) || (!empty && !v.length) || !v.every((x) => typeof x === 'string' && re.test(x))) bad(what);
  };

  list(s.slack?.hosts, /^[a-z0-9.-]{1,253}$/, 'slack.hosts must list Slack host names');
  str(s.slack?.support_channel, /^[A-Z0-9]{6,20}$/, 'slack.support_channel must be a channel id like C0123ABCDEF');
  str(s.slack?.support_channel_name, /^.{1,40}$/, 'slack.support_channel_name is missing');
  str(s.github?.org, /^[A-Za-z0-9-]{1,39}$/, 'github.org is missing');
  list(s.github?.repos, /^[A-Za-z0-9._-]{1,100}$/, 'github.repos must list repo names');
  str(s.ticket_prefix, /^[A-Z][A-Z0-9]{1,9}$/, 'ticket_prefix must look like PROJ');
  str(s.skills?.support, /^[A-Za-z0-9:_-]{1,64}$/, 'skills.support is missing');
  str(s.skills?.review, /^[A-Za-z0-9:_-]{1,64}$/, 'skills.review is missing');
  if (s.job_cwd != null && typeof s.job_cwd !== 'string') bad('job_cwd must be a folder path or null');
  if (s.job_env != null && (typeof s.job_env !== 'object' || Object.values(s.job_env).some((v) => typeof v !== 'string'))) {
    bad('job_env values must be strings');
  }
  if (s.extra_deny != null) list(s.extra_deny, /^\S.{0,199}$/, 'extra_deny must list deny rules', { empty: true });
  if (s.freezes != null && !(Array.isArray(s.freezes) && s.freezes.every((w) => DATE.test(w?.from) && DATE.test(w?.to)))) {
    bad('freezes need from and to dates (YYYY-MM-DD)');
  }

  const db = s.store_db;
  if (!db || typeof db !== 'object') bad('store_db is missing');
  str(db.server, /^[A-Za-z0-9._-]{1,64}$/, 'store_db.server must name the read-only database MCP server');
  for (const k of ['table', 'key', 'deleted']) str(db[k], IDENT, `store_db.${k} must be a plain table/column name`);
  for (const k of ['search', 'list', 'detail']) list(db[k], IDENT, `store_db.${k} must list plain column names`);
  list(db.masked, IDENT, 'store_db.masked must list plain column names', { empty: true });
  let link = null;
  if (db.link_pattern != null) {
    try { link = new RegExp(db.link_pattern); } catch { bad('store_db.link_pattern is not a valid pattern'); }
  }
  if (!Array.isArray(db.hints) || !db.hints.every((h) => typeof h?.text === 'string' && (h.when || h.when_set))) {
    bad('each store_db.hints entry needs text, and when or when_set');
  }

  return {
    file,
    slack: s.slack,
    github: s.github,
    ticket_prefix: s.ticket_prefix,
    skills: s.skills,
    job_cwd: s.job_cwd || null,
    job_env: s.job_env || {},
    extra_deny: s.extra_deny || [],
    freezes: s.freezes || [],
    store_db: { ...db, link },
  };
}

// Read and check one settings file.
export function loadSite(file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`Cannot read site settings ${file}: ${e.message}`); }
  return check(raw, file);
}

function siteFile() {
  if (process.env.AJ_SITE_FILE) return path.resolve(process.env.AJ_SITE_FILE);
  const local = path.join(CONFIG_DIR, 'site.json');
  return fs.existsSync(local) ? local : EXAMPLE_FILE;
}

let cached = null;
// The settings in use, read once on first use.
export function site() {
  if (!cached) cached = loadSite(siteFile());
  return cached;
}
