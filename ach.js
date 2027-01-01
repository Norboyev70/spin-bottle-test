// Yutuq hisoblagichlari: server yuritadi va bazada saqlaydi
const DRINK = ['cocktail','lemonwater','limeshot','grapecocktail','brandy','orangecocktail','champagne','beer','martini','vipchampagne','cocktailstar','pinacolada','sexonthebeach','daiquiri','mojito','bloodymary','romcola','g_whiskey','wine','tea','milk','healthdrink','tarhun','latte','oj','coconut','coffeephoto','starbucks','maroccantea'];
const SOFT = ['lemonwater','tarhun','latte','oj','tea','milk','healthdrink','coffeephoto','starbucks','maroccantea','coconut'];
const ROW_IN = { flower: ['bouquet','rose2','viproses','g_rosehead','g_lilies','g_tulips','g_rosepot','blackrose'], sweet: ['g_icecream','g_candy'], soft: SOFT };
const ROW_OUT = { coffee: ['latte','coffeephoto','starbucks'], alco: DRINK.filter(k => !SOFT.includes(k)) };
const CROWNS = ['crown','g_crown1','g_crown2','g_crown3'];

module.exports = function setupAch(db) {
  db.exec('CREATE TABLE IF NOT EXISTS ach (user_id INTEGER PRIMARY KEY, data TEXT NOT NULL)');
  const sel = db.prepare('SELECT data FROM ach WHERE user_id = ?');
  const put = db.prepare('INSERT OR REPLACE INTO ach (user_id, data) VALUES (?, ?)');
  const get = id => {
    let a = {}; const r = sel.get(id);
    if (r) try { a = JSON.parse(r.data) || {}; } catch (e) {}
    return Object.assign({ got: {}, sent: {}, cur: {}, best: {}, flag: {}, give: [], take: [], days: 0, run: 0, last: 0, table: 0, mins: 0, rounds: 0, sentN: 0 }, a);
  };
  const edit = (id, fn) => { const a = get(id); fn(a); put.run(id, JSON.stringify(a)); };
  const has = (gifts, list) => list.some(k => (gifts || {})['png_' + k]);
  const streak = (a, groups, k) => {
    for (const g in groups) { a.cur[g] = groups[g].includes(k) ? (a.cur[g] || 0) + 1 : 0; a.best[g] = Math.max(a.best[g] || 0, a.cur[g]); }
  };
  const girls = (a, from, to, k) => from.gender === 'F' && to.gender === 'F' && DRINK.includes(k);
  const remember = (list, id) => { if (!list.includes(id)) list.push(id); if (list.length > 100) list.shift(); };

  // from, to: stoldagi o'yinchilar ({ id, gender, session })
  function gift(icon, from, to) {
    if (from.id === to.id) return;
    const k = icon.slice(4), ring = k.startsWith('weddingring');
    edit(to.id, a => {
      a.got[icon] = (a.got[icon] || 0) + 1; streak(a, ROW_IN, k);
      if (girls(a, from, to, k)) { remember(a.take, from.id); if (a.give.includes(from.id)) a.flag.girls = 1; }
      if (k === 'g_whiskey' && has(to.session.gifts, ['piratehat'])) a.flag.chest = 1;
      if (k === 'poison' && a.flag.music) a.flag.mozart = 1;
      if (ring) { a.flag.ringIn = 1; if (a.flag.ringOut) a.flag.wed = 1; }
    });
    edit(from.id, a => {
      a.sent[icon] = (a.sent[icon] || 0) + 1; a.sentN++; streak(a, ROW_OUT, k);
      if (girls(a, from, to, k)) { remember(a.give, to.id); if (a.take.includes(to.id)) a.flag.girls = 1; }
      if (ring) { a.flag.ringOut = 1; if (a.flag.ringIn) a.flag.wed = 1; }
    });
  }
  // Stol holati: bir vaqtda kiyilgan yoki ushlab turilgan sovg'alarga bog'liq shartlar
  function table(members) {
    const all = list => members.length > 1 && members.every(c => has(c.session.gifts, list));
    const common = { navy: all(['bezkoz']), toys: all(['teddybear','g_hippo','g_penguin','g_duck','bunny']), caps: all(['cappy','bosscap']) };
    for (const c of members) edit(c.id, a => {
      for (const f in common) if (common[f]) a.flag[f] = 1;
      if (has(c.session.gifts, ['g_frog']) && has(c.session.gifts, CROWNS)) a.flag.frog = 1;
      a.table = Math.max(a.table, c.session.kisses || 0);
    });
  }
  function kiss(a1, a2) {
    for (const [me, o] of [[a1, a2], [a2, a1]])
      if (o.gender === 'F' && has(o.session.gifts, ['g_frog']) && has(o.session.gifts, CROWNS)) edit(me.id, a => { a.flag.ivan = 1; });
  }
  // Kunlar (Toshkent vaqti bo'yicha, UTC+5)
  function visit(id) {
    const day = Math.floor((Date.now() + 5 * 3600000) / 86400000);
    edit(id, a => { if (day !== a.last) { a.run = day === a.last + 1 ? a.run + 1 : 1; a.days++; a.last = day; } });
  }
  const round = id => edit(id, a => { a.rounds++; });
  const music = id => edit(id, a => { a.flag.music = 1; });
  const minutes = (id, n) => edit(id, a => { a.mins = Math.max(a.mins, n); });
  return { get, gift, table, kiss, visit, round, music, minutes };
};
