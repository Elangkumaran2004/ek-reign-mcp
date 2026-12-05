// safety.mjs — what a hidden job session may NOT use.
//
// The rules are handed to the job's Claude session as permission DENY rules (`claude --settings <file>`), so the
// session cannot run a blocked tool even if its instructions are ignored. Probed before this was built:
//   - an exact rule (mcp__claude_ai_Slack__slack_send_message_draft) removes the tool from the session,
//   - a server rule (mcp__notes) removes every tool of that server,
//   - a prefix wildcard (mcp__claude_ai_Datadog__search_*) removed exactly the matching tools,
//   - a SUBAGENT inherits the rules (it could not find a denied tool), so a multi-agent review skill is covered.
// Caveat found by the same probe: MCP servers that are still starting show their tools LATER, so the tool list at
// session start is not complete. jobs.mjs therefore also watches every tool call while the job runs.
//
// Two lists:
//   ALWAYS   — blocked in both modes (plus extra_deny from the site settings, for servers only your setup has).
//   OFF_ONLY — the skills' normal outward steps. Blocked while the LIVE switch is OFF, allowed when it is ON.
import { SERVER_NAME } from './paths.mjs';
import { site } from './site.mjs';

const tools = (prefix, names) => names.map((n) => `${prefix}${n}`);

const SLACK = 'mcp__claude_ai_Slack__';
const ATLASSIAN = 'mcp__claude_ai_Atlassian_MCP__';

// Datadog has hundreds of tools; the writing ones all start with one of these words.
const DATADOG_WRITE_VERBS = [
  'add_', 'append_', 'archive', 'assign_', 'batch_update_', 'cancel_', 'clean-up-', 'clone_', 'create', 'delete_',
  'detach_', 'disable_', 'edit_', 'enable_', 'execute_code_write', 'execute_datadog_workflow', 'link_', 'manage_',
  'mitigate_', 'move_', 'mute_', 'override_', 'publish_', 'recover_', 'remove_', 'reorder_', 'restore_', 'resume_',
  'retry_', 'run_', 'set_', 'steer_', 'submit_', 'sync-', 'trigger_', 'unarchive', 'unblock_', 'unlink_',
  'unpublish_', 'update', 'upsert_',
];

export const ALWAYS = [
  // Built-in tools: no file edits, no worktrees, nothing scheduled, nothing sent to a person.
  'Edit', 'Write', 'NotebookEdit', 'EnterWorktree', 'ExitWorktree', 'ScheduleWakeup', 'CronCreate', 'CronDelete',
  'RemoteTrigger', 'PushNotification', 'SendUserFile', 'SendMessage', 'SendToProject', 'SendToProjectContext',

  // Slack: never POST (Slack = draft only), and no other Slack writes.
  ...tools(SLACK, ['slack_send_message', 'slack_schedule_message', 'slack_create_canvas', 'slack_update_canvas',
    'slack_create_conversation', 'slack_create_list', 'slack_update_list', 'slack_add_list_record',
    'slack_update_list_record', 'slack_add_list_comment', 'slack_update_list_comment', 'slack_get_file_upload_url',
    'slack_complete_file_upload']),

  // Atlassian: no new issues, no Confluence writes, no generic write/destructive calls.
  ...tools(ATLASSIAN, ['createJiraIssue', 'createConfluenceContent', 'updateConfluenceContent', 'executeWrite',
    'executeDestructive', 'addGraphContext']),

  // Whole servers a job has no reason to touch. Reads that matter stay available elsewhere
  // (Jira via the Atlassian connector, the database via its read-only server).
  'mcp__jira', 'mcp__whatsapp', 'mcp__claude-in-chrome', 'mcp__plugin_playwright_playwright',
  'mcp__claude-artifacts', 'mcp__claude_ai_Claude_Docs',
  `mcp__${SERVER_NAME}`, // a job must never start more jobs (jobs.mjs also refuses inside a job)

  // Datadog writes, on both the claude.ai connector and a local token server.
  ...DATADOG_WRITE_VERBS.flatMap((v) => [`mcp__claude_ai_Datadog__${v}*`, `mcp__datadog__${v}*`]),

  // Statsig and Serena: their writing tools only (reads stay).
  ...tools('mcp__statsig__', ['gate_create', 'gate_update', 'experiment_create', 'experiment_update',
    'dynamic_config_create', 'dynamic_config_update', 'api_write', 'api_destructive']),
  ...tools('mcp__plugin_serena_serena__', ['create_text_file', 'replace_content', 'replace_in_files',
    'replace_symbol_body', 'insert_after_symbol', 'insert_before_symbol', 'rename_symbol', 'safe_delete_symbol',
    'execute_shell_command', 'write_memory', 'edit_memory', 'delete_memory', 'rename_memory']),

  // Shell: no git or GitHub writes. (Prefix rules: they catch the usual forms, not every possible spelling.
  // The job instructions also forbid writes; that is the second layer.)
  'Bash(git commit:*)', 'Bash(git push:*)', 'Bash(git merge:*)', 'Bash(git rebase:*)', 'Bash(git reset:*)',
  'Bash(gh pr review:*)', 'Bash(gh pr comment:*)', 'Bash(gh pr merge:*)', 'Bash(gh pr edit:*)', 'Bash(gh pr close:*)',
  'Bash(gh pr create:*)', 'Bash(gh pr ready:*)', 'Bash(gh issue create:*)', 'Bash(gh issue comment:*)',
  'Bash(gh api -X:*)', 'Bash(gh api --method:*)', 'Bash(gh workflow run:*)', 'Bash(gh run rerun:*)',
];

// The outward steps a support skill takes in normal use: the Slack DRAFT (+ its reaction) and the Jira claim
// (assign, epic, In Progress, comment). Blocked only while the switch is OFF.
export const OFF_ONLY = [
  ...tools(SLACK, ['slack_send_message_draft', 'slack_add_reaction']),
  ...tools(ATLASSIAN, ['editJiraIssue', 'transitionJiraIssue', 'addOrEditJiraIssueComment']),
];

export function denyRules(live) {
  const always = [...new Set([...ALWAYS, ...site().extra_deny])];
  return live ? always : [...always, ...OFF_ONLY.filter((r) => !always.includes(r))];
}

// The settings file a job session is started with.
export const jobSettings = (live) => ({ permissions: { deny: denyRules(live) } });

// Does a tool name fall under a deny rule? Used by the runtime watch in jobs.mjs. Bash patterns are left to
// Claude Code itself (the tool name is just "Bash").
export function isDenied(toolName, live) {
  const name = String(toolName || '');
  for (const rule of denyRules(live)) {
    if (rule.includes('(')) continue;
    if (rule.endsWith('*')) { if (name.startsWith(rule.slice(0, -1))) return true; continue; }
    if (rule.startsWith('mcp__') && rule.split('__').length === 2) { if (name.startsWith(`${rule}__`)) return true; continue; }
    if (name === rule) return true;
  }
  return false;
}
