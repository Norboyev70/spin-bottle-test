'use strict';
// Season pass: hammasi serverda hisoblanadi
module.exports = function setupSeason({ app, auth, db, q, state }) {
  const DAYS = 35, PRICE = 1000, LEVELS = 35, LATE_FROM = 33, LATE_DAYS = 3;   // o'zgartirish shu yerdan
  const EPOCH = Date.UTC(2027, 0, 1) / 1000 - DAYS * 86400, LEN = DAYS * 86400;
  // Mavsum o'zi qayta boshlanmaydi: keyingisini faqat bosh admin ochadi
  const SUPER = Number(process.env.SUPER_ID) || 8711342484;
  const now = () => Math.floor(Date.now() / 1000);
  const CUR = `(SELECT n FROM season_run WHERE start <= CAST(strftime('%s','now') AS INTEGER) AND start + ${LEN} > CAST(strftime('%s','now') AS INTEGER) ORDER BY n DESC LIMIT 1)`;
  db.exec('CREATE TABLE IF NOT EXISTS season_run (n INTEGER PRIMARY KEY, start INTEGER NOT NULL)');
  db.prepare('INSERT OR IGNORE INTO season_run VALUES (0, ?)').run(EPOCH);   // joriy mavsum 1-yanvarda tugaydi
  const lastRun = () => db.prepare('SELECT n, start FROM season_run WHERE start <= ? ORDER BY n DESC LIMIT 1').get(now());
  const nextRun = () => db.prepare('SELECT n, start FROM season_run WHERE start > ? ORDER BY n LIMIT 1').get(now());
  const cur = () => { const r = lastRun(); return r && now() < r.start + LEN ? r : null; };
  db.exec(`CREATE TABLE IF NOT EXISTS season_user (season INTEGER, user_id INTEGER, stars INTEGER NOT NULL DEFAULT 0, premium INTEGER NOT NULL DEFAULT 0, bonus INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (season, user_id));
    CREATE TABLE IF NOT EXISTS season_claim (season INTEGER, user_id INTEGER, level INTEGER, side TEXT, PRIMARY KEY (season, user_id, level, side));
    DROP TRIGGER IF EXISTS season_stars;
    CREATE TRIGGER season_stars AFTER UPDATE OF stars ON users WHEN NEW.stars > OLD.stars BEGIN
      INSERT OR IGNORE INTO season_user (season, user_id) SELECT ${CUR}, NEW.id WHERE ${CUR} IS NOT NULL;
      UPDATE season_user SET stars = stars + NEW.stars - OLD.stars WHERE user_id = NEW.id AND season = ${CUR};
    END;
    CREATE TABLE IF NOT EXISTS season_flag (one INTEGER PRIMARY KEY);
    DROP TRIGGER IF EXISTS season_daily;
    CREATE TRIGGER season_daily AFTER UPDATE OF daily_at, streak_at ON users WHEN NEW.hearts > OLD.hearts AND EXISTS (SELECT 1 FROM season_user WHERE user_id = NEW.id AND premium = 1 AND season = ${CUR}) BEGIN
      UPDATE users SET hearts = hearts + NEW.hearts - OLD.hearts WHERE id = NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS after_start AFTER INSERT ON users BEGIN UPDATE users SET b_slap = b_slap + 10, b_passion = b_passion + 10 WHERE id = NEW.id; END;`);
  if (db.prepare('INSERT OR IGNORE INTO season_flag VALUES (1)').run().changes) db.exec('UPDATE users SET b_slap = b_slap + 10, b_passion = b_passion + 10');

  const COL = { heart: 'hearts', smile: 'smile_wallet', double: 'b_double', kiss: 'b_kiss', plus5: 'b_plus5', slap: 'b_slap', passion: 'b_passion' };
  const list = a => a.split(' ').map(x => { const [k, n] = x.split(':'); return [k, Number(n)]; });
  const FREE = list('kiss:2 double:1 plus5:1 passion:5 slap:3 heart:10 smile:5 kiss:2 double:1 plus5:1 passion:5 slap:3 heart:10 smile:5 kiss:2 double:1 plus5:1 passion:5 slap:3 heart:10 smile:5 kiss:2 double:1 plus5:1 passion:5 slap:3 heart:10 smile:5 passion:5 slap:3 kiss:2 double:2 smile:10 heart:40 smile:25');
  const PREM = list('heart:100 smile:10 pink:1 blue:1 heart:75 pink:1 blue:1 heart:100 smile:10 pink:1 blue:1 heart:75 pink:1 blue:1 heart:100 smile:10 pink:1 blue:1 heart:75 pink:1 blue:1 heart:100 smile:10 pink:1 blue:1 heart:75 pink:1 blue:1 frame:1 smile:15 heart:125 smile:30 heart:175 smile:45 heart:225');
  const CHEST = { pink: [['passion', 7], ['slap', 3]], blue: [['double', 2], ['kiss', 3], ['plus5', 1]] };   // sandiqdagi HAMMASI beriladi
  const need = l => 10 + (l - 1) * 7;   // l-darajaga chiqish uchun yulduz
  const total = Array.from({ length: LEVELS }, (_, i) => need(i + 1)).reduce((a, b) => a + b, 0);
  const row = (s, id) => db.prepare('SELECT * FROM season_user WHERE season = ? AND user_id = ?').get(s, id) || { stars: 0, premium: 0, bonus: 0 };
  const give = (id, [k, n]) => db.prepare(`UPDATE users SET ${COL[k]} = ${COL[k]} + ? WHERE id = ?`).run(n, id);
  const bonusOf = r => r.premium ? Math.min(100, Math.max(0, Math.floor((r.stars - total) / 50))) : 0;

  function view(id) {
    const run = cur(), last = lastRun(), next = nextRun();
    const s = run ? run.n : -1, prevId = run ? run.n - 1 : last ? last.n : -1;
    const r = row(s, id), prev = row(prevId, id), end = run ? (run.start + LEN) * 1000 : 0;
    let level = 0, left = r.stars;
    while (level < LEVELS && left >= need(level + 1)) left -= need(++level);
    const u = q.get.get(id);
    // har kuni ko'pi bilan bitta daraja: N-daraja mavsumning N-kunidan oldin ochilmaydi
    const day = run ? Math.floor((now() - run.start) / 86400) + 1 : 0;
    const wait = level > day;
    if (wait) level = day;
    return { open: !!run, admin: id === SUPER, opensAt: next ? next.start * 1000 : 0, level, day, wait, have: left, need: level < LEVELS ? need(level + 1) : 0, premium: !!r.premium, price: PRICE, ends: end, late: LATE_FROM, lateAt: end - LATE_DAYS * 86400000,
      free: FREE, prem: PREM, chest: CHEST, claimed: db.prepare('SELECT level, side FROM season_claim WHERE season = ? AND user_id = ?').all(s, id).map(c => c.side + c.level),
      bonus: bonusOf(r), lastBonus: prev.bonus ? 0 : bonusOf(prev), after: { slap: u.b_slap, passion: u.b_passion }, state: state(id) };
  }
  const claim = db.transaction((id, level, side) => {
    const v = view(id), item = (side === 'p' ? PREM : FREE)[level - 1];
    if (!v.open || !item || item[0] === 'frame' || level > v.level || (side === 'p' && !v.premium) || (level >= LATE_FROM && Date.now() < v.lateAt)) return null;
    if (!db.prepare('INSERT OR IGNORE INTO season_claim VALUES (?,?,?,?)').run(cur().n, id, level, side === 'p' ? 'p' : 'f').changes) return null;
    const box = CHEST[item[0]];
    const got = box ? box.map(([k, n]) => [k, n * item[1]]) : [item];
    got.forEach(x => give(id, x));
    return got;
  });
  // TODO: to'lov usuli tanlangach, season_user.premium = 1 shu yerda yoqiladi
  const bonus = db.transaction(id => {
    const run = cur(), last = lastRun(), prevId = run ? run.n - 1 : last ? last.n : -1;
    const n = bonusOf(row(prevId, id));
    if (n && db.prepare('UPDATE season_user SET bonus = 1 WHERE season = ? AND user_id = ? AND bonus = 0').run(prevId, id).changes) give(id, ['heart', n]);
  });
  // yangi mavsumni hozir yoki 1-7 kundan keyin ochish
  const open = db.transaction((id, days) => {
    if (id !== SUPER || cur() || !Number.isInteger(days) || days < 0 || days > 7) return false;
    db.prepare('DELETE FROM season_run WHERE start > ?').run(now());
    const n = db.prepare('SELECT COALESCE(MAX(n), -1) + 1 AS n FROM season_run').get().n;
    db.prepare('INSERT INTO season_run VALUES (?, ?)').run(n, now() + days * 86400);
    return true;
  });
  const has = (req, res, next) => q.get.get(req.tg.id) ? next() : res.status(404).json({ error: 'no user' });
  const route = (path, fn) => app.post('/api/' + path, auth, has, (req, res) => { const extra = fn(req.tg.id, req.body || {}); res.json({ ...view(req.tg.id), ...extra }); });
  // Buyurtma ramkalar: faqat egasi taqa oladi, faqat bosh admin beradi/oladi
  db.exec('CREATE TABLE IF NOT EXISTS custom_frame (id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER NOT NULL, img TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1)');
  let ver = Date.now();
  const off = owner => db.prepare('UPDATE custom_frame SET active = 0 WHERE owner = ?').run(owner);
  const frames = (path, fn) => app.post('/api/' + path, auth, (req, res) => {
    const id = req.tg.id, b = req.body || {}, ok = fn(id, b) !== false;
    const same = path === 'frames' && b.v === ver;
    res.json({ ok, v: ver, admin: id === SUPER, mine: db.prepare('SELECT id, active FROM custom_frame WHERE owner = ?').all(id),
      worn: same ? null : db.prepare('SELECT owner, img FROM custom_frame WHERE active = 1').all(),
      all: id === SUPER ? db.prepare('SELECT id, owner FROM custom_frame ORDER BY id DESC').all() : [] });
  });
  frames('frames', () => true);
  frames('frame-give', (id, b) => {
    const owner = Number(b.owner);
    if (id !== SUPER || !Number.isSafeInteger(owner) || owner <= 0 || typeof b.img !== 'string' || b.img.length > 90000 || !/^data:image\/(png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.img)) return false;
    off(owner); db.prepare('INSERT INTO custom_frame (owner, img) VALUES (?, ?)').run(owner, b.img); ver++;
  });
  frames('frame-del', (id, b) => { if (id !== SUPER) return false; db.prepare('DELETE FROM custom_frame WHERE id = ?').run(Number(b.id)); ver++; });
  frames('frame-wear', (id, b) => {
    const f = Number(b.id);
    if (f && !db.prepare('SELECT 1 FROM custom_frame WHERE id = ? AND owner = ?').get(f, id)) return false;   // begona ramka taqilmaydi
    off(id); if (f) db.prepare('UPDATE custom_frame SET active = 1 WHERE id = ?').run(f); ver++;
  });
  // Bosh admin o'yinchiga yurak yoki smayl qo'shib beradi
  app.post('/api/admin-add', auth, (req, res) => {
    const b = req.body || {}, n = Number(b.n), col = b.kind === 'heart' ? 'hearts' : b.kind === 'smile' ? 'smile_wallet' : null;
    const ok = req.tg.id === SUPER && !!col && Number.isInteger(n) && n > 0 && n <= 100000 &&
      !!db.prepare(`UPDATE users SET ${col} = COALESCE(${col}, 0) + ? WHERE id = ?`).run(n, Number(b.userId)).changes;
    res.json({ ok });
  });
  route('season', () => ({}));
  route('season-open', (id, b) => ({ opened: open(id, Number(b.days)) }));
  route('season-claim', (id, b) => ({ got: claim(id, Number(b.level), b.side) }));
  route('season-bonus', id => { bonus(id); return {}; });
  route('after-use', (id, b) => {
    const col = b.kind === 'slap' ? 'b_slap' : b.kind === 'passion' ? 'b_passion' : null;
    return { ok: !!col && !!db.prepare(`UPDATE users SET ${col} = ${col} - 1 WHERE id = ? AND ${col} > 0`).run(id).changes };
  });
};
