// fsutil.mjs — small file helpers.
import fs from 'node:fs';

export const ensureDir = (dir) => fs.mkdirSync(dir, { recursive: true });

export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Write a JSON file so a reader never sees half a file: write a temp file, then rename it over the old one.
// On Windows the rename can fail for a moment while another program (Defender, an editor, a second server)
// holds the file open, so it retries, then falls back to writing in place.
export function writeJson(file, data) {
  const text = `${JSON.stringify(data, null, 2)}\n`;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  for (let i = 0; i < 6; i += 1) {
    try { fs.renameSync(tmp, file); return; } catch { pause(50 * (i + 1)); }
  }
  fs.writeFileSync(file, text);
  try { fs.unlinkSync(tmp); } catch { /* already gone */ }
}

// A tiny cross-process lock (exclusive create). The stdio server and the HTTP server can run at the same time;
// the lock stops both from taking the same job number.
export function withLock(lockFile, fn) {
  for (let i = 0; i < 100; i += 1) {
    try {
      const fd = fs.openSync(lockFile, 'wx');
      try { return fn(); } finally { fs.closeSync(fd); try { fs.unlinkSync(lockFile); } catch { /* ignore */ } }
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lockFile).mtimeMs > 5000) fs.unlinkSync(lockFile); } catch { /* raced */ }
      pause(20);
    }
  }
  throw new Error(`could not get lock ${lockFile}`);
}
