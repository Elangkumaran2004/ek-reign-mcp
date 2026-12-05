import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

process.env.AJ_SITE_FILE = path.resolve(import.meta.dirname, '../site.example.json');
const { UserError, checkJobId, parseCheckoutThread, parsePr, parseStoreQuery } = await import('../src/validate.mjs');

const GOOD = 'https://example-team.slack.com/archives/C0123ABCDEF/p1764800000123456';

test('support thread: accepts parent and reply links, rebuilds the url', () => {
  assert.deepEqual(parseCheckoutThread(GOOD), {
    url: GOOD, channel: 'C0123ABCDEF', message_ts: '1764800000.123456', thread_ts: '1764800000.123456',
  });
  const reply = parseCheckoutThread(`${GOOD}?thread_ts=1764799999.000100&cid=C0123ABCDEF`);
  assert.equal(reply.thread_ts, '1764799999.000100');
  assert.equal(reply.url, `${GOOD}?thread_ts=1764799999.000100`); // extra parameters dropped
  assert.ok(parseCheckoutThread('https://example-team.enterprise.slack.com/archives/C0123ABCDEF/p1764800000123456'));
});

test('support thread: refuses everything else', () => {
  for (const bad of [
    '', 'not a link', 'http://example-team.slack.com/archives/C0123ABCDEF/p1764800000123456',
    'https://evil.example.com/archives/C0123ABCDEF/p1764800000123456',
    'https://example-team.slack.com/archives/C0OTHER123/p1764800000123456',
    'https://example-team.slack.com/archives/C0123ABCDEF/p123',
    `${GOOD}?thread_ts=1;rm -rf`,
    `${GOOD}/../../x`,
  ]) assert.throws(() => parseCheckoutThread(bad), UserError, bad);
});

test('pr input: numbers and allowed links only', () => {
  assert.deepEqual(parsePr('4321'), { number: 4321, repo: null });
  assert.deepEqual(parsePr('#4321'), { number: 4321, repo: null });
  assert.deepEqual(parsePr(4321), { number: 4321, repo: null });
  assert.deepEqual(parsePr('https://github.com/example-org/backend/pull/4321/files'), { number: 4321, repo: 'backend' });
  for (const bad of ['', 'abc', '1234567', 'https://github.com/other-org/backend/pull/1',
    'https://github.com/example-org/secret-repo/pull/1', 'https://gitlab.com/example-org/backend/pull/1',
    '4321; gh pr merge 1']) assert.throws(() => parsePr(bad), UserError, bad);
});

test('store query: code, admin link, domain; injection refused', () => {
  assert.deepEqual(parseStoreQuery('2104'), { code: 2104 });
  assert.deepEqual(parseStoreQuery('https://admin.example.com/stores/2104?tab=1'), { code: 2104 });
  assert.deepEqual(parseStoreQuery('https://Shop.Example.com/checkout?x=1'), { text: 'shop.example.com' });
  assert.deepEqual(parseStoreQuery('fresh-deals'), { text: 'fresh-deals' });
  for (const bad of ["x' OR 1=1 --", 'a%b', 'a_b', 'a b', '"', '', '.'.repeat(120)]) {
    assert.throws(() => parseStoreQuery(bad), UserError, bad);
  }
});

test('job ids: strict pattern (they are file names)', () => {
  assert.equal(checkJobId(' cs-3 '), 'cs-3');
  for (const bad of ['../cs-1', 'cs-1/../../x', 'xx-1', 'cs-', 'cs-1234567', '']) assert.throws(() => checkJobId(bad), UserError, bad);
});
