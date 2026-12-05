import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

process.env.AJ_SITE_FILE = path.resolve(import.meta.dirname, '../site.example.json');
const { denyRules, isDenied, jobSettings } = await import('../src/safety.mjs');

const OFF = false;
const ON = true;

test('OFF blocks the skills\' outward steps; ON allows only those', () => {
  for (const t of ['mcp__claude_ai_Slack__slack_send_message_draft', 'mcp__claude_ai_Slack__slack_add_reaction',
    'mcp__claude_ai_Atlassian_MCP__editJiraIssue', 'mcp__claude_ai_Atlassian_MCP__transitionJiraIssue',
    'mcp__claude_ai_Atlassian_MCP__addOrEditJiraIssueComment']) {
    assert.equal(isDenied(t, OFF), true, `${t} must be blocked when OFF`);
    assert.equal(isDenied(t, ON), false, `${t} is allowed when ON`);
  }
});

test('blocked in BOTH modes: posting, GitHub/Jira creation, edits, WhatsApp, browsers, more jobs, extra_deny', () => {
  for (const t of ['mcp__claude_ai_Slack__slack_send_message', 'mcp__claude_ai_Slack__slack_schedule_message',
    'mcp__claude_ai_Atlassian_MCP__createJiraIssue', 'mcp__claude_ai_Atlassian_MCP__executeWrite', 'Edit', 'Write',
    'mcp__whatsapp__send_message', 'mcp__jira__jira_transition_issue', 'mcp__claude-in-chrome__computer',
    'mcp__agent-jobs__checkout_support_start', 'mcp__claude_ai_Datadog__create_datadog_monitor',
    'mcp__datadog__update_datadog_monitor', 'mcp__claude_ai_Datadog__execute_code_write', 'mcp__statsig__gate_update',
    'mcp__plugin_serena_serena__replace_content',
    // from extra_deny in site.example.json:
    'mcp__mysql-staging__mysql_query', 'mcp__notes__notes_write']) {
    assert.equal(isDenied(t, OFF), true, `${t} OFF`);
    assert.equal(isDenied(t, ON), true, `${t} ON`);
  }
  for (const live of [OFF, ON]) {
    const rules = denyRules(live);
    for (const r of ['Bash(gh pr merge:*)', 'Bash(gh pr review:*)', 'Bash(git push:*)', 'Bash(gh api -X:*)']) assert.ok(rules.includes(r), r);
  }
});

test('the reads an investigation needs stay available', () => {
  for (const t of ['Read', 'Grep', 'Glob', 'Bash', 'Agent', 'Skill', 'ToolSearch',
    'mcp__claude_ai_Slack__slack_read_thread', 'mcp__claude_ai_Slack__slack_read_user_profile',
    'mcp__claude_ai_Atlassian_MCP__getJiraIssue', 'mcp__claude_ai_Atlassian_MCP__atlassianUserInfo',
    'mcp__mysql-readonly__mysql_query', 'mcp__claude_ai_Datadog__analyze_datadog_logs',
    'mcp__claude_ai_Datadog__search_datadog_rum_events', 'mcp__claude_ai_Datadog__execute_code',
    'mcp__datadog__get_datadog_metric', 'mcp__statsig__gate_read', 'mcp__notes__notes_search',
    'mcp__clickhouse-dev-readonly__run_query']) {
    assert.equal(isDenied(t, OFF), false, `${t} must stay readable`);
  }
});

test('server-wide rules do not catch servers with a longer name', () => {
  assert.equal(isDenied('mcp__whatsapp__send_message', OFF), true);
  assert.equal(isDenied('mcp__whatsapp_other__read', OFF), false);
  assert.equal(isDenied('mcp__agent-jobs-other__x', OFF), false);
});

test('settings file shape', () => {
  const s = jobSettings(OFF);
  assert.ok(Array.isArray(s.permissions.deny));
  assert.ok(s.permissions.deny.length > jobSettings(ON).permissions.deny.length);
  assert.equal(new Set(s.permissions.deny).size, s.permissions.deny.length, 'no duplicate rules');
});
