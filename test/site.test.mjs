// The site settings: the example file is valid, and values that would reach SQL or a pattern are checked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EXAMPLE_FILE, loadSite } from '../src/site.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-site-'));
const example = JSON.parse(fs.readFileSync(EXAMPLE_FILE, 'utf8'));
const withChange = (change) => {
  const s = structuredClone(example);
  change(s);
  const file = path.join(dir, `site-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(file, JSON.stringify(s));
  return file;
};

test('the example settings load', () => {
  const s = loadSite(EXAMPLE_FILE);
  assert.equal(s.github.org, 'example-org');
  assert.ok(s.store_db.link instanceof RegExp);
});

test('names that go into SQL must be plain names', () => {
  assert.throws(() => loadSite(withChange((s) => { s.store_db.table = 'stores; DROP TABLE x'; })), /store_db\.table/);
  assert.throws(() => loadSite(withChange((s) => { s.store_db.detail.push('a, (SELECT 1)'); })), /store_db\.detail/);
  assert.throws(() => loadSite(withChange((s) => { s.store_db.search = []; })), /store_db\.search/);
});

test('other values are checked too', () => {
  assert.throws(() => loadSite(withChange((s) => { s.slack.support_channel = 'general'; })), /support_channel/);
  assert.throws(() => loadSite(withChange((s) => { s.ticket_prefix = 'x|y'; })), /ticket_prefix/);
  assert.throws(() => loadSite(withChange((s) => { s.store_db.link_pattern = '(('; })), /link_pattern/);
  assert.throws(() => loadSite(withChange((s) => { s.store_db.hints.push({ text: 'no condition' }); })), /hints/);
});

test('a broken or missing file stops with a clear message', () => {
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{ "slack": ');
  assert.throws(() => loadSite(broken), /Cannot read site settings/);
  assert.throws(() => loadSite(path.join(dir, 'missing.json')), /Cannot read site settings/);
});
