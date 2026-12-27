import { describe, expect, test } from 'vitest';
import { FirstPage, isShortFirstPage } from '../../src/js/first_page';

describe('whether a list may start from PTT\'s page', () => {
  const short = (firstNum, rowCount) => isShortFirstPage({ firstNum, rowCount, screenRows: 16 });

  test('a page shorter than the screen may not', () => {
    expect(short(2954, 4)).toBe(true);
    expect(short(2954, 15)).toBe(true);
  });
  test('a page that covers the screen may', () => {
    expect(short(2954, 16)).toBe(false);
    expect(short(2954, 41)).toBe(false);
  });
  test('the whole list may, however short', () => {
    expect(short(1, 1)).toBe(false);
    expect(short(1, 5)).toBe(false);
  });
  test('★ rows only may not, whatever their count (#481)', () => {
    expect(short(null, 2)).toBe(true);
    expect(short(null, 20)).toBe(true);
  });
  test('a page with no row may: there is nothing to wait for', () => {
    expect(short(null, 0)).toBe(false);
  });
});

describe('reading the page before', () => {
  const start = () => {
    const sent = [];
    const seen = [];
    let holds = true;
    const first = new FirstPage(cmd => sent.push(cmd));
    first.read({
      page: 'first page',
      answers: facts => facts.above,
      holds: () => holds,
      start: landing => seen.push(['start', landing]),
      joinLate: facts => seen.push(['late', facts]),
      dropped: () => seen.push(['dropped'])
    });
    return { first, cmd: sent[0], sent, seen, takeOver: () => { holds = false; } };
  };
  const above = { above: true };

  test('one Page Up, and one landing with both pages', () => {
    const { first, cmd, sent, seen } = start();
    expect(sent).toHaveLength(1);
    expect([cmd.keys, cmd.fullRepaint]).toEqual(['\x1b[5~', true]);
    expect(first.waiting).toBe(true);
    expect(cmd.expect(null, { above: false })).toBe(false);
    cmd.onDone(cmd.expect(null, above));
    expect(seen).toEqual([['start', { page: 'first page', before: above, silent: false }]]);
    expect(first.waiting).toBe(false);
  });

  test('PTT silent: the first page alone', () => {
    const { cmd, seen } = start();
    cmd.onFail('miss', null);
    expect(seen).toEqual([['start', { page: 'first page', before: null, silent: true }]]);
  });

  test('the reader acts: the first page now, the page before when it comes', () => {
    const { first, cmd, seen } = start();
    expect(first.joinsLate).toBe(false);
    expect(first.startNow()).toBe(true);
    expect(seen).toEqual([['start', { page: 'first page', before: null, silent: false }]]);
    expect([first.waiting, first.joinsLate, first.startNow()]).toEqual([false, true, false]);
    cmd.onDone(above);
    expect(seen.slice(1)).toEqual([['late', above]]);
    expect(first.joinsLate).toBe(false);
  });

  test('the reader acts and PTT never answers: told once', () => {
    const { first, cmd, seen } = start();
    first.startNow();
    cmd.onFail('miss', null);
    expect(seen.slice(1)).toEqual([['late', null]]);
  });

  test('another page took over: nothing is handed back', () => {
    for (const end of [cmd => cmd.onDone(above), cmd => cmd.onFail('miss', null), cmd => cmd.onFlushed()]) {
      const { first, cmd, seen, takeOver } = start();
      takeOver();
      expect([first.waiting, first.startNow()]).toEqual([false, false]);
      end(cmd);
      expect(seen).toEqual([]);
    }
  });

  test('the command left the queue: told as dropped, and nothing joins later', () => {
    const { first, cmd, seen } = start();
    cmd.onFlushed();
    expect(seen).toEqual([['dropped']]);
    expect(first.waiting).toBe(false);
    const late = start();
    late.first.startNow();
    late.cmd.onFlushed();
    expect(late.first.joinsLate).toBe(false);
    expect(late.seen).toHaveLength(1);
  });
});
