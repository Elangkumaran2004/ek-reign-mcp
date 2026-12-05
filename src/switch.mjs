#!/usr/bin/env node
// switch.mjs — the LIVE switch.
//
//   OFF (default) : investigations read real data, but the job session can write NOTHING anywhere.
//                   The draft reply and the Jira changes it would have made come back in the job result.
//   ON            : the skills' normal outward steps are allowed — the support skill leaves its Slack DRAFT
//                   (never a post) and claims its Jira ticket. Posting to Slack, GitHub writes, file edits and
//                   WhatsApp stay blocked even when ON (see safety.mjs).
//
// Only a person at this PC can flip it, from the command line. There is deliberately NO MCP tool for it:
// an AI calling the tools can never turn its own safety switch on.
//
//   node src/switch.mjs status
//   node src/switch.mjs off
//   node src/switch.mjs on --confirm
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONFIG_DIR } from './paths.mjs';
import { ensureDir, readJson, writeJson } from './fsutil.mjs';

const FILE = path.join(CONFIG_DIR, 'live.json');

// A missing or broken file counts as OFF: the safe side.
export const isLive = () => readJson(FILE, null)?.live === true;

export function switchState() {
  const s = readJson(FILE, null);
  return { live: s?.live === true, mode: s?.live === true ? 'ON' : 'OFF', changed_at: s?.changed_at || null };
}

export function setLive(on) {
  ensureDir(CONFIG_DIR);
  writeJson(FILE, { live: on === true, changed_at: new Date().toISOString() });
  return switchState();
}

function main() {
  const cmd = process.argv[2] || 'status';
  if (cmd === 'status') { console.log(JSON.stringify(switchState())); return; }
  if (cmd === 'off') { console.log(`LIVE switch OFF: jobs observe only. ${JSON.stringify(setLive(false))}`); return; }
  if (cmd === 'on') {
    if (!process.argv.includes('--confirm')) {
      console.log([
        'Turning the LIVE switch ON lets NEW jobs:',
        '  - leave a Slack DRAFT reply (and a reaction) in the support thread',
        '  - claim the thread\'s Jira ticket (assign, epic, In Progress, comment)',
        'Still blocked when ON: posting to Slack, GitHub writes, file edits, WhatsApp.',
        'Jobs already running keep the mode they started with.',
        'Run again with --confirm to turn it ON.',
      ].join('\n'));
      process.exitCode = 2;
      return;
    }
    console.log(`LIVE switch ON. ${JSON.stringify(setLive(true))}`);
    return;
  }
  console.log('usage: node src/switch.mjs status | off | on --confirm');
  process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main();
