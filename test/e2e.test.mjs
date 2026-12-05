// End to end through real MCP clients: the stdio door and the HTTP door, with the fake claude.exe behind them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';

const ROOT = path.resolve(import.meta.dirname, '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-e2e-'));
const env = { ...getDefaultEnvironment(), AJ_HOME: home, AJ_JOB_CWD: home, AJ_SITE_FILE: path.join(ROOT, 'site.example.json'),
  AJ_FAKE_CLAUDE: path.join(ROOT, 'test/fakes/fake-claude.mjs'), AJ_FAKE_GH: path.join(ROOT, 'test/fakes/fake-gh.mjs') };
const TOOLS = ['checkout_support_start', 'job_cancel', 'job_status', 'jobs_list', 'pr_info', 'pr_review_start', 'store_lookup'];
const json = (r) => JSON.parse(r.content[0].text);
const LINK = 'https://example-team.slack.com/archives/C0123ABCDEF/p1764800000123456';

test('stdio door: tools, refusals, a job from start to result', async () => {
  const client = new Client({ name: 'e2e', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'src/stdio.mjs')], env, stderr: 'ignore' }));
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), TOOLS);
    assert.ok(!tools.some((t) => /switch|live/i.test(t.name)), 'no tool can change the LIVE switch');
    assert.equal(tools.find((t) => t.name === 'store_lookup').annotations.readOnlyHint, true);

    const bad = await client.callTool({ name: 'pr_review_start', arguments: { pr: 'https://github.com/someone/else/pull/1' } });
    assert.equal(bad.isError, true);
    const badSchema = await client.callTool({ name: 'job_status', arguments: { id: 'cs-1', wait_seconds: 999 } });
    assert.equal(badSchema.isError, true, 'the input schema caps wait_seconds');

    const start = json(await client.callTool({ name: 'checkout_support_start', arguments: { thread_url: LINK } }));
    assert.equal(start.id, 'cs-1');
    assert.equal(start.live_mode, 'OFF');
    assert.match(start.next, /job_status/);
    const done = json(await client.callTool({ name: 'job_status', arguments: { id: 'cs-1', wait_seconds: 20 } }));
    assert.equal(done.status, 'done');
    assert.equal(done.result.summary, 'fake cs-1');

    const pr = json(await client.callTool({ name: 'pr_info', arguments: { pr: 101 } }));
    assert.equal(pr.repo, 'backend');
    const list = json(await client.callTool({ name: 'jobs_list', arguments: {} }));
    assert.equal(list.live_switch, 'OFF');
    assert.equal(list.jobs[0].id, 'cs-1');
  } finally { await client.close(); }
});

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const raw = (port, headers) => new Promise((res, rej) => {
  const req = http.request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
    (r) => { r.resume(); r.on('end', () => res(r.statusCode)); });
  req.on('error', rej);
  req.end('{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
});

test('http door: host guard, token guard, then a real client', async () => {
  const port = await freePort();
  const token = 'a'.repeat(64);
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'http-token'), token);
  const srv = spawn(process.execPath, [path.join(ROOT, 'src/http.mjs')], { env: { ...env, AJ_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((res, rej) => {
      srv.stdout.on('data', (d) => { if (String(d).includes('agent-jobs MCP (HTTP)')) res(); });
      srv.on('exit', (c) => rej(new Error(`http server exited ${c}`)));
      setTimeout(() => rej(new Error('http server did not start')), 10000).unref();
    });
    assert.equal(await raw(port, {}), 401, 'no token');
    assert.equal(await raw(port, { authorization: `Bearer ${'b'.repeat(64)}` }), 401, 'wrong token');
    assert.equal(await raw(port, { authorization: `Bearer ${token}`, host: 'evil.example.com' }), 403, 'foreign Host header');
    assert.equal(await raw(port, { authorization: `Bearer ${token}`, host: `127.0.0.1:${port}`, origin: 'https://evil.example.com' }), 403, 'foreign Origin');

    const client = new Client({ name: 'e2e-http', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`),
      { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    try {
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((t) => t.name).sort(), TOOLS);
      const list = json(await client.callTool({ name: 'jobs_list', arguments: { limit: 5 } }));
      assert.equal(list.live_switch, 'OFF');
    } finally { await client.close(); }
  } finally { srv.kill(); }
});
