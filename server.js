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

if (!DEV_MODE && !BOT_TOKEN) { console.error('BOT_TOKEN yozilmagan (.env faylini tekshiring)'); process.exit(1); }
if (DEV_MODE) console.warn('⚠️  DEV_MODE yoqilgan: autentifikatsiya o\'chirilgan. Internetda ISHLATMANG!');

// ---------- Baza ----------
const DB_FILE = env.DB_FILE || './data.sqlite';
try { require('fs').mkdirSync(path.dirname(path.resolve(DB_FILE)), { recursive: true }); }   // papka yo'q bo'lsa (Volume ulanmagan) yaratiladi
catch (e) { console.warn('DB papkasini yaratib bo\'lmadi:', e.message); }
const db = new Database(DB_FILE);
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
for (const [col, def] of [['stars', 'INTEGER NOT NULL DEFAULT 0'], ['avatar', 'TEXT'], ['gender', 'TEXT'], ['age', 'INTEGER']]) {
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${def}`);
}
const q = {
  get: db.prepare('SELECT * FROM users WHERE id = ?'),
  insert: db.prepare('INSERT INTO users (id,name,is_premium,hearts,referrer_id,created_at,avatar) VALUES (?,?,?,?,?,?,?)'),
  setProfile: db.prepare('UPDATE users SET gender = ?, age = ? WHERE id = ?'),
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
  req.tg = user; next();
}

// ---------- Yordamchilar ----------
const linkFor = id => `https://t.me/${BOT_USERNAME}${APP_SHORT_NAME ? '/' + APP_SHORT_NAME : ''}?startapp=ref_${id}`;
function state(id) {
  const u = q.get.get(id);
  return {
    hearts: u.hearts, kisses: u.kisses, stars: u.stars, gender: u.gender || null, age: u.age || null,
    rank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE stars > ?').get(u.stars).c,
    invited: q.invited.get(id).c, earned: q.earned.get(id).s,
    link: linkFor(id), dailyReadyAt: u.daily_at ? u.daily_at + DAY : 0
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
const lastKiss = new Map();   // oddiy tezlik cheklovi: bir o'yinchidan 2 soniyada 1 ta o'pish

// ---------- API ----------
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '10kb' }));

// Foydalanuvchini bazaga yozadi / yangilaydi. Referal faqat YANGI o'yinchi uchun hisoblanadi, o'zini o'zi taklif qila olmaydi
function ensureUser(t, startParam) {
  const name = [t.first_name, t.last_name].filter(Boolean).join(' ') || t.username || '';
  const isPrem = t.is_premium ? 1 : 0;
  const existing = q.get.get(t.id);
  if (!existing) {
    const m = /^ref_(\d{1,15})$/.exec(String(startParam || ''));
    const inviter = m ? Number(m[1]) : null;
    const ok = inviter && inviter !== t.id && q.get.get(inviter);
    q.insert.run(t.id, name, isPrem, START_HEARTS, ok ? inviter : null, Date.now(), t.photo_url || null);
  } else q.touch.run(name, isPrem, t.photo_url || existing.avatar || null, t.id);
  return q.get.get(t.id);
}
app.post('/api/me', auth, (req, res) => {
  ensureUser(req.tg, req.body && req.body.start_param);
  res.json(state(req.tg.id));
});

app.post('/api/kiss', auth, (req, res) => {
  const id = req.tg.id;
  if (!q.get.get(id)) return res.status(404).json({ error: 'no user' });
  const now = Date.now();
  if (now - (lastKiss.get(id) || 0) >= 2000) {
    lastKiss.set(id, now);
    q.kiss.run(id);
    q.kissEv.run(id, now);
    // ⭐ ball: oddiy o'pish +1, boosterlar bilan ko'pi bilan 6 (brauzer yuboradi, shuning uchun yuqori chegara bor)
    const gain = Math.min(6, Math.max(1, Math.floor(Number(req.body && req.body.gain)) || 1));
    q.addStars.run(gain, id);
    rewardIfDue(id);
  }
  res.json(state(id));
});

// Yurak faqat KAMAYISHI mumkin (sovg'a/ramka sotib olish). Ko'paytirish faqat serverdan (referal, kunlik bonus).
app.post('/api/sync', auth, (req, res) => {
  const id = req.tg.id, u = q.get.get(id);
  if (!u) return res.status(404).json({ error: 'no user' });
  const h = Math.floor(Number(req.body && req.body.hearts));
  if (Number.isFinite(h) && h >= 0 && h < u.hearts) q.setHearts.run(h, id);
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
  const tab = ['kisses', 'hearts', 'stars'].includes(req.body && req.body.tab) ? req.body.tab : 'kisses';
  const period = PERIOD_MS[req.body && req.body.period] !== undefined ? req.body.period : 'all';
  const limit = Math.min(50, Math.max(1, Number(req.body && req.body.limit) || 10));
  const me = req.tg.id;
  let top, mine, rank;
  if (tab === 'kisses' && period !== 'all') {
    const since = Date.now() - PERIOD_MS[period];
    const cnt = db.prepare('SELECT user_id id, COUNT(*) v FROM kiss_events WHERE ts >= ? GROUP BY user_id');
    top = db.prepare(`SELECT u.id, u.name, u.avatar img, c.v FROM (${cnt.source}) c JOIN users u ON u.id = c.id ORDER BY c.v DESC, u.id LIMIT ?`).all(since, limit);
    mine = db.prepare('SELECT COUNT(*) v FROM kiss_events WHERE user_id = ? AND ts >= ?').get(me, since).v;
    rank = db.prepare('SELECT COUNT(*) + 1 c FROM (SELECT COUNT(*) v FROM kiss_events WHERE ts >= ? GROUP BY user_id) WHERE v > ?').get(since, mine).c;
  } else {
    const col = { kisses: 'kisses', hearts: 'hearts', stars: 'stars' }[tab];     // ro'yxatdan olinadi, SQL'ga tashqi qiymat tushmaydi
    top = db.prepare(`SELECT id, name, avatar img, ${col} v FROM users WHERE ${col} > 0 ORDER BY ${col} DESC, id LIMIT ?`).all(limit);
    mine = q.get.get(me)[col];
    rank = db.prepare(`SELECT COUNT(*) + 1 c FROM users WHERE ${col} > ?`).get(mine).c;
  }
  res.json({ tab, period, top: top.map(r => ({ id: r.id, name: r.name, img: r.img, value: r.v, me: r.id === me })), me: { value: mine, rank } });
});

app.get('/health', (_, res) => res.send('ok'));
app.get('/botlink', (_, res) => res.json({ link: BOT_USERNAME ? `https://t.me/${BOT_USERNAME}${APP_SHORT_NAME ? '/' + APP_SHORT_NAME : ''}` : '' }));
// O'yin fayli: public/index.html bo'lsa o'sha, bo'lmasa repozitoriy ildizidagi index.html beriladi
const hasPublic = require('fs').existsSync(path.join(__dirname, 'public', 'index.html'));
if (hasPublic) app.use(express.static(path.join(__dirname, 'public')));
else app.get(['/', '/index.html'], (_, res) => res.sendFile(path.join(__dirname, 'index.html')));
const server = app.listen(PORT, () => console.log(`Server tayyor: http://localhost:${PORT}`));
require('./tables')({ server, verifyInitData, DEV_MODE, db, q, ensureUser, awardKiss, state, DAY });

