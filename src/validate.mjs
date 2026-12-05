// validate.mjs — strict checks on every tool input.
//
// Rule: a tool never passes the caller's raw text on. Each input is parsed, checked against a narrow pattern, and
// rebuilt from the checked parts. That rebuilt value is the only thing that reaches a prompt, a command or a query.
// Which Slack workspace, channel and GitHub repos count as "ours" comes from the site settings (site.mjs).
import { site } from './site.mjs';

// An error the CALLER caused (bad input, limit reached). The server shows its message as a normal tool error.
export class UserError extends Error {}

// A support-channel thread link → { url, channel, message_ts, thread_ts }.
export function parseCheckoutThread(input) {
  const { slack } = site();
  let u;
  try { u = new URL(String(input ?? '').trim()); } catch { throw new UserError(`Not a link. Give a ${slack.support_channel_name} Slack thread link.`); }
  if (u.protocol !== 'https:' || !slack.hosts.includes(u.hostname)) {
    throw new UserError(`Only links from your Slack workspace are accepted (${slack.hosts[0]}).`);
  }
  const m = u.pathname.match(/^\/archives\/([A-Z0-9]+)\/p(\d{16})$/);
  if (!m) throw new UserError('Not a Slack message link. Expected …/archives/<channel>/p<16 digits>.');
  if (m[1] !== slack.support_channel) throw new UserError(`Only ${slack.support_channel_name} threads are accepted.`);
  const messageTs = `${m[2].slice(0, 10)}.${m[2].slice(10)}`;
  const threadTs = u.searchParams.get('thread_ts');
  if (threadTs !== null && !/^\d{10}\.\d{6}$/.test(threadTs)) throw new UserError('thread_ts in the link is malformed.');
  return {
    url: `https://${u.hostname}${u.pathname}${threadTs ? `?thread_ts=${threadTs}` : ''}`,
    channel: m[1],
    message_ts: messageTs,
    thread_ts: threadTs || messageTs,
  };
}

// "123", "#123" or a github.com/<org>/<repo>/pull/<n> link → { number, repo|null }.
// repo null = try the configured repos in order (the same order the review skill uses).
export function parsePr(input) {
  const { org, repos } = site().github;
  const s = String(input ?? '').trim().replace(/^#/, '');
  if (/^\d{1,6}$/.test(s)) return { number: Number(s), repo: null };
  let u;
  try { u = new URL(s); } catch { throw new UserError(`Give a PR number (123) or a github.com/${org}/<repo>/pull/<n> link.`); }
  const m = u.protocol === 'https:' && u.hostname === 'github.com'
    && u.pathname.match(/^\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/pull\/(\d{1,6})(?:\/[a-z]*)?\/?$/);
  if (!m || m[1] !== org) throw new UserError(`Only github.com/${org}/<repo>/pull/<n> links are accepted.`);
  if (!repos.includes(m[2])) throw new UserError(`Repo "${m[2]}" is not allowed. Allowed: ${repos.join(', ')}.`);
  return { number: Number(m[3]), repo: m[2] };
}

// A store code (2104), an admin store link (matched by store_db.link_pattern) or a domain / name word.
// → { code } or { text }. The text pattern has no quote, %, _ or space, so it is safe inside the LIKE query.
export function parseStoreQuery(input) {
  const raw = String(input ?? '').trim().toLowerCase();
  const link = site().store_db.link;
  const found = link && raw.match(link);
  if (found && /^\d{1,7}$/.test(found[1] || '')) return { code: Number(found[1]) };
  if (/^\d{1,7}$/.test(raw)) return { code: Number(raw) };
  const host = raw.replace(/^https?:\/\//, '').replace(/[/?#].*$/, '');
  if (/^[a-z0-9][a-z0-9.-]{1,99}$/.test(host)) return { text: host };
  throw new UserError('Give a store code (2104), an admin store link, or a domain like shop.example.com.');
}

// Job ids are also file names, so they are checked before any file is touched (no "../" tricks).
export const JOB_ID = /^(cs|pr)-\d{1,6}$/;
export function checkJobId(id) {
  const s = String(id ?? '').trim();
  if (!JOB_ID.test(s)) throw new UserError('A job id looks like cs-3 or pr-12.');
  return s;
}
