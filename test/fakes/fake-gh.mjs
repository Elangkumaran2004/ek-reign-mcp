#!/usr/bin/env node
// Stand-in for gh in tests: `gh pr view <n> --repo example-org/<repo> --json ...`
// backend #101 and frontend #202 exist; #401 = auth failure; anything else = not found.
const args = process.argv.slice(2);
const n = Number(args[2]);
const repo = (args[args.indexOf('--repo') + 1] || '').split('/')[1];
if (n === 401) { process.stderr.write('HTTP 401: Bad credentials (https://api.github.com/graphql)'); process.exit(1); }
const exists = (repo === 'backend' && n === 101) || (repo === 'frontend' && n === 202);
if (!exists) {
  process.stderr.write(`GraphQL: Could not resolve to a PullRequest with the number of ${n}. (repository.pullRequest)`);
  process.exit(1);
}
process.stdout.write(JSON.stringify({
  number: n, url: `https://github.com/example-org/${repo}/pull/${n}`, title: 'PROJ-101 blank ZIP setting',
  author: { login: 'dev1' }, state: 'OPEN', isDraft: false, headRefName: 'feature/PROJ-101-zip', headRefOid: 'abc123',
  baseRefName: 'main', reviewDecision: 'REVIEW_REQUIRED', mergeStateStatus: 'BLOCKED', additions: 10, deletions: 2, changedFiles: 2,
  files: [{ path: 'a.ts', additions: 8, deletions: 1 }, { path: 'b.ts', additions: 2, deletions: 1 }],
  statusCheckRollup: [
    { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' },
    { name: 'build', status: 'IN_PROGRESS', conclusion: '' },
    { context: 'ci/legacy', state: 'PENDING' },
  ],
  latestReviews: [{ author: { login: 'rev1' }, state: 'APPROVED' }, { author: { login: 'rev2' }, state: 'CHANGES_REQUESTED' }],
  createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-04T00:00:00Z',
}));
