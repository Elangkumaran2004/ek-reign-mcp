#!/usr/bin/env node
// http.mjs — the NETWORK door (Streamable HTTP), for sharing with teammates later.
//
// For now it only listens on 127.0.0.1 (this PC). Three guards run before any MCP message is read:
//   1. Host header must be localhost   (stops "DNS rebinding": a web page pretending to be localhost)
//   2. Origin header, if any, localhost (stops a browser page on another site from calling it)
//   3. Authorization: Bearer <token>    (the token lives in config/http-token; only people you give it to can call)
//
// Sharing beyond this PC is NOT just changing 127.0.0.1: the job tools run with your own Slack, Jira, GitHub and
// database access, so anyone holding the token would act through your accounts. That needs its own design first.
//
//   node src/http.mjs                 start on 127.0.0.1:8790 (AJ_PORT to change)
//   node src/http.mjs --show-token    print the token (to copy into a client config)
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createHttpServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { localhostHostValidation, localhostOriginValidation, NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { CONFIG_DIR } from './paths.mjs';
import { ensureDir } from './fsutil.mjs';
import { createServer } from './server.mjs';
import { startMonitor } from './jobs.mjs';

const HOST = '127.0.0.1';
const PORT = Number(process.env.AJ_PORT || 8790);
const TOKEN_FILE = path.join(CONFIG_DIR, 'http-token');

function loadToken() {
  ensureDir(CONFIG_DIR);
  if (!fs.existsSync(TOKEN_FILE)) {
    try { fs.writeFileSync(TOKEN_FILE, randomBytes(32).toString('hex'), { flag: 'wx' }); } catch { /* made by another start */ }
  }
  const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  if (t.length < 32) throw new Error(`${TOKEN_FILE} is too short; delete it to get a new token`);
  return t;
}

// Compare hashes, not the strings: equal length, and the time taken does not reveal how much of a guess was right.
const digest = (s) => createHash('sha256').update(String(s)).digest();
function tokenOk(header, token) {
  const m = /^Bearer\s+(\S+)$/i.exec(header || '');
  return Boolean(m) && timingSafeEqual(digest(m[1]), digest(token));
}

const token = loadToken();
if (process.argv.includes('--show-token')) { console.log(token); process.exit(0); }

const validateHost = localhostHostValidation();
const validateOrigin = localhostOriginValidation();

startMonitor();
createHttpServer(async (req, res) => {
  if (!validateHost(req, res) || !validateOrigin(req, res)) return; // the guards already answered 403
  if (new URL(req.url, 'http://localhost').pathname !== '/mcp') { res.writeHead(404).end('not found'); return; }
  if (!tokenOk(req.headers.authorization, token)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end('unauthorized');
    return;
  }
  // Stateless: a fresh server + transport per request. Simple, and any request can be served by any process.
  const server = createServer();
  const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res);
  } catch (e) {
    process.stderr.write(`[agent-jobs http] ${e?.stack || e}\n`);
    if (!res.headersSent) res.writeHead(500).end('internal error');
  }
}).listen(PORT, HOST, () => {
  console.log(`agent-jobs MCP (HTTP) on http://${HOST}:${PORT}/mcp — token in ${TOKEN_FILE} (node src/http.mjs --show-token)`);
});
