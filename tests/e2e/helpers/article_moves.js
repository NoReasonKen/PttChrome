// How PTT moves from the article being read to another in its place, shared by
// the controlled PTTs (thread_jump.js, phone_ptt.js), from upstream
// mbbsd/read.c: thread() scans at most THREAD_SEARCH_RANGE (500) records from
// the cursor and keeps the cursor when it finds nothing; `=` falls back to the
// earliest reply it passed. `b` and `f` are the list's rows above and below.
//
// `installArticleMoves(page)` puts `window.__articleMove(titles, pos, title, key)`
// in the page: the 1-based place on the list with those `titles` that `key` leads
// to from `pos`, where the article read has `title`; `pos` itself when there is
// none. `window.__threadSubject(title)` is the subject a thread shares. What PTT
// shows when it stays (the list for `]` and `f`, the same article again for the
// others) is the caller's.
function defineArticleMoves() {
  const subject = window.__threadSubject = title => title.replace(/^(?:Re: )+/, '');
  window.__articleMove = (titles, pos, read, key) => {
    if (key === 'b' || key === 'f') {
      const to = pos + (key === 'f' ? 1 : -1);
      return to > 0 && to <= titles.length ? to : pos;
    }
    const step = key === ']' ? 1 : -1;
    const want = subject(read);
    let jump = 500, amatch = -1, ln;
    for (ln = pos + step; ln > 0 && ln <= titles.length && --jump > 0; ln += step) {
      const title = titles[ln - 1];
      if (key === '=') {
        if (title === want) break;
        if (title.slice(4) === want) { amatch = ln; jump = 500; }
      } else if (subject(title) === want) break;
    }
    if (jump <= 0 || ln <= 0 || ln > titles.length) ln = amatch === -1 ? pos : amatch;
    return ln;
  };
}

const installArticleMoves = page => page.evaluate(defineArticleMoves);

module.exports = { installArticleMoves };
