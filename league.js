'use strict';
// Liga: 00:00 (Toshkent) da yopiladi; 20 talik guruhlar; 1–4 yuqoriga, 5–10 qoladi, 11+ pastga
module.exports = function setupLeague({ app, auth, db, q, env }) {
  const DAY = 86400000, TZ = Number(env.TZ_OFFSET_HOURS ?? 5) * 3600000;
  const OPEN_KISSES = 5, GROUP = 20, TOP = 4, LIMIT = 500;   // TOP: 0 Yog'och, 1 Tosh, 2 Temir, 3 Po'lat, 4 Bronza
  const PRIZES = [4, 3, 2, 1, 1, 1, 1, 1, 1, 1];
  const cols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
  for (const [c, d] of [['league', 0], ['lg_day', 0], ['lg_no', 0], ['lg_at', 0], ['lg_extra', 0], ['x2_until', 0], ['b_plus5', 15], ['lg_gifts', 0], ['lg_sent', 0]])
    if (!cols.includes(c)) db.exec(`ALTER TABLE users ADD COLUMN ${c} INTEGER NOT NULL DEFAULT ${d}`);
  // lg_base: mavsum boshidagi hisob. Liga har mavsumda qayta 5 ta o'pishdan keyin ochiladi (hammaga bir xil, adminga ham)
  if (!cols.includes('lg_base')) {
    db.exec('ALTER TABLE users ADD COLUMN lg_base INTEGER NOT NULL DEFAULT 0');
    db.exec('UPDATE users SET lg_base = kisses + lg_sent, lg_day = 0 WHERE stars = 0');   // ball yig'maganlar darrov qulflanadi
  }
  db.exec('CREATE TABLE IF NOT EXISTS league_season (one INTEGER PRIMARY KEY, day INTEGER NOT NULL)');
  // Tugagan liga natijasi: o'yinchi onlayn bo'lib, ko'rib chiqquncha saqlanadi
  db.exec('CREATE TABLE IF NOT EXISTS lg_results (user_id INTEGER PRIMARY KEY, data TEXT NOT NULL)');
  const resGet = db.prepare('SELECT data FROM lg_results WHERE user_id = ?');
  const resPut = db.prepare('INSERT OR REPLACE INTO lg_results (user_id, data) VALUES (?, ?)');
  const resDel = db.prepare('DELETE FROM lg_results WHERE user_id = ?');
  const today = () => Math.floor((Date.now() + TZ) / DAY);
  const members = 'SELECT id, name, avatar img, stars value FROM users WHERE lg_day = ? AND league = ? AND lg_no = ? ORDER BY stars DESC, lg_at, id';

  const checkSeason = db.transaction(() => {
    const row = db.prepare('SELECT day FROM league_season WHERE one = 1').get(), d = today();
    if (row && row.day === d) return;
    if (row) {
      for (const g of db.prepare('SELECT DISTINCT league, lg_no FROM users WHERE lg_day = ?').all(row.day)) {
        const list = db.prepare(members).all(row.day, g.league, g.lg_no);
        list.forEach((u, i) => {
          if (i < 10 && u.value > 0) q.addHearts.run(PRIZES[i], u.id);
          const next = i < 4 && u.value > 0 ? Math.min(TOP, g.league + 1) : i < 10 ? g.league : Math.max(0, g.league - 1);
          db.prepare('UPDATE users SET league = ? WHERE id = ?').run(next, u.id);
          const old = resGet.get(u.id);                       // ko'rilmagan eski sovg'a yo'qolmaydi
          resPut.run(u.id, JSON.stringify({
            league: g.league, next, place: i + 1, points: u.value,
            hearts: i < 10 && u.value > 0 ? PRIZES[i] : 0,
            gifts: (i < 4 && u.value > 0) || !!(old && JSON.parse(old.data).gifts),
            rows: list.map(r => ({ id: r.id, name: r.name, img: r.img, value: r.value, me: r.id === u.id }))
          }));
        });
      }
      db.prepare('UPDATE users SET stars = 0, league_kisses = 0, lg_extra = 0, x2_until = 0, lg_base = kisses + lg_sent').run();
    }
    db.prepare('INSERT OR REPLACE INTO league_season (one, day) VALUES (1, ?)').run(d);
  });

  // Liga sharti: o'pishlar + boshqaga yuborilgan sovg'alar
  const done = u => Math.max(0, u.kisses + u.lg_sent - u.lg_base);
  const addSent = db.prepare('UPDATE users SET lg_sent = lg_sent + ? WHERE id = ?');
  function giftSent(id, n = 1) { addSent.run(n, id); join(id); }

  // Liga ochilgan (shu mavsumda 5 ta o'pish yoki sovg'a) o'yinchini bugungi guruhga qo'shadi
  function join(id) {
    checkSeason();
    const u = q.get.get(id), d = today();
    if (!u || done(u) < OPEN_KISSES) return null;
    if (u.lg_day === d) return u;
    const n = db.prepare('SELECT COUNT(*) c FROM users WHERE lg_day = ? AND league = ?').get(d, u.league).c;
    db.prepare('UPDATE users SET lg_day = ?, lg_no = ?, lg_at = ? WHERE id = ?').run(d, Math.floor(n / GROUP), Date.now(), id);
    return q.get.get(id);
  }
  const give = (id, n) => db.prepare('UPDATE users SET stars = stars + ?, lg_at = ? WHERE id = ?').run(n, Date.now(), id);
  const mult = u => u.x2_until > Date.now() ? 2 : 1;
  function addPts(id, n) { const u = join(id); if (u) give(id, n * mult(u)); }          // sovg'a va musiqa
  function kissPts(id) {                                                                // o'pich: limitgacha
    const u = join(id); if (!u) return;
    const n = Math.min(mult(u), LIMIT + u.lg_extra - u.league_kisses);
    if (n <= 0) return;
    db.prepare('UPDATE users SET league_kisses = league_kisses + ? WHERE id = ?').run(n, id);
    give(id, n);
  }

  // Natija birinchi marta ko'rsatilganda sovg'alar 3 kunga ochiladi (kech kirgan ham yo'qotmaydi)
  const takeResult = db.transaction(id => {
    const row = resGet.get(id);
    if (!row) return null;
    const r = JSON.parse(row.data);
    if (r.gifts && !r.until) {
      r.until = Date.now() + 3 * DAY;
      db.prepare('UPDATE users SET lg_gifts = ? WHERE id = ?').run(r.until, id);
      resPut.run(id, JSON.stringify(r));
    }
    return r;
  });

  function view(id) {
    join(id);
    const result = takeResult(id), u = q.get.get(id);
    const open = done(u) >= OPEN_KISSES;
    return {
      result, open, done: Math.min(done(u), OPEN_KISSES), league: u.league,
      rows: open ? db.prepare(members).all(u.lg_day, u.league, u.lg_no).map(r => ({ ...r, me: r.id === id })) : [],
      endsIn: DAY - (Date.now() + TZ) % DAY, x2: Math.max(0, u.x2_until - Date.now()), gifts: Math.max(0, u.lg_gifts - Date.now()),
      boosters: { double: u.b_double, kiss: u.b_kiss, plus5: u.b_plus5 },
      limit: LIMIT + u.lg_extra, used: u.league_kisses, points: u.stars
    };
  }
  app.post('/api/league', auth, (req, res) => res.json(q.get.get(req.tg.id) ? view(req.tg.id) : null));
  app.post('/api/league-seen', auth, (req, res) => { resDel.run(req.tg.id); res.json({ ok: true }); });
  app.post('/api/booster', auth, (req, res) => {
    const id = req.tg.id, kind = req.body && req.body.kind, u = join(id);
    const col = { double: 'b_double', kiss: 'b_kiss', plus5: 'b_plus5' }[kind];
    if (!u || !col || u[col] <= 0 || (kind === 'double' && u.x2_until > Date.now())) return res.status(400).json({ error: 'not_allowed' });
    db.prepare(`UPDATE users SET ${col} = ${col} - 1 WHERE id = ?`).run(id);
    if (kind === 'double') db.prepare('UPDATE users SET x2_until = ? WHERE id = ?').run(Date.now() + 300000, id);
    else if (kind === 'kiss') db.prepare('UPDATE users SET lg_extra = lg_extra + 10 WHERE id = ?').run(id);
    else give(id, 5);                                                                   // ×2 va limit ta'sir qilmaydi
    res.json(view(id));
  });
  setInterval(() => checkSeason(), 10000).unref();
  return { addPts, kissPts, checkSeason, giftSent };
};
