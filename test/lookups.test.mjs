import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

process.env.AJ_SITE_FILE = path.resolve(import.meta.dirname, '../site.example.json');
process.env.AJ_FAKE_GH = path.resolve(import.meta.dirname, 'fakes/fake-gh.mjs');
const { describeStore, parseRows, prInfo, storeSql, summarizePr } = await import('../src/lookups.mjs');
const { UserError } = await import('../src/validate.mjs');

test('store SQL: by code and by text, nothing else gets in', () => {
  assert.match(storeSql({ code: 2104 }), /FROM stores WHERE code = 2104 LIMIT 1$/);
  const s = storeSql({ text: 'shop.example.com' });
  assert.match(s, /domain LIKE '%shop\.example\.com%' OR checkout_url LIKE/);
  assert.match(s, /ORDER BY is_deleted ASC, code DESC LIMIT 10$/);
  assert.throws(() => storeSql({ text: "x' OR '1'='1" }), UserError);
  assert.throws(() => storeSql({ code: '1; DROP TABLE x' }), UserError);
});

test('store config: ids masked, hints from the site settings, a hint never prints a hidden id', () => {
  const { config, hints } = describeStore({ code: 1, sales_blocked: 1, payments_enabled: 1, payments_live_mode: 0,
    payment_provider: 'acme-pay', merchant_id: 'MERCHANT123', vault_id: null, is_deleted: 0 });
  assert.equal(config.merchant_id, 'set');
  assert.equal(config.vault_id, 'empty');
  assert.ok(!JSON.stringify({ config, hints }).includes('MERCHANT123'));
  assert.ok(hints.some((h) => /switched off/.test(h)));
  assert.ok(hints.some((h) => /SANDBOX/.test(h)));
  assert.ok(hints.includes('Payment provider: acme-pay.'));
  assert.ok(hints.includes('A merchant account is linked (merchant_id: set).'));
  assert.ok(!hints.some((h) => /DELETED/.test(h)));
});

test('database answer parsing', () => {
  assert.deepEqual(parseRows('[{"code":1}]'), [{ code: 1 }]);
  // The real server's shape: rows JSON + a timing line, as two text parts.
  assert.deepEqual(parseRows(['[\n  {\n    "code": 1561\n  }\n]', 'Query execution time: 237.59 ms']), [{ code: 1561 }]);
  assert.deepEqual(parseRows(['Query execution time: 1 ms', '[]']), []);
  assert.throws(() => parseRows('Error: boom'), UserError);
  assert.throws(() => parseRows(['Error: boom', 'Query execution time: 1 ms']), UserError);
});

test('pr summary: CI, reviews, tickets, freeze', () => {
  const p = { number: 1, title: 'PROJ-1 x', headRefName: 'feature/proj-2-y', files: [],
    statusCheckRollup: [{ name: 'a', conclusion: 'SUCCESS' }, { name: 'b', conclusion: 'FAILURE' }, { name: 'c', status: 'QUEUED' }],
    latestReviews: [{ author: { login: 'r1' }, state: 'APPROVED' }] };
  const inFreeze = summarizePr('backend', p, new Date(2026, 11, 25));
  assert.deepEqual(inFreeze.ci, { passed: 1, failed: 1, pending: 1, failing: ['b'] });
  assert.deepEqual(inFreeze.approvals, ['r1']);
  assert.deepEqual(inFreeze.tickets, ['PROJ-1', 'PROJ-2']);
  assert.match(inFreeze.freeze, /2026-12-21/);
  assert.equal(summarizePr('backend', p, new Date(2026, 11, 10)).freeze, null);
});

test('pr_info with the fake gh: repo fallback, not found, auth error', async () => {
  const a = await prInfo('101');
  assert.equal(a.repo, 'backend');
  assert.deepEqual(a.ci, { passed: 1, failed: 1, pending: 2, failing: ['test'] });
  assert.deepEqual(a.changes_requested, ['rev2']);
  assert.deepEqual(a.tickets, ['PROJ-101']);
  const b = await prInfo('#202');
  assert.equal(b.repo, 'frontend', 'falls back to the second repo');
  await assert.rejects(() => prInfo('999'), /not found in backend or frontend/);
  await assert.rejects(() => prInfo('https://github.com/example-org/backend/pull/202'), /not found in backend\.$/);
  await assert.rejects(() => prInfo('401'), /gh failed: HTTP 401/);
});
