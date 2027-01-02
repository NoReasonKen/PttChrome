// The headline page (src/components/HeadlinePage) over a headline service of the test's
// own. Without it every offline run refuses the service's address (helpers/replay.js), so
// a page that asks for headlines gets a failure, never the live service.
const SERVICE = 'https://ptt-headlines.ptt-headlines-worker.workers.dev/api/headlines';
const PICTURES = 'https://pictures.example';
const PAGE = '[data-main-view-page="headlines"]';
const HOUR = 3600e3;
const HALF_HOUR = HOUR / 2;
// A round counts as finished 12 minutes after each half hour (finishedRound,
// js/headlines_data.js).
const ROUND_DONE = HOUR / 5;

const COLORS = ['#5a7d9a', '#9a6b5a', '#5a9a74', '#8a5a9a', '#9a8f5a'];
const picture = n => '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420">' +
  `<rect width="640" height="420" fill="${COLORS[n % COLORS.length]}"/><circle cx="${120 + 90 * (n % 5)}" cy="160" r="90" fill="#fff8"/>` +
  '<path d="M0 420L220 190L380 330L500 230L640 420z" fill="#0006"/></svg>';

const TITLES = [
  '[新聞] 日本人吃台灣鯛生魚片 崩潰喊「臭死了」', '[問卦] 為什麼半夜的泡麵特別香',
  '[新聞] 廚餘養豬元旦起全面禁止 餐飲業爆清運費，業者盼政府延後實施並提供補助',
  '[爆卦] 今天的夕陽是紫色的', '[問卦] 有沒有一輩子都在等紅綠燈的八卦', '[閒聊] 大家都怎麼整理書桌',
  '[心得] 跑完人生第一場馬拉松，從報名到抵達終點之前所有的準備、受過的傷、花掉的錢和說不完的後悔，獻給明年也想跑的人', '[討論] 明年會更好嗎'
];
const SCORES = [100, 99, 44, 29, 6, 1, 0, -20];

const aidOf = (board, n) => (board.replace(/\W/g, '') + 'xxxxxx').slice(0, 6) + String(n).padStart(2, '0');

// `count` articles of `board`, from number `from`. Every third, from the second, has no
// picture.
function articles(board, count, { from = 1, now = Date.now() } = {}) {
  return Array.from({ length: count }, (_, i) => {
    const n = from + i;
    return {
      rank: i + 1, aid: aidOf(board, n), title: TITLES[(n - 1) % TITLES.length], author: 'author' + n,
      createdAt: new Date(now - (1 + i) * HOUR).toISOString(), nrec: SCORES[(n - 1) % SCORES.length],
      picture: n % 3 === 2 ? null : `${PICTURES}/${board}/${n}.svg`
    };
  });
}

// What the service answers: every board it fetches, and the boards it no longer does,
// `retired`. Baseball, one of those the reader sees, has no article, and LoL is not among
// those.
function headlines({ from = 1, now = Date.now(), retired = [] } = {}) {
  const updated = new Date(Math.floor(now / HALF_HOUR) * HALF_HOUR + 42e3).toISOString();
  const board = (name, title, count) => ({ board: name, title, nuser: 100, updated, items: articles(name, count, { from, now }) });
  return {
    boards: [
      board('Gossiping', '◎[八翻] 聖誕夜單人用餐大亂鬥，看置底公告', 8), board('Stock', '◎[股版] 台股討論', 8),
      board('C_Chat', '◎[希洽] 今天看什麼', 6), board('LoL', '◎[LoL] 世界賽', 6), board('NBA', '◎NBA 26-27 例行賽', 4),
      board('Baseball', '◎[棒球] 冬季聯盟', 0)
    ].filter(b => !retired.includes(b.board)),
    retired: retired.map(name => ({ board: name, title: '◎' + name }))
  };
}

// Call before the app is opened: its clock is then up to half an hour ahead, at a minute
// after a round, so no other round ends during the test, whenever it runs. Moved under a
// running app, the clock would make it act as after a pause.
const startAfterARound = page =>
  page.addInitScript(moveClock, HALF_HOUR - (Date.now() - ROUND_DONE - 60e3) % HALF_HOUR);

// Answers for the service from now on. `answer`: a list, or 'fail'; after hold(), requests
// wait for release(). The pictures whose address `broken` matches are not there.
async function serveHeadlines(page, answer = headlines()) {
  const service = { answer, holding: false, calls: 0, pictures: [], waiting: [], broken: null };
  const headers = { 'access-control-allow-origin': '*' };
  await page.route(SERVICE, async route => {
    service.calls++;
    if (service.holding) await new Promise(resolve => service.waiting.push(resolve));
    const reply = service.answer === 'fail' ? { status: 503, headers, body: '' } : { headers, json: service.answer };
    // A request the app gave up is gone.
    await route.fulfill(reply).catch(() => {});
  });
  await page.route(PICTURES + '/**', route => {
    const url = route.request().url();
    service.pictures.push(url);
    if (service.broken?.test(url)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: 'image/svg+xml', body: picture(Number(/(\d+)\.svg/.exec(url)[1])) });
  });
  service.hold = () => { service.holding = true; };
  service.release = () => {
    service.holding = false;
    service.waiting.splice(0).forEach(resolve => resolve());
  };
  return service;
}

// The device's clock goes on `ms` later.
const laterBy = (page, ms) => page.evaluate(moveClock, ms);
function moveClock(ms) {
  const { now } = Date;
  Date.now = () => now.call(Date) + ms;
}

module.exports = { PAGE, HOUR, aidOf, headlines, serveHeadlines, startAfterARound, laterBy };
