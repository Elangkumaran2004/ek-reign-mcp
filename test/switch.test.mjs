import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aj-switch-'));
process.env.AJ_HOME = home;
const { isLive, setLive, switchState } = await import('../src/switch.mjs');
const SWITCH = path.resolve(import.meta.dirname, '../src/switch.mjs');
const cli = (...args) => {
  try { return { code: 0, out: execFileSync(process.execPath, [SWITCH, ...args], { env: { ...process.env, AJ_HOME: home }, encoding: 'utf8' }) }; } catch (e) {
    return { code: e.status, out: String(e.stdout) };
  }
};

test('no file = OFF', () => { assert.equal(isLive(), false); assert.equal(switchState().mode, 'OFF'); });

test('broken file = OFF (fail closed)', () => {
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'live.json'), '{ "live": tru');
  assert.equal(isLive(), false);
  fs.writeFileSync(path.join(home, 'config', 'live.json'), '{ "live": "yes" }');
  assert.equal(isLive(), false, 'only the JSON value true counts');
});

test('CLI: on needs --confirm', () => {
  setLive(false);
  const r = cli('on');
  assert.equal(r.code, 2);
  assert.match(r.out, /--confirm/);
  assert.equal(isLive(), false);
  assert.equal(cli('on', '--confirm').code, 0);
  assert.equal(isLive(), true);
  assert.equal(cli('off').code, 0);
  assert.equal(isLive(), false);
});
