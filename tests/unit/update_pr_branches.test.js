import { describe, it, expect } from 'vitest';
import { skipReason, isConflictError, isWorkflowPermissionError, conflictComment, CONFLICT_MARKER } from '../../scripts/update-pr-branches.mjs';

const repo = 'o/r';
const pr = (over = {}) => ({
  base: { ref: 'dev' }, draft: false, auto_merge: { merge_method: 'merge' },
  head: { repo: { full_name: 'o/r', fork: true } }, ...over,
});

describe('update-pr-branches', () => {
  it('selects an armed same-repo PR to dev', () => expect(skipReason(pr(), { repo })).toBeNull());
  it('skips drafts, unarmed, forks and other bases', () => {
    expect(skipReason(pr({ draft: true }), { repo })).toBe('draft');
    expect(skipReason(pr({ auto_merge: null }), { repo })).toMatch(/auto-merge/);
    expect(skipReason(pr({ head: { repo: { full_name: 'x/r', fork: true } } }), { repo })).toMatch(/fork/);
    expect(skipReason(pr({ head: { repo: null } }), { repo })).toMatch(/fork/);
    expect(skipReason(pr({ base: { ref: 'main' } }), { repo })).toMatch(/not dev/);
  });
  it('recognises a merge conflict error only', () => {
    expect(isConflictError('gh: merge conflict between base and head (HTTP 422)')).toBe(true);
    expect(isConflictError('expected head sha didn’t match (HTTP 422)')).toBe(false);
  });
  it('recognises the missing Workflows permission refusal', () => {
    expect(isWorkflowPermissionError('refusing to allow a GitHub App to create or update workflow `.github/workflows/x.yml` without `workflows` permission')).toBe(true);
    expect(isWorkflowPermissionError('merge conflict between base and head')).toBe(false);
  });
  it('conflict comment carries the dedup marker', () => expect(conflictComment()).toContain(CONFLICT_MARKER));
});
