#!/usr/bin/env node
// stdio.mjs — the LOCAL door. Claude Code starts this program and talks to it through stdin/stdout.
// No network port at all: only the app that started it can reach it.
//
// Never console.log here: stdout carries the MCP messages, and stray text would break the connection.
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createServer } from './server.mjs';
import { startMonitor } from './jobs.mjs';

startMonitor();
serveStdio(() => createServer());
