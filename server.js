'use strict';
require('dotenv').config();
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const Database = require('better-sqlite3');

const env = process.env;
const BOT_TOKEN = env.BOT_TOKEN || '';
const BOT_USERNAME = env.BOT_USERNAME || '';
const APP_SHORT_NAME = env.APP_SHORT_NAME || '';
const PORT = Number(env.PORT) || 3000;
const START_HEARTS = Number(env.START_HEARTS ?? 10000);
const KISS_TARGET = Number(env.REF_KISS_TARGET) || 50;
const REWARD = Number(env.REF_REWARD) || 20;
const REWARD_PREMIUM = Number(env.REF_REWARD_PREMIUM) || 50;
const DAILY_REWARD = Number(env.DAILY_REWARD) || 10;
const DEV_MODE = env.DEV_MODE === '1';
const DAY = 24 * 3600 * 1000;
const ADMIN_ID = Number(env.ADMIN_ID) || 8711342484;          // Bosh lider

if (!DEV_MODE && !BOT_TOKEN) { console.error('BOT_TOKEN yozilmagan (.env faylini tekshiring)'); process.exit(1); }
if (DEV_MODE) console.warn('⚠️  DEV_MODE yoqilgan: autentifikatsiya o\'chirilgan. Internetda ISHLATMANG!');

// ---------- Baza ----------
const db = new Database(env.DB_FILE || './data.sqlite');
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT, is_premium INTEGER NOT NULL DEFAULT 0,
  hearts INTEGER NOT NULL, kisses INTEGER NOT NULL DEFAULT 0,
  daily_at INTEGER NOT NULL DEFAULT 0,
  referrer_id INTEGER, referral_rewarded INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS referrals (
  invitee_id INTEGER PRIMARY KEY, inviter_id INTEGER NOT NULL,
  reward INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS kiss_events (user_id INTEGER NOT NULL, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_kiss_ts ON kiss_events(ts, user_id);
CREATE INDEX IF NOT EXISTS idx_users_referrer ON users(referrer_id);
CREATE INDEX IF NOT EXISTS idx_ref_inviter ON referrals(inviter_id);
`);
for (const [col, def] of [['stars', 'INTEGER NOT NULL DEFAULT 0'], ['avatar', 'TEXT'], ['music', 'INTEGER NOT NULL DEFAULT 0'], ['smiles', 'INTEGER NOT NULL DEFAULT 0'], ['gender', 'TEXT'], ['age', 'INTEGER'], ['smile_wallet', 'INTEGER NOT NULL DEFAULT 0']]) {
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${def}`);
}
db.exec(`
CREATE TABLE IF NOT EXISTS admins (id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS bans (id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS reports (rid INTEGER PRIMARY KEY AUTOINCREMENT, reporter_id INTEGER NOT NULL, target_id INTEGER NOT NULL, kind TEXT NOT NULL, ts INTEGER NOT NULL, UNIQUE (reporter_id, target_id, kind));
CREATE TABLE IF NOT EXISTS admin_log (ts INTEGER NOT NULL, by_id INTEGER NOT NULL, text TEXT NOT NULL);
`);
db.exec('CREATE TABLE IF NOT EXISTS gift_counts (user_id INTEGER NOT NULL, icon TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, icon))');
// Admin bergan yurak: Lider tasdiqlamaguncha qo'shilmaydi
db.exec('CREATE TABLE IF NOT EXISTS heart_requests (rid INTEGER PRIMARY KEY AUTOINCREMENT, by_id INTEGER NOT NULL, target_id INTEGER NOT NULL, delta INTEGER NOT NULL, ts INTEGER NOT NULL)');
const giftsTotalOf = id => db.prepare('SELECT COALESCE(SUM(n), 0) v FROM gift_counts WHERE user_id = ?').get(id).v;
const isBanned = id => !!db.prepare('SELECT 1 FROM bans WHERE id = ?').get(id);
const roleOf = id => id === ADMIN_ID ? 'super' : db.prepare('SELECT 1 FROM admins WHERE id = ?').get(id) ? 'admin' : 'user';
// Ism HTML yoki JS kodini buzmasligi uchun tozalanadi (apostrof ’ ga almashadi)
const cleanName = v => String(v || '').replace(/['`]/g, '’').replace(/&/g, '＆').replace(/[<>"\\\u0000-\u001f]/g, '').trim().slice(0, 64);
const cleanUrl = v => /^https:\/\/[^\s"'<>`\\]+$/.test(String(v || '')) ? String(v) : null;
const q = {
  get: db.prepare('SELECT * FROM users WHERE id = ?'),
  setProfile: db.prepare('UPDATE users SET gender = ?, age = ? WHERE id = ?'),
  insert: db.prepare('INSERT INTO users (id,name,is_premium,hearts,referrer_id,created_at,avatar) VALUES (?,?,?,?,?,?,?)'),
  touch: db.prepare('UPDATE users SET name = ?, is_premium = ?, avatar = ? WHERE id = ?'),
  kissEv: db.prepare('INSERT INTO kiss_events (user_id, ts) VALUES (?, ?)'),
  addStars: db.prepare('UPDATE users SET stars = stars + ? WHERE id = ?'),
  kiss: db.prepare('UPDATE users SET kisses = kisses + 1 WHERE id = ?'),
  setHearts: db.prepare('UPDATE users SET hearts = ? WHERE id = ?'),
  addHearts: db.prepare('UPDATE users SET hearts = hearts + ? WHERE id = ?'),
  daily: db.prepare('UPDATE users SET hearts = hearts + ?, daily_at = ? WHERE id = ?'),
  markRewarded: db.prepare('UPDATE users SET referral_rewarded = 1 WHERE id = ?'),
  addRef: db.prepare('INSERT OR IGNORE INTO referrals (invitee_id,inviter_id,reward,created_at) VALUES (?,?,?,?)'),
  invited: db.prepare('SELECT COUNT(*) c FROM users WHERE referrer_id = ?'),
  earned: db.prepare('SELECT COALESCE(SUM(reward),0) s FROM referrals WHERE inviter_id = ?')
};

// ---------- Telegram initData tekshiruvi ----------
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
function verifyInitData(initData) {
  if (!initData || !BOT_TOKEN) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const str = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const calc = crypto.createHmac('sha256', secret).update(str).digest('hex');
  const a = Buffer.from(calc, 'hex'), b = Buffer.from(hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const age = Date.now() / 1000 - Number(p.get('auth_date') || 0);
  if (!(age >= -60 && age < DAY)) return null;                // 24 soatdan eski ma'lumot qabul qilinmaydi
  try { const user = JSON.parse(p.get('user')); return user && user.id ? user : null; } catch { return null; }
}
function auth(req, res, next) {
  let user = verifyInitData(req.get('X-Init-Data'));
  if (!user && DEV_MODE && req.get('X-Dev-User')) {
    user = { id: Number(req.get('X-Dev-User')), first_name: 'Dev' + req.get('X-Dev-User'), is_premium: req.get('X-Dev-Premium') === '1' };
  }
  if (!user || !Number.isFinite(user.id)) return res.status(401).json({ error: 'unauthorized' });
  if (isBanned(user.id)) return res.status(403).json({ error: 'banned' });
  req.tg = user; next();
}

// ---------- Yordamchilar ----------
const linkFor = id => `https://t.me/${BOT_USERNAME}${APP_SHORT_NAME ? '/' + APP_SHORT_NAME : ''}?startapp=ref_${id}`;
function state(id) {
  const u = q.get.get(id);
  return {
    hearts: u.hearts, smileWallet: u.smile_wallet, role: roleOf(id), kisses: u.kisses, stars: u.stars, gender: u.gender || null, age: u.age || null,
    rank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE stars > ?').get(u.stars).c,
    invited: q.invited.get(id).c, earned: q.earned.get(id).s,
    link: linkFor(id), dailyReadyAt: u.daily_at ? u.daily_at + DAY : 0,
    music: u.music || 0, smiles: u.smiles || 0,
    musicRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE music > ?').get(u.music || 0).c,
    kissRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE kisses > ?').get(u.kisses || 0).c,
    smileRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE smiles > ?').get(u.smiles || 0).c,
    giftsTotal: giftsTotalOf(id),
    collect: db.prepare('SELECT COALESCE(SUM(value), 0) v FROM fans WHERE holder_id = ? AND owner_id <> holder_id').get(id).v,
    likes: (db.prepare('SELECT value - 1 v FROM fans WHERE owner_id = ? AND holder_id IS NOT NULL AND value > 1').get(id) || { v: 0 }).v
  };
}
// Taklif qilingan do'st KISS_TARGET ta o'pishga yetsa, taklif qilgan odamga mukofot (faqat 1 marta)
const rewardIfDue = db.transaction(invitee => {
  const u = q.get.get(invitee);
  if (!u || !u.referrer_id || u.referral_rewarded || u.kisses < KISS_TARGET) return;
  if (!q.get.get(u.referrer_id)) return;
  const reward = u.is_premium ? REWARD_PREMIUM : REWARD;
  q.markRewarded.run(invitee);
  q.addRef.run(invitee, u.referrer_id, reward, Date.now());
  q.addHearts.run(reward, u.referrer_id);
});
// Ikki o'yinchi o'pishganda: booster ballari qo'shiladi, referal tekshiriladi (o'pish va 1 ⭐ allaqachon tables.js -> giveKiss da yozilgan)
function awardKiss(id, gain) {
  q.addStars.run(Math.min(6, Math.max(1, gain | 0 || 1)) - 1, id);
  rewardIfDue(id);
}

// ---------- API ----------
const app = express();
app.disable('x-powered-by');
// Xavfsizlik sarlavhalari va umumiy tezlik cheklovi (IP bo'yicha, daqiqada RATE_MAX so'rov)
const RATE_MAX = Number(env.RATE_MAX) || 120;
const rateHits = new Map();
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  const now = Date.now(), ip = req.ip || 'x';
  let h = rateHits.get(ip);
  if (!h || now - h.t > 60000) { h = { t: now, n: 0 }; rateHits.set(ip, h); }
  if (++h.n > RATE_MAX) return res.status(429).json({ error: 'rate_limited' });
  next();
});
setInterval(() => { const cut = Date.now() - 60000; for (const [ip, h] of rateHits) if (h.t < cut) rateHits.delete(ip); }, 60000).unref();
app.use(express.json({ limit: '10kb' }));

// Foydalanuvchini bazaga yozadi / yangilaydi. Referal faqat YANGI o'yinchi uchun hisoblanadi, o'zini o'zi taklif qila olmaydi
function ensureUser(t, startParam) {
  const name = cleanName([t.first_name, t.last_name].filter(Boolean).join(' ') || t.username) || 'Player';
  const photo = cleanUrl(t.photo_url);
  const isPrem = t.is_premium ? 1 : 0;
  const existing = q.get.get(t.id);
  if (!existing) {
    const m = /^ref_(\d{1,15})$/.exec(String(startParam || ''));
    const inviter = m ? Number(m[1]) : null;
    const ok = inviter && inviter !== t.id && q.get.get(inviter);
    q.insert.run(t.id, name, isPrem, START_HEARTS, ok ? inviter : null, Date.now(), photo);
  } else q.touch.run(name, isPrem, photo || existing.avatar || null, t.id);
  return q.get.get(t.id);
}
app.post('/api/me', auth, (req, res) => {
  ensureUser(req.tg, req.body && req.body.start_param);
  res.json(state(req.tg.id));
});

// O'pishlar faqat stoldagi o'yin orqali (tables.js -> awardKiss) yoziladi.
// Sarflangan miqdor yuboriladi (qoldiq emas): orada kelgan mukofot yo'qolmaydi
const spend = db.prepare('UPDATE users SET hearts = hearts - ? WHERE id = ? AND hearts >= ?');
app.post('/api/spend', auth, (req, res) => {
  const id = req.tg.id, n = Math.floor(Number(req.body && req.body.amount));
  if (!q.get.get(id)) return res.status(404).json({ error: 'no user' });
  if (!(n > 0 && n <= 10000000)) return res.status(400).json({ error: 'bad request' });
  if (!spend.run(n, id, n).changes) return res.status(400).json({ error: 'no_hearts', state: state(id) });
  res.json(state(id));
});

// Yangi o'yinchi: jins va yosh (bir marta so'raladi)
app.post('/api/profile', auth, (req, res) => {
  const id = req.tg.id, u = q.get.get(id);
  if (!u) return res.status(404).json({ error: 'no user' });
  const g = (req.body && req.body.gender) || u.gender || null, age = Math.floor(Number(req.body && req.body.age));
  if ((g !== null && g !== 'M' && g !== 'F') || !(age >= 13 && age <= 99)) return res.status(400).json({ error: 'bad profile' });
  q.setProfile.run(g, age, id);
  res.json(state(id));
});

app.post('/api/daily', auth, (req, res) => {
  const id = req.tg.id, u = q.get.get(id);
  if (!u) return res.status(404).json({ error: 'no user' });
  const now = Date.now();
  if (u.daily_at && now - u.daily_at < DAY) return res.json({ ok: false, state: state(id) });
  q.daily.run(DAILY_REWARD, now, id);
  res.json({ ok: true, state: state(id) });
});


// ---------- Reyting jadvallari ----------
const PERIOD_MS = { all: 0, week: 7 * DAY, day: DAY };
app.post('/api/board', auth, (req, res) => {
  const tab = ['kisses', 'hearts', 'stars', 'collect', 'likes', 'music', 'smile'].includes(req.body && req.body.tab) ? req.body.tab : 'kisses';
  const period = PERIOD_MS[req.body && req.body.period] !== undefined ? req.body.period : 'all';
  const limit = Math.min(50, Math.max(1, Number(req.body && req.body.limit) || 10));
  const me = req.tg.id, self = q.get.get(me) || { kisses: 0, hearts: 0, stars: 0, music: 0, smiles: 0 };
  let top, mine, rank;
  if (tab === 'likes') {
    // yoqtirish soni: o'yinchi muxlisi necha marta olingan (birinchi raqam, ya'ni 1, hisobga kirmaydi)
    top = db.prepare('SELECT u.id, u.name, u.avatar img, f.value - 1 v FROM fans f JOIN users u ON u.id = f.owner_id WHERE f.holder_id IS NOT NULL AND f.value > 1 ORDER BY f.value DESC, u.id LIMIT ?').all(limit);
    const mr = db.prepare('SELECT value - 1 v FROM fans WHERE owner_id = ? AND holder_id IS NOT NULL AND value > 1').get(me);
    mine = mr ? mr.v : 0;
    rank = db.prepare('SELECT COUNT(*) + 1 c FROM fans WHERE holder_id IS NOT NULL AND value - 1 > ?').get(mine).c;
  } else if (tab === 'collect') {
    top = db.prepare('SELECT u.id, u.name, u.avatar img, c.v FROM (SELECT holder_id id, SUM(value) v FROM fans WHERE holder_id IS NOT NULL AND owner_id <> holder_id GROUP BY holder_id) c JOIN users u ON u.id = c.id WHERE c.v > 0 ORDER BY c.v DESC, u.id LIMIT ?').all(limit);
    mine = db.prepare('SELECT COALESCE(SUM(value), 0) v FROM fans WHERE holder_id = ? AND owner_id <> holder_id').get(me).v;
    rank = db.prepare('SELECT COUNT(*) + 1 c FROM (SELECT SUM(value) v FROM fans WHERE holder_id IS NOT NULL AND owner_id <> holder_id GROUP BY holder_id) WHERE v > ?').get(mine).c;
  } else if (tab === 'music' || tab === 'smile') {
    const col = tab === 'music' ? 'music' : 'smiles';
    top = db.prepare(`SELECT id, name, avatar img, ${col} v FROM users WHERE ${col} > 0 ORDER BY ${col} DESC, id LIMIT ?`).all(limit);
    mine = self[col];
    rank = db.prepare(`SELECT COUNT(*) + 1 c FROM users WHERE ${col} > ?`).get(mine).c;
  } else if (tab === 'kisses' && period !== 'all') {
    const since = Date.now() - PERIOD_MS[period];
    const cnt = db.prepare('SELECT user_id id, COUNT(*) v FROM kiss_events WHERE ts >= ? GROUP BY user_id');
    top = db.prepare(`SELECT u.id, u.name, u.avatar img, c.v FROM (${cnt.source}) c JOIN users u ON u.id = c.id ORDER BY c.v DESC, u.id LIMIT ?`).all(since, limit);
    mine = db.prepare('SELECT COUNT(*) v FROM kiss_events WHERE user_id = ? AND ts >= ?').get(me, since).v;
    rank = db.prepare('SELECT COUNT(*) + 1 c FROM (SELECT COUNT(*) v FROM kiss_events WHERE ts >= ? GROUP BY user_id) WHERE v > ?').get(since, mine).c;
  } else {
    const col = { kisses: 'kisses', hearts: 'hearts', stars: 'stars' }[tab];     // ro'yxatdan olinadi, SQL'ga tashqi qiymat tushmaydi
    top = db.prepare(`SELECT id, name, avatar img, ${col} v FROM users WHERE ${col} > 0 ORDER BY ${col} DESC, id LIMIT ?`).all(limit);
    mine = self[col];
    rank = db.prepare(`SELECT COUNT(*) + 1 c FROM users WHERE ${col} > ?`).get(mine).c;
  }
  res.json({ tab, period, top: top.map(r => ({ id: r.id, name: r.name, img: r.img, value: r.v, me: r.id === me })), me: { value: mine, rank } });
});

// ---------- Muxlis (yoqtirish) ----------
// Har bir o'yinchida bitta "muxlis" yozuvi bor: owner_id = o'yinchi, holder_id = hozir uni olgan o'yinchi (yo'q bo'lsa NULL).
// Narx = value (muxlik raqami). Olingach yurak qaytmaydi, raqam 1 ga oshadi. Sovg'alar bu jarayonga kirmaydi.
db.exec(`CREATE TABLE IF NOT EXISTS fans (
  owner_id INTEGER PRIMARY KEY,
  holder_id INTEGER,
  value INTEGER NOT NULL DEFAULT 1,
  paid INTEGER NOT NULL DEFAULT 0
);`);
const fanQ = {
  get: db.prepare('SELECT * FROM fans WHERE owner_id = ?'),
  ensure: db.prepare('INSERT OR IGNORE INTO fans (owner_id, holder_id, value) VALUES (?, NULL, 1)'),
  set: db.prepare('UPDATE fans SET holder_id = ?, value = ?, paid = ? WHERE owner_id = ?')
};
// 💞 (collect) yig'indisiga faqat BOSHQALARNING muxlislari kiradi: o'z muxlisini qaytarib olsa (owner_id = holder_id) 💞 ga qo'shilmaydi.
// Olish mumkinmi: o'zida turgan muxlisni qayta olmaydi; o'zingizni (hech kim olmagan) birinchi marta ololmaysiz
function canTake(f, ownerId, me) {
  if (f.holder_id === me) return false;
  if (ownerId === me && !f.holder_id) return false;
  return true;
}
function fanState(ownerId, me) {
  fanQ.ensure.run(ownerId);
  const f = fanQ.get.get(ownerId);
  const h = f.holder_id ? q.get.get(f.holder_id) : null;
  return {
    owner: ownerId,
    value: f.value,
    taken: !!h,
    holder: h ? { id: h.id, name: h.name, img: h.avatar || '' } : null,
    canTake: canTake(f, ownerId, me)
  };
}
// Yurak sarflanadi va boshqa o'yinchining jamiga (col: 'music' yoki 'smiles') qo'shiladi. col faqat ro'yxatdan olinadi.
const spendFor = db.transaction((me, to, amount, col) => {
  const u = q.get.get(me);
  if (!u || u.hearts < amount) return false;
  q.setHearts.run(u.hearts - amount, me);
  db.prepare(`UPDATE users SET ${col} = ${col} + ? WHERE id = ?`).run(amount, to);
  return true;
});
function targetOk(me, to) { return Number.isFinite(to) && to !== me && !!q.get.get(to); }
app.post('/api/music', auth, (req, res) => {
  // Har qanday musiqa xaridi narxi qadar XARIDOR (sizning) musiqa raqamini oshiradi, kimga qo'yilishidan qat'i nazar
  const me = req.tg.id, price = Math.floor(Number(req.body && req.body.price));
  if (!q.get.get(me) || ![5, 9].includes(price)) return res.status(400).json({ error: 'bad request' });
  if (!spendFor(me, me, price, 'music')) return res.status(400).json({ error: 'no_hearts', state: state(me) });
  res.json({ ok: true, state: state(me) });
});
// Smayl: avval yurakka paket sotib olinadi, keyin har yuborishda smayl balansidan yechiladi
const BUNDLES = { 450: 180, 75: 30, 25: 10, 10: 5, 3: 2 };     // smayl soni: narxi (❤️)
const spendSmile = db.prepare('UPDATE users SET smile_wallet = smile_wallet - ? WHERE id = ? AND smile_wallet >= ?');
app.post('/api/smile-buy', auth, (req, res) => {
  const me = req.tg.id, n = Number(req.body && req.body.n), price = BUNDLES[n];
  if (!q.get.get(me) || !price) return res.status(400).json({ error: 'bad request' });
  const ok = db.prepare('UPDATE users SET hearts = hearts - ?, smile_wallet = smile_wallet + ? WHERE id = ? AND hearts >= ?').run(price, n, me, price).changes;
  if (!ok) return res.status(400).json({ error: 'no_hearts', state: state(me) });
  res.json({ ok: true, state: state(me) });
});
app.post('/api/smile-spend', auth, (req, res) => {
  const me = req.tg.id, n = Number(req.body && req.body.n);
  if (!q.get.get(me) || ![1, 2, 3].includes(n)) return res.status(400).json({ error: 'bad request' });
  // Stiker (o'z simayl) yuborilganda ham yuboruvchining smiles hisobi oshadi (profil va reytingga tushadi)
  const spent = db.transaction(() => {
    if (!spendSmile.run(n, me, n).changes) return false;
    db.prepare('UPDATE users SET smiles = smiles + 1 WHERE id = ?').run(me);
    return true;
  })();
  if (!spent) return res.status(400).json({ error: 'no_smiles', state: state(me) });
  res.json({ ok: true, state: state(me) });
});
const sendSmile = db.transaction((me, to) => {
  if (!spendSmile.run(1, me, 1).changes) return false;
  db.prepare('UPDATE users SET smiles = smiles + 1 WHERE id = ?').run(me);   // smayl yuborgan odamning o'ziga yoziladi
  return true;
});
app.post('/api/smile', auth, (req, res) => {
  const me = req.tg.id, to = Math.floor(Number(req.body && req.body.to));
  if (!q.get.get(me) || !targetOk(me, to)) return res.status(400).json({ error: 'bad request' });
  if (!sendSmile(me, to)) return res.status(400).json({ error: 'no_smiles', state: state(me) });
  res.json({ ok: true, state: state(me) });
});
// Lab sovg'asi: narxini server yechadi, qabul qiluvchiga o'pish va 1 ⭐ yoziladi (referal mukofotini ishga tushirmaydi)
const LIP_GIFTS = { png_lipsheart: 8, png_kisspink: 2, png_kissglossy: 2 };
db.exec(`CREATE TABLE IF NOT EXISTS lip_pending (pid INTEGER PRIMARY KEY AUTOINCREMENT, from_id INTEGER NOT NULL, to_id INTEGER NOT NULL, ts INTEGER NOT NULL);`);
// To'lov darhol yechiladi va "kutilayotgan o'pich" yoziladi; o'pishning o'zi sovg'a yuzga tushganda hisoblanadi
const lipGift = db.transaction((me, to, price) => {
  if (!spend.run(price, me, price).changes) return null;
  return Number(db.prepare('INSERT INTO lip_pending (from_id, to_id, ts) VALUES (?,?,?)').run(me, to, Date.now()).lastInsertRowid);
});
app.post('/api/gift-kiss', auth, (req, res) => {
  const me = req.tg.id, to = Math.floor(Number(req.body && req.body.to)), price = LIP_GIFTS[req.body && req.body.gift];
  if (!price || !q.get.get(me) || !targetOk(me, to)) return res.status(400).json({ error: 'bad request' });
  const pid = lipGift(me, to, price);
  if (!pid) return res.status(400).json({ error: 'no_hearts', state: state(me) });
  res.json({ ok: true, pid, state: state(me) });
});
// Yuzga tushmagan (eskirgan) kutilayotgan o'pichlarni tozalash: 1 soatdan eski yozuvlar o'chiriladi
const purgeLip = db.prepare('DELETE FROM lip_pending WHERE ts < ?');
purgeLip.run(Date.now() - 3600 * 1000);
setInterval(() => purgeLip.run(Date.now() - 3600 * 1000), 10 * 60 * 1000).unref();
// Sovg'a yuzga tushganda: faqat o'sha sovg'ani yuborgan odam, har bir to'lov uchun bir marta o'pish yoziladi
const lipLand = db.transaction((me, pid) => {
  const row = db.prepare('SELECT to_id FROM lip_pending WHERE pid = ? AND from_id = ?').get(pid, me);
  if (!row) return false;
  db.prepare('DELETE FROM lip_pending WHERE pid = ?').run(pid);
  q.kiss.run(row.to_id); q.kissEv.run(row.to_id, Date.now()); q.addStars.run(1, row.to_id);
  return row.to_id;
});
app.post('/api/gift-kiss-land', auth, (req, res) => {
  const me = req.tg.id, pid = Math.floor(Number(req.body && req.body.pid));
  const to = pid > 0 && lipLand(me, pid);
  if (!to) return res.status(400).json({ error: 'bad request' });
  tablesApi.refreshKisses(to);
  res.json({ ok: true, state: state(me) });
});
const takeFan = db.transaction((ownerId, me) => {
  fanQ.ensure.run(ownerId);
  const f = fanQ.get.get(ownerId);
  if (!canTake(f, ownerId, me)) return { ok: false, reason: 'not_allowed' };
  const u = q.get.get(me);
  if (!u) return { ok: false, reason: 'no_user' };
  const cost = f.value;
  if (u.hearts < cost) return { ok: false, reason: 'no_hearts' };
  q.setHearts.run(u.hearts - cost, me);
  fanQ.set.run(me, f.value + 1, cost, ownerId);   // olgan odamning jamiga cost qo'shiladi; oldingi egasi o'sha miqdorni yo'qotadi (jami hisobdan)
  return { ok: true, cost };
});
app.post('/api/fan', auth, (req, res) => {
  const ownerId = Math.floor(Number(req.body && req.body.id));
  if (!q.get.get(ownerId)) return res.status(404).json({ error: 'no target' });
  res.json(fanState(ownerId, req.tg.id));
});
app.post('/api/admire', auth, (req, res) => {
  const me = req.tg.id;
  const ownerId = Math.floor(Number(req.body && req.body.id));
  if (!q.get.get(me)) return res.status(404).json({ error: 'no user' });
  if (!q.get.get(ownerId)) return res.status(404).json({ error: 'no target' });
  const r = takeFan(ownerId, me);
  const body = { fan: fanState(ownerId, me), state: state(me) };
  if (!r.ok) return res.status(400).json(Object.assign({ error: r.reason }, body));
  res.json(Object.assign({ ok: true, cost: r.cost }, body));
});

// Profil ma'lumoti (boshqa o'yinchi): reyting jadvallari bilan bir xil formulalar
app.post('/api/player', auth, (req, res) => {
  const me = req.tg.id, id = Math.floor(Number(req.body && req.body.id));
  const u = q.get.get(id);
  if (!u) return res.status(404).json({ error: 'no target' });
  const collect = db.prepare('SELECT COALESCE(SUM(value), 0) v FROM fans WHERE holder_id = ? AND owner_id <> holder_id').get(id).v;
  const collectRank = db.prepare('SELECT COUNT(*) + 1 c FROM (SELECT SUM(value) v FROM fans WHERE holder_id IS NOT NULL AND owner_id <> holder_id GROUP BY holder_id) WHERE v > ?').get(collect).c;
  fanQ.ensure.run(id);
  const fv = fanQ.get.get(id).value;
  const likesRank = db.prepare('SELECT COUNT(*) + 1 c FROM fans WHERE holder_id IS NOT NULL AND value > ?').get(fv).c;   // "likes" reytingi bilan bir xil
  res.json({
    id, kisses: u.kisses, likesRank,
    music: u.music || 0, musicRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE music > ?').get(u.music || 0).c,
    kissRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE kisses > ?').get(u.kisses || 0).c,
    smiles: u.smiles || 0, smileRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE smiles > ?').get(u.smiles || 0).c,
    giftsTotal: giftsTotalOf(id), collect, collectRank,
    fan: fanState(id, me)
  });
});

// ---------- Lider paneli ----------
app.post('/api/report', auth, (req, res) => {
  const me = req.tg.id, id = Math.floor(Number(req.body && req.body.id)), kind = req.body && req.body.kind;
  if (!['photo', 'user'].includes(kind) || !targetOk(me, id)) return res.status(400).json({ error: 'bad request' });
  db.prepare('INSERT OR IGNORE INTO reports (reporter_id, target_id, kind, ts) VALUES (?,?,?,?)').run(me, id, kind, Date.now());
  res.json({ ok: true });
});
const nameOf = id => (q.get.get(id) || {}).name || 'ID ' + id;
app.post('/api/admin', auth, (req, res) => {
  const me = req.tg.id, role = roleOf(me), b = req.body || {};
  if (role === 'user') return res.status(403).json({ error: 'forbidden' });
  const id = Math.floor(Number(b.id));
  const validId = Number.isSafeInteger(id) && id > 0;
  const deny = (code, error) => res.status(code).json({ error });
  const log = text => db.prepare('INSERT INTO admin_log (ts, by_id, text) VALUES (?,?,?)').run(Date.now(), me, text);
  // 24 soat ichida javob berilmagan so'rovlar bekor bo'ladi
  db.prepare('DELETE FROM heart_requests WHERE ts < ?').run(Date.now() - DAY);
  let pending = false;
  if (b.action === 'hearts') {
    const u = validId && q.get.get(id), d = Math.trunc(Number(b.delta));
    if (!u || !d || Math.abs(d) > 1000000) return deny(400, 'bad request');
    if (d > 0 && role !== 'super') {
      db.prepare('INSERT INTO heart_requests (by_id, target_id, delta, ts) VALUES (?,?,?,?)').run(me, id, d, Date.now());
      log(`${nameOf(id)}: +${d} ❤️ so'raldi (tasdiq kutilmoqda)`);
      pending = true;
    } else {
      q.setHearts.run(Math.max(0, u.hearts + d), id);
      log(`${nameOf(id)}: ${d > 0 ? '+' : ''}${d} ❤️`);
    }
  } else if (b.action === 'approveHearts' || b.action === 'rejectHearts') {
    if (role !== 'super') return deny(403, 'forbidden');
    const r = db.prepare('SELECT * FROM heart_requests WHERE rid = ?').get(Math.floor(Number(b.rid)) || 0);
    if (!r) return deny(404, 'not found');
    const ok = b.action === 'approveHearts';
    db.transaction(() => {
      db.prepare('DELETE FROM heart_requests WHERE rid = ?').run(r.rid);
      if (ok) q.addHearts.run(r.delta, r.target_id);
    })();
    log(`${nameOf(r.target_id)}: +${r.delta} ❤️ ${ok ? '✅ tasdiqlandi' : '❌ rad etildi'} (so'ragan: ${nameOf(r.by_id)})`);
  } else if (b.action === 'ban' || b.action === 'unban') {
    // Bosh liderni hech kim, liderlarni faqat Bosh lider bloklaydi
    if (!validId || id === me || id === ADMIN_ID || (role !== 'super' && roleOf(id) !== 'user')) return deny(403, 'forbidden');
    db.prepare(b.action === 'ban' ? 'INSERT OR IGNORE INTO bans (id) VALUES (?)' : 'DELETE FROM bans WHERE id = ?').run(id);
    log(`${nameOf(id)}: ${b.action === 'ban' ? '🚫 bloklandi' : '✅ blokdan chiqarildi'}`);
  } else if (b.action === 'addAdmin' || b.action === 'removeAdmin') {
    if (role !== 'super' || !validId || id === ADMIN_ID) return deny(403, 'forbidden');
    if (b.action === 'addAdmin') { db.prepare('INSERT OR IGNORE INTO admins (id) VALUES (?)').run(id); db.prepare('DELETE FROM bans WHERE id = ?').run(id); }
    else {
      db.prepare('DELETE FROM admins WHERE id = ?').run(id);
      db.prepare('DELETE FROM heart_requests WHERE by_id = ?').run(id);
    }
    log(`${nameOf(id)}: ${b.action === 'addAdmin' ? 'admin qilindi' : 'adminlikdan olindi'}`);
  } else if (b.action === 'closeReport') {
    db.prepare('DELETE FROM reports WHERE rid = ?').run(Math.floor(Number(b.rid)) || 0);
  } else if (b.action !== 'list') return deny(400, 'bad request');
  res.json({
    role: roleOf(me),
    superId: ADMIN_ID,
    pending,
    requests: role === 'super' ? db.prepare('SELECT * FROM heart_requests ORDER BY ts DESC').all().map(r => ({ rid: r.rid, name: nameOf(r.target_id), by: nameOf(r.by_id), delta: r.delta })) : [],
    admins: db.prepare('SELECT id FROM admins').all().map(r => r.id),
    bans: db.prepare('SELECT id FROM bans').all().map(r => ({ id: r.id, name: nameOf(r.id) })),
    reports: db.prepare('SELECT * FROM reports ORDER BY ts DESC LIMIT 100').all().map(r => ({ rid: r.rid, id: r.target_id, name: nameOf(r.target_id), by: nameOf(r.reporter_id), kind: r.kind, t: r.ts })),
    log: db.prepare('SELECT * FROM admin_log ORDER BY ts DESC LIMIT 60').all().map(r => ({ t: r.ts, by: nameOf(r.by_id), role: roleOf(r.by_id), text: r.text }))
  });
});

app.get('/botlink', (_, res) => res.json({ link: BOT_USERNAME ? `https://t.me/${BOT_USERNAME}${APP_SHORT_NAME ? '/' + APP_SHORT_NAME : ''}` : '' }));
app.get('/health', (_, res) => res.send('ok'));
// O'yin fayli: public/index.html bo'lsa o'sha, bo'lmasa repozitoriy ildizidagi index.html beriladi
const hasPublic = require('fs').existsSync(path.join(__dirname, 'public', 'index.html'));
if (hasPublic) app.use(express.static(path.join(__dirname, 'public')));
else app.get(['/', '/index.html'], (_, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.use((err, req, res, next) => { console.error(err); res.status(err.status || 500).json({ error: 'server_error' }); });
const server = app.listen(PORT, () => console.log(`Server tayyor: http://localhost:${PORT}`));
const verifyActive = d => { const u = verifyInitData(d); return u && !isBanned(u.id) ? u : null; };
const tablesApi = require('./tables')({ server, verifyInitData: verifyActive, DEV_MODE, db, q, ensureUser, awardKiss, state, DAY });

