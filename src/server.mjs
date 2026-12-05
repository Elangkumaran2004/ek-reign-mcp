// server.mjs — the MCP server: 7 tools, written once, served by both doors (stdio.mjs and http.mjs).
//
// Each tool = a name, a description the calling AI reads to decide when to use it, an input schema (zod) that the
// SDK checks before the handler runs, hints about its behaviour (annotations), and a handler.
import * as z from 'zod';
import { McpServer } from '@modelcontextprotocol/server';
import { SERVER_NAME } from './paths.mjs';
import { site } from './site.mjs';
import { UserError, parseCheckoutThread, parsePr } from './validate.mjs';
import { cancelJob, getJob, listJobs, startJob } from './jobs.mjs';
import { prInfo, storeLookup } from './lookups.mjs';
import { switchState } from './switch.mjs';

const INSTRUCTIONS = [
  'agent-jobs MCP (learning sample): support-thread investigations and PR reviews, run as background Claude jobs.',
  'checkout_support_start and pr_review_start return a job id at once; follow the job with job_status',
  '(wait_seconds 50) until its status is no longer "running".',
  'Every job shows live_mode. OFF = observe only: nothing was drafted, posted or changed anywhere; the draft reply',
  'and the writes it skipped are in the result. Never tell the user a draft or Jira change happened when live_mode is OFF.',
  'There is no tool to change the LIVE switch; only the owner can, at the machine that runs this server.',
].join(' ');

const asText = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] });
const toolError = (message) => ({ content: [{ type: 'text', text: message }], isError: true });

// Turns thrown errors into tool errors. Caller mistakes (UserError) show their message; anything else is logged
// to stderr (never stdout: in stdio mode stdout IS the protocol channel) and shown without the stack.
function guarded(handler) {
  return async (args) => {
    try { return asText(await handler(args)); } catch (e) {
      if (e instanceof UserError) return toolError(e.message);
      process.stderr.write(`[${SERVER_NAME}] ${e?.stack || e}\n`);
      return toolError(`Internal error: ${e?.message || e}`);
    }
  };
}

const jobId = z.string().max(20).describe('Job id from a *_start tool, e.g. cs-3 or pr-12');

export function createServer() {
  const { slack, github, skills } = site();
  const prInput = z.union([z.string().max(200), z.number().int()])
    .describe(`PR number (123) or link github.com/${github.org}/<${github.repos.join('|')}>/pull/<n>`);
  const server = new McpServer({ name: SERVER_NAME, version: '0.1.0' }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });

  server.registerTool('checkout_support_start', {
    title: 'Start a support investigation',
    description: `Investigate one ${slack.support_channel_name} Slack thread with the ${skills.support} skill, in a hidden `
      + 'Claude session (3–15 minutes). Returns a job id at once; follow it with job_status. LIVE switch OFF = observe '
      + 'only: the draft reply comes back in the result and nothing is written to Slack or Jira.',
    inputSchema: z.object({
      thread_url: z.string().max(500).describe(`Link to the thread (parent or a reply) in ${slack.support_channel_name}`),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, guarded(async ({ thread_url }) => {
    const job = startJob('checkout_support', { thread: parseCheckoutThread(thread_url) });
    return { ...job, next: `Call job_status with id "${job.id}" and wait_seconds 50 until status is not "running".` };
  }));

  server.registerTool('store_lookup', {
    title: 'Look up a store',
    description: 'Find a store in the database (read-only) by store code, admin store link, domain or name word. '
      + 'Returns matching stores and, for a single live match, its settings with hints. Account ids are shown only as '
      + 'set/empty. Takes a few seconds.',
    inputSchema: z.object({ store: z.string().max(200).describe('Store code (2104), admin store link, or domain (shop.example.com)') }),
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, guarded(async ({ store }) => storeLookup(store)));

  server.registerTool('pr_review_start', {
    title: 'Start a PR review',
    description: `Review one PR with the ${skills.review} skill in a hidden Claude session (full: 5–20 min, lite: `
      + '2–8 min). Returns a job id at once; follow it with job_status. Review only: it never approves, comments or '
      + 'merges, in either LIVE mode.',
    inputSchema: z.object({
      pr: prInput,
      mode: z.enum(['full', 'lite']).default('full').describe('lite = one reviewer pass, for small PRs (≤150 lines, nothing sensitive)'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, guarded(async ({ pr, mode }) => {
    const job = startJob('pr_review', { pr: parsePr(pr), mode: mode || 'full' });
    return { ...job, next: `Call job_status with id "${job.id}" and wait_seconds 50 until status is not "running".` };
  }));

  server.registerTool('pr_info', {
    title: 'PR facts',
    description: 'Quick read-only facts about one PR: title, author, branch, size, files, CI results, approvals, '
      + 'ticket keys and a code-freeze warning. Takes a few seconds.',
    inputSchema: z.object({ pr: prInput }),
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, guarded(async ({ pr }) => prInfo(pr)));

  server.registerTool('job_status', {
    title: 'Job status',
    description: 'Status of one job: running / done / failed / cancelled / stopped_safety, the current step, and the '
      + 'result when finished. wait_seconds (max 50) waits for the job to finish before answering.',
    inputSchema: z.object({ id: jobId, wait_seconds: z.number().int().min(0).max(50).default(0) }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, guarded(async ({ id, wait_seconds }) => getJob(id, wait_seconds)));

  server.registerTool('jobs_list', {
    title: 'List jobs',
    description: 'The newest jobs with their status, plus the current LIVE switch position.',
    inputSchema: z.object({ limit: z.number().int().min(1).max(50).default(10) }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, guarded(async ({ limit }) => ({ live_switch: switchState().mode, jobs: listJobs(limit) })));

  server.registerTool('job_cancel', {
    title: 'Stop a job',
    description: 'Stop a running job and its hidden Claude session.',
    inputSchema: z.object({ id: jobId }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, guarded(async ({ id }) => cancelJob(id)));

  return server;
}
