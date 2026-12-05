// paths.mjs — the server's name and every place on disk it uses, in one file.
//
// AJ_HOME moves the data folders (config/, jobs/) somewhere else. The tests use it so they never touch the real
// switch or the real jobs. The AJ_FAKE_* variables swap the real programs for test stand-ins.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The name this server is registered under in Claude Code (.mcp.json). safety.mjs blocks it inside job sessions.
export const SERVER_NAME = 'agent-jobs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HOME = process.env.AJ_HOME ? path.resolve(process.env.AJ_HOME) : ROOT;
export const CONFIG_DIR = path.join(HOME, 'config');
export const JOBS_DIR = path.join(HOME, 'jobs');

// The real Claude program. The npm "claude" command is only a .cmd wrapper around this .exe; starting the .exe
// directly means no shell is involved, so nothing in a job's input can ever be read as a shell command.
export const CLAUDE_EXE = process.env.AJ_CLAUDE_EXE
  || path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');

// Claude Code's own config: store_lookup borrows the read-only database server's launch entry from it.
export const CLAUDE_JSON = process.env.AJ_CLAUDE_JSON || path.join(process.env.USERPROFILE || process.env.HOME || '', '.claude.json');
