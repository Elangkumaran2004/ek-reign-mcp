#!/usr/bin/env node
// Stand-in for claude.exe in tests. Reads the job prompt from stdin and prints stream-json events like the real CLI.
// FAKE_MODE: ok (default) | visible-write | denied-call | crash | hang
const mode = process.env.FAKE_MODE || 'ok';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);

let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
const id = (prompt.match(/MCP job (\S+)\./) || [])[1] || '?';
const live = /LIVE SWITCH: ON/.test(prompt);
const args = process.argv.slice(2);
const settings = args.includes('--settings') ? args[args.indexOf('--settings') + 1] : null;

const tools = ['Read', 'Bash', 'mcp__claude_ai_Slack__slack_read_thread'];
if (mode === 'visible-write') tools.push('mcp__claude_ai_Slack__slack_send_message_draft');
out({ type: 'system', subtype: 'init', model: 'fake-model', tools, mcp_servers: [{ name: 'datadog', status: 'pending' }] });
await sleep(100);
const first = mode === 'denied-call' ? 'mcp__claude_ai_Slack__slack_send_message_draft' : 'mcp__claude_ai_Slack__slack_read_thread';
out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: first, input: { channel_id: 'C0123ABCDEF' } }] } });
out({ type: 'assistant', parent_tool_use_id: 'a1', message: { content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'gh pr merge 1' } }] } });
// A real Slack read error seen in the first live job: mentions "permission" but is NOT a denial.
out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'execution_failed: channel_not_found. The channel could not be found, or your app may lack permission to access it.' }] } });
out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', is_error: true, content: 'Permission to use Bash with command gh pr merge 1 has been denied.' }] } });

if (['hang', 'denied-call', 'visible-write'].includes(mode)) await sleep(10 * 60 * 1000); // wait to be stopped
if (mode === 'crash') process.exit(3);

await sleep(Number(process.env.FAKE_DELAY_MS || 300));
const result = { summary: `fake ${id}`, live, settings: settings ? 'given' : 'missing' };
if (id.startsWith('pr')) result.verdict = 'APPROVE';
out({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01, num_turns: 3,
  permission_denials: [{ tool_name: 'Bash', tool_use_id: 't2', tool_input: { command: 'gh pr merge 1' } }],
  result: `Finished.\n\n\`\`\`job-result\n${JSON.stringify(result)}\n\`\`\`` });
