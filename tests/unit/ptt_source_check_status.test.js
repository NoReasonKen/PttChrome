// scripts/ptt-source-check-status.mjs: what the leftovers report says about the daily PTT source check.
import { describe, expect, it } from 'vitest';
import { readSourceCheckStatus, sourceCheckLines } from '../../scripts/ptt-source-check-status.mjs';

const r = (conclusion, day) => ({
  conclusion,
  createdAt: `2027-01-${String(day).padStart(2, '0')}T01:00:00Z`,
  url: `https://example.test/run/${day}`,
});

describe('sourceCheckLines', () => {
  it('is empty when the latest finished run passed and no issue is open', () => {
    expect(sourceCheckLines({ runs: [r('success', 5), r('failure', 4)], issues: [] })).toEqual([]);
    expect(sourceCheckLines({ runs: [], issues: [] })).toEqual([]);
  });

  it('counts the failed runs in a row, ignoring unfinished and cancelled ones, newest first or not', () => {
    const runs = [r('success', 1), r('failure', 2), r('cancelled', 3), r('failure', 4), r('', 5)];
    expect(sourceCheckLines({ runs, issues: [] })).toEqual([
      'Daily PTT source check is failing: 2 runs in a row since 2027-01-02, latest https://example.test/run/4',
    ]);
  });

  it('says "at least" when no run in the page passed', () => {
    expect(sourceCheckLines({ runs: [r('failure', 3), r('failure', 2)], issues: [] })[0]).toContain(
      'at least 2 runs in a row',
    );
  });

  it('gives the date in Taiwan time', () => {
    const late = { conclusion: 'failure', createdAt: '2027-01-01T22:43:00Z', url: 'u' };
    expect(sourceCheckLines({ runs: [late, r('success', 1)], issues: [] })[0]).toContain('1 run in a row since 2027-01-02');
  });

  it('names each open issue with its assignee, even when the latest run passed', () => {
    const issues = [
      { number: 9, title: 'b', assignees: [{ login: 'x' }, { login: 'y' }] },
      { number: 3, title: 'a', assignees: [] },
    ];
    expect(sourceCheckLines({ runs: [r('success', 1)], issues })).toEqual([
      'Open issue #3 "a": nobody assigned: the owner assigns a session',
      'Open issue #9 "b": assigned to x, y',
    ]);
  });
});

describe('readSourceCheckStatus', () => {
  it('asks for the scheduled runs on dev and the open issues of each label', () => {
    const calls = [];
    const run = (command, args) => {
      calls.push([command, ...args].join(' '));
      if (args[0] === 'run') return JSON.stringify([r('success', 1)]);
      return JSON.stringify([{ number: 3, title: 'a', assignees: [] }]);
    };
    expect(readSourceCheckStatus({ run })).toHaveLength(1);
    expect(calls[0]).toContain('--workflow ptt-src-screens.yml --branch dev --event schedule --limit 30');
    for (const label of ['ptt-src-screens', 'ptt-src-screens-changed', 'ptt-src-login'])
      expect(calls.some((c) => c.startsWith('gh issue list') && c.includes(`--label ${label} --state open`))).toBe(true);
  });
});
