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
if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'bio')) db.exec('ALTER TABLE users ADD COLUMN bio TEXT');
db.exec(`
CREATE TABLE IF NOT EXISTS admins (id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS bans (id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS reports (rid INTEGER PRIMARY KEY AUTOINCREMENT, reporter_id INTEGER NOT NULL, target_id INTEGER NOT NULL, kind TEXT NOT NULL, ts INTEGER NOT NULL, UNIQUE (reporter_id, target_id, kind));
CREATE TABLE IF NOT EXISTS admin_log (ts INTEGER NOT NULL, by_id INTEGER NOT NULL, text TEXT NOT NULL);
`);
let tablesApi = null;   // tables.js qaytaradi: bloklanganni stoldan chiqarish uchun
const isBanned = id => !!db.prepare('SELECT 1 FROM bans WHERE id = ?').get(id);
const roleOf = id => id === ADMIN_ID ? 'super' : db.prepare('SELECT 1 FROM admins WHERE id = ?').get(id) ? 'admin' : 'user';
// Ism HTML yoki JS kodini buzmasligi uchun tozalanadi (apostrof ’ ga almashadi)
const cleanName = v => String(v || '').replace(/['`]/g, '’').replace(/&/g, '＆').replace(/[<>"\\\u0000-\u001f]/g, '').trim().slice(0, 64);
const cleanBio = v => String(v || '').replace(/['`]/g, '’').replace(/&/g, '＆').replace(/[<>"\\\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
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
  req.tg = user; rateLimit(req, res, next);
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
    music: u.music || 0, smiles: u.smiles || 0, bio: u.bio || '',
    kissRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE kisses > ?').get(u.kisses).c,
    smileRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE smiles > ?').get(u.smiles || 0).c,
    musicRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE music > ?').get(u.music || 0).c,
    collect: db.prepare('SELECT COALESCE(SUM(value), 0) v FROM fans WHERE holder_id = ?').get(id).v,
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
// Ikki o'yinchi o'pishganda: o'pish + ⭐ ball yoziladi, referal mukofoti tekshiriladi
function awardKiss(id, gain) {
  q.kiss.run(id); q.kissEv.run(id, Date.now());
  q.addStars.run(Math.min(6, Math.max(1, gain | 0 || 1)), id);
  rewardIfDue(id);
}
// Umumiy tezlik cheklovi: bir kalitga (foydalanuvchi ID yoki IP) daqiqasiga RATE_MAX so'rov
const RATE_MAX = Number(env.RATE_MAX) || 120, hits = new Map();
setInterval(() => hits.clear(), 60000).unref();
function rateLimit(req, res, next) {
  const key = (req.tg && req.tg.id) || req.ip;
  const n = (hits.get(key) || 0) + 1; hits.set(key, n);
  if (n > RATE_MAX) return res.status(429).json({ error: 'too_many_requests' });
  next();
}

// ---------- API ----------
const app = express();
app.disable('x-powered-by');
app.use((_, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }); next(); });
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

// Profildagi qisqa matn (bio): faqat o'zingiznikini o'zgartira olasiz
app.post('/api/bio', auth, (req, res) => {
  const id = req.tg.id;
  if (!q.get.get(id)) return res.status(404).json({ error: 'no user' });
  db.prepare('UPDATE users SET bio = ? WHERE id = ?').run(cleanBio(req.body && req.body.bio), id);
  res.json(state(id));
});

// Yangi o'yinchi: jins va yosh (bir marta so'raladi)
app.post('/api/profile', auth, (req, res) => {
  const id = req.tg.id, u = q.get.get(id);
  if (!u) return res.status(404).json({ error: 'no user' });
  const g = req.body && req.body.gender, age = Math.floor(Number(req.body && req.body.age));
  if ((g !== 'M' && g !== 'F') || !(age >= 13 && age <= 99)) return res.status(400).json({ error: 'bad profile' });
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
    top = db.prepare('SELECT u.id, u.name, u.avatar img, c.v FROM (SELECT holder_id id, SUM(value) v FROM fans WHERE holder_id IS NOT NULL GROUP BY holder_id) c JOIN users u ON u.id = c.id WHERE c.v > 0 ORDER BY c.v DESC, u.id LIMIT ?').all(limit);
    mine = db.prepare('SELECT COALESCE(SUM(value), 0) v FROM fans WHERE holder_id = ?').get(me).v;
    rank = db.prepare('SELECT COUNT(*) + 1 c FROM (SELECT SUM(value) v FROM fans WHERE holder_id IS NOT NULL GROUP BY holder_id) WHERE v > ?').get(mine).c;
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
  // To'lov o'tdi: qo'shiqni stoldagi boshqa o'yinchilarga ham yetkazamiz (video raqami YouTube formatida bo'lishi shart)
  const b = req.body || {}, vid = String(b.vid || '');
  if (tablesApi && /^[\w-]{11}$/.test(vid)) tablesApi.music(me, { vid, title: cleanBio(b.title), price, to: Math.floor(Number(b.to)) });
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
  if (!spendSmile.run(n, me, n).changes) return res.status(400).json({ error: 'no_smiles', state: state(me) });
  res.json({ ok: true, state: state(me) });
});
const sendSmile = db.transaction((me, to) => {
  if (!spendSmile.run(1, me, 1).changes) return false;
  db.prepare('UPDATE users SET smiles = smiles + 1 WHERE id = ?').run(to);
  return true;
});
app.post('/api/smile', auth, (req, res) => {
  const me = req.tg.id, to = Math.floor(Number(req.body && req.body.to));
  if (!q.get.get(me) || !targetOk(me, to)) return res.status(400).json({ error: 'bad request' });
  if (!sendSmile(me, to)) return res.status(400).json({ error: 'no_smiles', state: state(me) });
  res.json({ ok: true, state: state(me) });
});
// Lab sovg'asi: narxini server yechadi, qabul qiluvchiga o'pish yoziladi (⭐ va referalga kirmaydi)
const LIP_GIFTS = { png_lipsheart: 8, png_kisspink: 2, png_kissglossy: 2 };
const lipGift = db.transaction((me, to, price) => {
  if (!spend.run(price, me, price).changes) return false;
  q.kiss.run(to); q.kissEv.run(to, Date.now());
  return true;
});
app.post('/api/gift-kiss', auth, (req, res) => {
  const me = req.tg.id, to = Math.floor(Number(req.body && req.body.to)), price = LIP_GIFTS[req.body && req.body.gift];
  if (!price || !q.get.get(me) || !targetOk(me, to)) return res.status(400).json({ error: 'bad request' });
  if (!lipGift(me, to, price)) return res.status(400).json({ error: 'no_hearts', state: state(me) });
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
  const collect = db.prepare('SELECT COALESCE(SUM(value), 0) v FROM fans WHERE holder_id = ?').get(id).v;
  const collectRank = db.prepare('SELECT COUNT(*) + 1 c FROM (SELECT SUM(value) v FROM fans WHERE holder_id IS NOT NULL GROUP BY holder_id) WHERE v > ?').get(collect).c;
  res.json({
    id, kisses: u.kisses, kissRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE kisses > ?').get(u.kisses).c,
    music: u.music || 0, musicRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE music > ?').get(u.music || 0).c,
    smiles: u.smiles || 0, smileRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE smiles > ?').get(u.smiles || 0).c,
    collect, collectRank, bio: u.bio || '',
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
  if (b.action === 'hearts') {
    const u = validId && q.get.get(id), d = Math.trunc(Number(b.delta));
    if (!u || !d || Math.abs(d) > 1000000) return deny(400, 'bad request');
    q.setHearts.run(Math.max(0, u.hearts + d), id);
    log(`${nameOf(id)}: ${d > 0 ? '+' : ''}${d} ❤️`);
  } else if (b.action === 'ban' || b.action === 'unban') {
    // Bosh liderni hech kim, liderlarni faqat Bosh lider bloklaydi
    if (!validId || id === me || id === ADMIN_ID || (role !== 'super' && roleOf(id) !== 'user')) return deny(403, 'forbidden');
    db.prepare(b.action === 'ban' ? 'INSERT OR IGNORE INTO bans (id) VALUES (?)' : 'DELETE FROM bans WHERE id = ?').run(id);
    log(`${nameOf(id)}: ${b.action === 'ban' ? '🚫 bloklandi' : '✅ blokdan chiqarildi'}`);
    if (b.action === 'ban' && tablesApi) tablesApi.kick(id);
  } else if (b.action === 'addAdmin' || b.action === 'removeAdmin') {
    if (role !== 'super' || !validId || id === ADMIN_ID) return deny(403, 'forbidden');
    if (b.action === 'addAdmin') { db.prepare('INSERT OR IGNORE INTO admins (id) VALUES (?)').run(id); db.prepare('DELETE FROM bans WHERE id = ?').run(id); }
    else db.prepare('DELETE FROM admins WHERE id = ?').run(id);
    log(`${nameOf(id)}: ${b.action === 'addAdmin' ? 'lider qilindi' : 'liderlikdan olindi'}`);
  } else if (b.action === 'closeReport') {
    db.prepare('DELETE FROM reports WHERE rid = ?').run(Math.floor(Number(b.rid)) || 0);
  } else if (b.action !== 'list') return deny(400, 'bad request');
  res.json({
    role: roleOf(me),
    admins: db.prepare('SELECT id FROM admins').all().map(r => r.id),
    bans: db.prepare('SELECT id FROM bans').all().map(r => ({ id: r.id, name: nameOf(r.id) })),
    reports: db.prepare('SELECT * FROM reports ORDER BY ts DESC LIMIT 100').all().map(r => ({ rid: r.rid, id: r.target_id, name: nameOf(r.target_id), by: nameOf(r.reporter_id), kind: r.kind, t: r.ts })),
    log: db.prepare('SELECT * FROM admin_log ORDER BY ts DESC LIMIT 60').all().map(r => ({ t: r.ts, by: nameOf(r.by_id), role: roleOf(r.by_id), text: r.text }))
  });
});

// ---------- To'lov: yurak sotib olish (Telegram Payments) ----------
// PAYMENT_PROVIDER_TOKEN bor bo'lsa: so'mda (Click/Payme, BotFather orqali), bo'lmasa: Telegram Stars (XTR).
// Narx faqat shu yerda (serverda) belgilanadi; klient faqat nechta yurak olishni aytadi.
const PROVIDER_TOKEN = env.PAYMENT_PROVIDER_TOKEN || '';
const CURRENCY = env.PAYMENT_CURRENCY || (PROVIDER_TOKEN ? 'UZS' : 'XTR');
const STAR_SOM = Number(env.STAR_SOM) || 300;          // 1 ⭐ taxminan necha so'm (Stars rejimida narx shundan hisoblanadi)
const WEBHOOK_SECRET = env.WEBHOOK_SECRET || '';
const PACKS_SOM = { 1000: 12000, 10000: 120000, 30000: 360000, 50000: 600000, 70000: 840000, 100000: 1200000 };   // klientdagi HSHOP_PACKS bilan bir xil
// Telegram'ga yuboriladigan summa: UZS da tiyin (so'm * 100), XTR da yulduz soni
const amountFor = hearts => CURRENCY === 'XTR' ? Math.max(1, Math.round(PACKS_SOM[hearts] / STAR_SOM)) : PACKS_SOM[hearts] * 100;
db.exec(`CREATE TABLE IF NOT EXISTS payments (charge_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, hearts INTEGER NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL, ts INTEGER NOT NULL);`);
const tgApi = async (method, body) => {
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
};
// payload: "<foydalanuvchi id>:<yurak soni>" — to'lov kelganda ikkalasi ham qayta tekshiriladi
const parsePayload = p => { const m = /^(\d{1,15}):(\d{1,7})$/.exec(String(p || '')); return m ? { uid: Number(m[1]), hearts: Number(m[2]) } : null; };
const creditPayment = db.transaction((chargeId, uid, hearts, amount, currency) => {
  if (!db.prepare('INSERT OR IGNORE INTO payments (charge_id,user_id,hearts,amount,currency,ts) VALUES (?,?,?,?,?,?)').run(chargeId, uid, hearts, amount, currency, Date.now()).changes) return false;   // takroriy xabar — ikki marta yurak berilmaydi
  q.addHearts.run(hearts, uid);
  return true;
});
app.post('/api/invoice', auth, async (req, res) => {
  try {
    const id = req.tg.id, hearts = Math.floor(Number(req.body && req.body.hearts));
    if (!PACKS_SOM[hearts] || !q.get.get(id)) return res.status(400).json({ error: 'bad request' });
    if (!BOT_TOKEN || (CURRENCY !== 'XTR' && !PROVIDER_TOKEN)) return res.status(503).json({ error: 'payments_off' });
    const j = await tgApi('createInvoiceLink', {
      title: `${hearts} ❤️`, description: `Spinuz the Bottle: ${hearts} ta yurak`,
      payload: `${id}:${hearts}`, provider_token: CURRENCY === 'XTR' ? '' : PROVIDER_TOKEN, currency: CURRENCY,
      prices: [{ label: `${hearts} ❤️`, amount: amountFor(hearts) }]
    });
    if (!j.ok) { console.error('createInvoiceLink:', j.description); return res.status(502).json({ error: 'invoice_failed' }); }
    res.json({ link: j.result });
  } catch (e) { console.error(e); res.status(502).json({ error: 'invoice_failed' }); }
});
// Telegram shu manzilga yangilanishlarni yuboradi (setWebhook, quyida README'da)
app.post('/tg-webhook', async (req, res) => {
  if (WEBHOOK_SECRET && req.get('X-Telegram-Bot-Api-Secret-Token') !== WEBHOOK_SECRET) return res.sendStatus(403);
  res.sendStatus(200);   // Telegram'ga darhol javob; qolganini orqada bajaramiz
  try {
    const u = req.body || {}, pc = u.pre_checkout_query, sp = u.message && u.message.successful_payment;
    const valid = (payload, from, amount, currency) => {
      const p = parsePayload(payload);
      return p && PACKS_SOM[p.hearts] && p.uid === from && currency === CURRENCY && amount === amountFor(p.hearts) && q.get.get(p.uid) && !isBanned(p.uid) ? p : null;
    };
    if (pc) {
      const ok = !!valid(pc.invoice_payload, pc.from && pc.from.id, pc.total_amount, pc.currency);
      await tgApi('answerPreCheckoutQuery', ok ? { pre_checkout_query_id: pc.id, ok: true } : { pre_checkout_query_id: pc.id, ok: false, error_message: "To'lovni tekshirib bo'lmadi. Qayta urinib ko'ring." });
    } else if (sp) {
      const from = u.message.from && u.message.from.id, p = valid(sp.invoice_payload, from, sp.total_amount, sp.currency);
      if (p) creditPayment(sp.telegram_payment_charge_id, p.uid, p.hearts, sp.total_amount, sp.currency);
      else console.error('Noto\'g\'ri to\'lov xabari:', JSON.stringify(sp));   // pul yechilgan bo'lishi mumkin — qo'lda tekshiring
    }
  } catch (e) { console.error('webhook:', e); }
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
tablesApi = require('./tables')({ server, verifyInitData: verifyActive, DEV_MODE, db, q, ensureUser, awardKiss, state, DAY });

