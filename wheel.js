'use strict';
// Omad g'ildiragi: natija faqat serverda tanlanadi
module.exports = function setupWheel({ app, auth, db, q, state }) {
  // [tur, miqdor, og'irlik (jami 10000)]. index.html dagi PRIZES bilan bir xil tartibda
  const S = [['double',1,900],['smile',5,1200],['heart',25,300],['kiss',1,700],['dice',3,250],['heart',100,50],['slap',3,800],['smile',10,700],
             ['heart',5,900],['plus5',1,700],['smile',3,1090],['dice',1,900],['heart',1000,2],['passion',3,600],['smile',25,209],['heart',3,699]];
  const COL = { heart: 'hearts', smile: 'smile_wallet', double: 'b_double', kiss: 'b_kiss', plus5: 'b_plus5', dice: 'wheel_n', slap: 'b_slap', passion: 'b_passion' };
  const PACKS = { 1: 5, 5: 20, 15: 45, 50: 150, 300: 900 };
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'wheel_n')) db.exec('ALTER TABLE users ADD COLUMN wheel_n INTEGER NOT NULL DEFAULT 0');
  for (const c of ['b_slap', 'b_passion'])
    if (!db.prepare('PRAGMA table_info(users)').all().some(x => x.name === c)) db.exec(`ALTER TABLE users ADD COLUMN ${c} INTEGER NOT NULL DEFAULT 0`);
  db.exec('CREATE TABLE IF NOT EXISTS wheel_jackpot (one INTEGER PRIMARY KEY, name TEXT, img TEXT)');
  const view = id => ({ chances: q.get.get(id).wheel_n, winner: db.prepare('SELECT name, img FROM wheel_jackpot').get() || null, state: state(id) });
  const total = S.reduce((a, s) => a + s[2], 0);
  const spin = db.transaction(id => {
    if (!db.prepare('UPDATE users SET wheel_n = wheel_n - 1 WHERE id = ? AND wheel_n > 0').run(id).changes) return -1;
    let r = Math.random() * total, i = 0;
    while (i < S.length - 1 && (r -= S[i][2]) >= 0) i++;
    const [kind, n] = S[i];
    db.prepare(`UPDATE users SET ${COL[kind]} = ${COL[kind]} + ? WHERE id = ?`).run(n, id);
    if (n === 1000) db.prepare('INSERT OR REPLACE INTO wheel_jackpot SELECT 1, name, avatar FROM users WHERE id = ?').run(id);
    return i;
  });
  const has = (req, res, next) => q.get.get(req.tg.id) ? next() : res.status(404).json({ error: 'no user' });
  app.post('/api/wheel', auth, has, (req, res) => res.json(view(req.tg.id)));
  app.post('/api/wheel-spin', auth, has, (req, res) => {
    const i = spin(req.tg.id);
    res.json({ index: i, ...view(req.tg.id) });
  });
  app.post('/api/wheel-buy', auth, has, (req, res) => {
    const id = req.tg.id, n = Number(req.body && req.body.n), price = PACKS[n];
    const ok = price && db.prepare('UPDATE users SET hearts = hearts - ?, wheel_n = wheel_n + ? WHERE id = ? AND hearts >= ?').run(price, n, id, price).changes;
    res.json({ ok: !!ok, ...view(id) });
  });
};
