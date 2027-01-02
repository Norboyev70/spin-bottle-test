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
const START_HEARTS = Number(env.START_HEARTS ?? 0);
const KISS_TARGET = Number(env.REF_KISS_TARGET) || 100;
const REWARD = Number(env.REF_REWARD) || 100;
const REWARD_PREMIUM = Number(env.REF_REWARD_PREMIUM) || 100;
const DAILY_REWARD = Number(env.DAILY_REWARD) || 10;
const TUTORIAL_REWARD = Number(env.TUTORIAL_REWARD) || 12;   // mashqni tugatgan yangi o'yinchiga
const DAY = 24 * 3600 * 1000;
const ADMIN_ID = Number(env.ADMIN_ID) || 8711342484;          // Bosh lider

if (!BOT_TOKEN) { console.error('BOT_TOKEN yozilmagan (.env faylini tekshiring)'); process.exit(1); }

// ---------- Baza ----------
// BIR MARTALIK 0 dan boshlash: eski baza o'chirilmaydi, nomi o'zgaradi. Belgi fayli bor bo'lsa qayta ishlamaydi.
const DB_PATH = env.DB_FILE || './data.sqlite';
{
  const fs = require('fs'), mark = DB_PATH + '.yangi-boshlandi';
  if (!fs.existsSync(mark)) {
    const stamp = '.eski-' + Date.now();
    for (const end of ['', '-wal', '-shm']) if (fs.existsSync(DB_PATH + end)) fs.renameSync(DB_PATH + end, DB_PATH + stamp + end);
    fs.writeFileSync(mark, new Date().toISOString());
    console.log("O'yin 0 dan boshlandi. Eski baza:", DB_PATH + stamp);
  }
}
const db = new Database(DB_PATH);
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
for (const [col, def] of [['stars', 'INTEGER NOT NULL DEFAULT 0'], ['avatar', 'TEXT'], ['music', 'INTEGER NOT NULL DEFAULT 0'], ['smiles', 'INTEGER NOT NULL DEFAULT 0'], ['gifts_total', 'INTEGER NOT NULL DEFAULT 0'], ['b_double', 'INTEGER NOT NULL DEFAULT 10'], ['b_kiss', 'INTEGER NOT NULL DEFAULT 29'], ['gender', 'TEXT'], ['age', 'INTEGER'], ['smile_wallet', 'INTEGER NOT NULL DEFAULT 0'], ['league_kisses', 'INTEGER NOT NULL DEFAULT 0']]) {
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${def}`);
}
if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'collect_bonus')) db.exec('ALTER TABLE users ADD COLUMN collect_bonus INTEGER NOT NULL DEFAULT 0');
// Mashq stoli: ustun birinchi qo'shilganda eski (profili to'ldirilgan) o'yinchilar "o'tgan" deb belgilanadi
if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'tut_done')) {
  db.exec('ALTER TABLE users ADD COLUMN tut_done INTEGER NOT NULL DEFAULT 0');
  db.exec('UPDATE users SET tut_done = 1 WHERE gender IS NOT NULL');
}
// 💞 yoqtirish olgan = o'zidagi muxlislar qiymati + Lider qo'lda bergani
const COLLECT_SRC = 'SELECT id, SUM(v) v FROM (SELECT holder_id id, value v FROM fans WHERE holder_id IS NOT NULL UNION ALL SELECT id, collect_bonus v FROM users WHERE collect_bonus > 0) GROUP BY id';
const collectOfUser = id => (db.prepare(`SELECT v FROM (${COLLECT_SRC}) WHERE id = ?`).get(id) || { v: 0 }).v;
db.exec(`
CREATE TABLE IF NOT EXISTS admins (id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS bans (id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS reports (rid INTEGER PRIMARY KEY AUTOINCREMENT, reporter_id INTEGER NOT NULL, target_id INTEGER NOT NULL, kind TEXT NOT NULL, ts INTEGER NOT NULL, UNIQUE (reporter_id, target_id, kind));
CREATE TABLE IF NOT EXISTS admin_log (ts INTEGER NOT NULL, by_id INTEGER NOT NULL, text TEXT NOT NULL);
`);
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
  const user = verifyInitData(req.get('X-Init-Data'));
  if (!user || !Number.isFinite(user.id)) return res.status(401).json({ error: 'unauthorized' });
  if (isBanned(user.id)) return res.status(403).json({ error: 'banned' });
  req.tg = user; rateLimit(req, res, next);
}

// ---------- Yordamchilar ----------
const linkFor = id => `https://t.me/${BOT_USERNAME}${APP_SHORT_NAME ? '/' + APP_SHORT_NAME : ''}?startapp=ref_${id}`;
function state(id) {
  const u = q.get.get(id);
  return {
    hearts: u.hearts, smileWallet: u.smile_wallet, boosters: { double: u.b_double, kiss: u.b_kiss }, role: roleOf(id), kisses: u.kisses, stars: u.stars, gender: u.gender || null, age: u.age || null,
    rank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE stars > ?').get(u.stars).c,
    invited: q.invited.get(id).c, earned: q.earned.get(id).s,
    bottles: db.prepare('SELECT bottle FROM bottles WHERE user_id = ?').all(id).map(r => r.bottle),
    streak: streakOf(u),
    tut: !!u.tut_done,
    ach: ach.get(id),
    link: linkFor(id), dailyReadyAt: u.daily_at ? u.daily_at + DAY : 0,
    music: u.music || 0, smiles: u.smiles || 0, giftsTotal: u.gifts_total || 0,
    kissRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE kisses > ?').get(u.kisses).c,
    smileRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE smiles > ?').get(u.smiles || 0).c,
    musicRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE music > ?').get(u.music || 0).c,
    collect: collectOfUser(id),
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
// Ikki o'yinchi o'pishganda: 💋 va 1 ⭐ allaqachon yozilgan (tables.js -> giveKiss),
// bu yerda faqat booster qo'shimchasi va referal mukofoti
function awardKiss(id, gain) {
  const extra = Math.min(6, Math.max(1, gain | 0 || 1)) - 1;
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

const ach = require('./ach')(db);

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
  ach.visit(req.tg.id);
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
  const g = req.body && req.body.gender, age = Math.floor(Number(req.body && req.body.age));
  if ((g !== 'M' && g !== 'F') || !(age >= 18 && age <= 99)) return res.status(400).json({ error: 'bad profile' });
  q.setProfile.run(g, age, id);
  res.json(state(id));
});

// Mashq tugadi: sovg'a yurak faqat bir marta (shart UPDATE ichida, ikki marta yozilmaydi)
const finishTut = db.prepare('UPDATE users SET hearts = hearts + ?, tut_done = 1 WHERE id = ? AND tut_done = 0 AND gender IS NOT NULL');
app.post('/api/tutorial', auth, (req, res) => {
  const id = req.tg.id;
  if (!q.get.get(id)) return res.status(404).json({ error: 'no user' });
  const got = finishTut.run(TUTORIAL_REWARD, id).changes ? TUTORIAL_REWARD : 0;
  res.json({ ok: true, got, state: state(id) });
});

// ---------- Kunlik maqtovlar ----------
// Notanish odamdan maqtov va bot xabari faqat 18+ o'yinchilar orasida ishlaydi
db.exec(`CREATE TABLE IF NOT EXISTS praises (pid INTEGER PRIMARY KEY AUTOINCREMENT, from_id INTEGER NOT NULL, to_id INTEGER NOT NULL, k INTEGER NOT NULL, ts INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_praise_to ON praises(to_id, seen);
CREATE INDEX IF NOT EXISTS idx_praise_from ON praises(from_id, ts);
CREATE TABLE IF NOT EXISTS notified (user_id INTEGER NOT NULL, kind TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (user_id, kind));`);
// Matnlar klientdagi PRAISE_OPTS bilan bir xil tartibda: klient faqat raqamini yuboradi
const PRAISES = ["Ko'p uxlaydi", 'Ziqna', "Zo'r", "Ko'p tortishadi", "Do'stlari bilan ichishni yaxshi ko'radi", 'Qimmatli maslahat bera oladi'];
const NOTIFY_GAP = (Number(env.PRAISE_NOTIFY_HOURS) || 6) * 3600 * 1000;   // bir o'yinchiga botdan xabar oralig'i
const PRAISE_PER_DAY = 30;                                                   // bir o'yinchi kuniga yubora oladigan maqtov
const isAdult = u => !!u && u.age >= 18;
app.post('/api/praise-list', auth, (req, res) => {
  const me = req.tg.id;
  if (!isAdult(q.get.get(me))) return res.json({ players: [] });
  res.json({ players: db.prepare('SELECT id, name, avatar img FROM users WHERE id != ? AND age >= 18 AND id NOT IN (SELECT id FROM bans) ORDER BY RANDOM() LIMIT 30').all(me) });
});
app.post('/api/praise', auth, (req, res) => {
  const me = req.tg.id, to = Math.floor(Number(req.body && req.body.to)), k = Number(req.body && req.body.k), now = Date.now();
  if (!targetOk(me, to) || !PRAISES[k] || !isAdult(q.get.get(me)) || !isAdult(q.get.get(to)) || isBanned(to)) return res.status(400).json({ error: 'bad request' });
  // bir odamga kuniga bir marta, jami kuniga PRAISE_PER_DAY ta
  if (db.prepare('SELECT 1 FROM praises WHERE from_id = ? AND to_id = ? AND ts > ?').get(me, to, now - DAY)
    || db.prepare('SELECT COUNT(*) c FROM praises WHERE from_id = ? AND ts > ?').get(me, now - DAY).c >= PRAISE_PER_DAY) return res.json({ ok: false });
  db.prepare('INSERT INTO praises (from_id, to_id, k, ts) VALUES (?,?,?,?)').run(me, to, k, now);
  res.json({ ok: true });
  notify(to, 'praise', "🎉 Sizni maqtashdi! Nima deyishganini o'yinga kirib ko'ring.", NOTIFY_GAP);
});
// Botdan xabar: bir o'yinchiga bir turdagi xabar gap vaqtida ko'pi bilan bir marta.
// O'yinchi botga yozishga ruxsat bermagan bo'lsa Telegram xabarni qabul qilmaydi
function notify(to, kind, text, gap) {
  if (!isAdult(q.get.get(to)) || isBanned(to)) return;
  const now = Date.now(), last = db.prepare('SELECT ts FROM notified WHERE user_id = ? AND kind = ?').get(to, kind);
  if (last && now - last.ts < gap) return;
  db.prepare('INSERT OR REPLACE INTO notified (user_id, kind, ts) VALUES (?,?,?)').run(to, kind, now);
  const url = `https://t.me/${BOT_USERNAME}${APP_SHORT_NAME ? '/' + APP_SHORT_NAME : '?startapp'}`;
  tgApi('sendMessage', Object.assign({ chat_id: to, text },
    BOT_USERNAME ? { reply_markup: { inline_keyboard: [[{ text: "🍾 O'yinga kirish", url }]] } } : {}))
    .then(j => { if (!j.ok) console.warn('bot xabari:', j.description); })
    .catch(e => console.warn('bot xabari:', e.message));
}
// Yoqtirish voqealari: o'yinga kirganda o'sha odamning avatari bilan ko'rsatiladi
db.exec('CREATE TABLE IF NOT EXISTS alerts (aid INTEGER PRIMARY KEY AUTOINCREMENT, to_id INTEGER NOT NULL, from_id INTEGER NOT NULL, kind TEXT NOT NULL, ts INTEGER NOT NULL, UNIQUE (to_id, from_id, kind))');
const ALERTS = {
  fan_refused: ['Yoqtirish rad etildi 💔', 'yoqtirishingizni rad etdi'],
  fan_lost: ["Sizdan olib qo'yishdi 💔", "endi sizniki emas: uni boshqa birov olib qo'ydi"],
  fan_got: ['Sizni yoqtirishdi ❤️', 'sizni yoqtirib oldi']
};
function alertUser(to, from, kind) {
  if (isAdult(q.get.get(to))) db.prepare('INSERT OR REPLACE INTO alerts (to_id, from_id, kind, ts) VALUES (?,?,?,?)').run(to, from, kind, Date.now());
}
// Kelgan yangi maqtov va yoqtirishlar: bir marta ko'rsatiladi
app.post('/api/praises', auth, (req, res) => {
  const me = req.tg.id;
  if (!isAdult(q.get.get(me))) return res.json({ items: [] });
  const rows = db.prepare('SELECT p.pid, p.k, u.id, u.name, u.avatar img FROM praises p JOIN users u ON u.id = p.from_id WHERE p.to_id = ? AND p.seen = 0 AND p.from_id NOT IN (SELECT id FROM bans) ORDER BY p.ts DESC LIMIT 20').all(me);
  db.prepare('UPDATE praises SET seen = 1 WHERE to_id = ?').run(me);
  const alerts = db.prepare('SELECT a.kind, u.id, u.name, u.avatar img FROM alerts a JOIN users u ON u.id = a.from_id WHERE a.to_id = ? AND a.from_id NOT IN (SELECT id FROM bans) ORDER BY a.ts DESC LIMIT 20').all(me);
  db.prepare('DELETE FROM alerts WHERE to_id = ?').run(me);
  res.json({ items: alerts.map(r => ({ id: r.id, name: r.name, img: r.img, title: ALERTS[r.kind][0], line: ALERTS[r.kind][1] }))
    .concat(rows.map(r => ({ id: r.id, name: r.name, img: r.img, title: 'Sizni maqtashdi 🎉', line: 'siz haqingizda shunday dedi:', text: PRAISES[r.k] }))) });
});

app.post('/api/daily', auth, (req, res) => {
  const id = req.tg.id, u = q.get.get(id);
  if (!u) return res.status(404).json({ error: 'no user' });
  const now = Date.now();
  if (u.daily_at && now - u.daily_at < DAY) return res.json({ ok: false, state: state(id) });
  q.daily.run(DAILY_REWARD, now, id);
  res.json({ ok: true, state: state(id) });
});


const { addPts, kissPts, checkSeason, giftSent } = require('./league')({ app, auth, db, q, env });
require('./wheel')({ app, auth, db, q, state });

// ---------- Reyting jadvallari ----------
// Davr kalendar bo'yicha boshlanadi (Toshkent, UTC+5): bugun 00:00, dushanba, oyning 1-kuni
const TZ_MS = Number(env.TZ_OFFSET_HOURS ?? 5) * 3600 * 1000;
function periodStart(period) {
  const d = new Date(Date.now() + TZ_MS);
  d.setUTCHours(0, 0, 0, 0);
  if (period === 'week') d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
  if (period === 'month') d.setUTCDate(1);
  return d.getTime() - TZ_MS;
}
app.post('/api/board', auth, (req, res) => {
  const tab = ['kisses', 'hearts', 'stars', 'collect', 'likes', 'music', 'smile'].includes(req.body && req.body.tab) ? req.body.tab : 'kisses';
  const period = ['day', 'week', 'month'].includes(req.body && req.body.period) ? req.body.period : 'all';
  const limit = Math.min(50, Math.max(1, Number(req.body && req.body.limit) || 10));
  const me = req.tg.id, self = q.get.get(me) || { kisses: 0, hearts: 0, stars: 0, music: 0, smiles: 0 };
  let top, mine, rank;
  if (period !== 'all' && ['kisses', 'music', 'smile', 'likes', 'collect'].includes(tab)) {
    // faqat shu davrda bo'lgan voqealar. since — server hisoblagan butun son
    const since = Math.floor(periodStart(period));
    const src = tab === 'kisses' ? `SELECT user_id id, COUNT(*) v FROM kiss_events WHERE ts >= ${since} GROUP BY user_id`
      : tab === 'collect' ? `SELECT holder_id id, SUM(value) v FROM fans WHERE holder_id IS NOT NULL AND taken_at >= ${since} GROUP BY holder_id`
      : `SELECT user_id id, SUM(amount) v FROM score_events WHERE kind = '${tab}' AND ts >= ${since} GROUP BY user_id`;
    top = db.prepare(`SELECT u.id, u.name, u.avatar img, c.v FROM (${src}) c JOIN users u ON u.id = c.id ORDER BY c.v DESC, u.id LIMIT ?`).all(limit);
    mine = (db.prepare(`SELECT v FROM (${src}) WHERE id = ?`).get(me) || { v: 0 }).v;
    rank = db.prepare(`SELECT COUNT(*) + 1 c FROM (${src}) WHERE v > ?`).get(mine).c;
  } else if (tab === 'likes') {
    // yoqtirish soni: o'yinchi muxlisi necha marta olingan (birinchi raqam, ya'ni 1, hisobga kirmaydi)
    top = db.prepare('SELECT u.id, u.name, u.avatar img, f.value - 1 v FROM fans f JOIN users u ON u.id = f.owner_id WHERE f.holder_id IS NOT NULL AND f.value > 1 ORDER BY f.value DESC, u.id LIMIT ?').all(limit);
    const mr = db.prepare('SELECT value - 1 v FROM fans WHERE owner_id = ? AND holder_id IS NOT NULL AND value > 1').get(me);
    mine = mr ? mr.v : 0;
    rank = db.prepare('SELECT COUNT(*) + 1 c FROM fans WHERE holder_id IS NOT NULL AND value - 1 > ?').get(mine).c;
  } else if (tab === 'collect') {
    top = db.prepare(`SELECT u.id, u.name, u.avatar img, c.v FROM (${COLLECT_SRC}) c JOIN users u ON u.id = c.id WHERE c.v > 0 ORDER BY c.v DESC, u.id LIMIT ?`).all(limit);
    mine = collectOfUser(me);
    rank = db.prepare(`SELECT COUNT(*) + 1 c FROM (${COLLECT_SRC}) WHERE v > ?`).get(mine).c;
  } else if (tab === 'music' || tab === 'smile') {
    const col = tab === 'music' ? 'music' : 'smiles';
    top = db.prepare(`SELECT id, name, avatar img, ${col} v FROM users WHERE ${col} > 0 ORDER BY ${col} DESC, id LIMIT ?`).all(limit);
    mine = self[col];
    rank = db.prepare(`SELECT COUNT(*) + 1 c FROM users WHERE ${col} > ?`).get(mine).c;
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
// Davrli reytinglar uchun voqealar (o'pishlar kiss_events da)
db.exec(`CREATE TABLE IF NOT EXISTS score_events (user_id INTEGER NOT NULL, kind TEXT NOT NULL, amount INTEGER NOT NULL, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_score_ts ON score_events(kind, ts, user_id);`);
if (!db.prepare('PRAGMA table_info(fans)').all().some(c => c.name === 'taken_at')) db.exec('ALTER TABLE fans ADD COLUMN taken_at INTEGER NOT NULL DEFAULT 0');
const addEvent = db.prepare('INSERT INTO score_events (user_id, kind, amount, ts) VALUES (?,?,?,?)');
// Yurak sarflanadi va boshqa o'yinchining jamiga (col: 'music' yoki 'smiles') qo'shiladi. col faqat ro'yxatdan olinadi.
const spendFor = db.transaction((me, to, amount, col) => {
  const u = q.get.get(me);
  if (!u || u.hearts < amount) return false;
  q.setHearts.run(u.hearts - amount, me);
  db.prepare(`UPDATE users SET ${col} = ${col} + ? WHERE id = ?`).run(amount, to);
  addEvent.run(to, col === 'music' ? 'music' : 'smile', amount, Date.now());
  return true;
});
function targetOk(me, to) { return Number.isFinite(to) && to !== me && !!q.get.get(to); }
app.post('/api/music', auth, (req, res) => {
  // Har qanday musiqa xaridi narxi qadar XARIDOR (sizning) musiqa raqamini oshiradi, kimga qo'yilishidan qat'i nazar
  const me = req.tg.id, price = Math.floor(Number(req.body && req.body.price));
  if (!q.get.get(me) || ![5, 9].includes(price)) return res.status(400).json({ error: 'bad request' });
  if (!spendFor(me, me, price, 'music')) return res.status(400).json({ error: 'no_hearts', state: state(me) });
  addPts(me, price);                  // 5 lik +5, 9 lik +9
  tables.paid(me, 'music');
  tables.refreshKisses(me, false);   // faqat ballni yangilaydi, 💋 qo'shmaydi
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
  addEvent.run(to, 'smile', 1, Date.now());
  return true;
});
app.post('/api/smile', auth, (req, res) => {
  const me = req.tg.id, to = Math.floor(Number(req.body && req.body.to));
  if (!q.get.get(me) || !targetOk(me, to)) return res.status(400).json({ error: 'bad request' });
  if (!sendSmile(me, to)) return res.status(400).json({ error: 'no_smiles', state: state(me) });
  res.json({ ok: true, state: state(me) });
});
// Lab sovg'asi: narxini server yechadi, qabul qiluvchiga o'pish yoziladi (⭐ va referalga kirmaydi)
const LIP_GIFTS = { png_lipsheart: 1, png_kisspink: 1, png_kissglossy: 1 };
// Pul darhol yechiladi, o'pish esa sovg'a yuzga tushganda yoziladi.
// Kutayotgan o'pish bazada turadi: server o'chib yonsa ham yo'qolmaydi
const LAND_MS = 8000;
db.exec('CREATE TABLE IF NOT EXISTS pending_kisses (pid INTEGER PRIMARY KEY AUTOINCREMENT, from_id INTEGER NOT NULL, to_id INTEGER NOT NULL)');
const pendGet = db.prepare('SELECT * FROM pending_kisses WHERE pid = ?');
const pendAdd = db.prepare('INSERT INTO pending_kisses (from_id, to_id) VALUES (?, ?)');
const pendDel = db.prepare('DELETE FROM pending_kisses WHERE pid = ?');

// Yurak yechish va navbatga yozish birga bajariladi
const buyKiss = db.transaction((me, to, price) => {
  if (!spend.run(price, me, price).changes) return null;
  return Number(pendAdd.run(me, to).lastInsertRowid);
});
// Navbatdan o'chirish va o'pishni yozish ham birga: ikki marta yozilmaydi
const takeKiss = db.transaction(pid => {
  const p = pendGet.get(pid);
  if (!p) return null;
  pendDel.run(pid);
  q.kiss.run(p.to_id); q.kissEv.run(p.to_id, Date.now());
  return p.to_id;
});
function landKiss(pid) {
  const to = takeKiss(pid);
  if (to !== null) tables.refreshKisses(to);
}
app.post('/api/gift-kiss', auth, (req, res) => {
  const me = req.tg.id, to = Math.floor(Number(req.body && req.body.to)), price = LIP_GIFTS[req.body && req.body.gift];
  if (!price || !q.get.get(me) || !targetOk(me, to)) return res.status(400).json({ error: 'bad request' });
  const pid = buyKiss(me, to, price);
  if (pid === null) return res.status(400).json({ error: 'no_hearts', state: state(me) });
  setTimeout(() => landKiss(pid), LAND_MS);
  giftSent(me);                       // lab sovg'asi liga shartiga kiradi
  tables.paid(me, 'lip:' + to + ':' + req.body.gift);
  res.json({ ok: true, pid, state: state(me) });
});
app.post('/api/gift-kiss-land', auth, (req, res) => {
  const me = req.tg.id, pid = Number(req.body && req.body.pid), p = Number.isSafeInteger(pid) && pendGet.get(pid);
  if (p && p.from_id === me) landKiss(pid);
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
  fanQ.set.run(me, f.value + 1, cost, ownerId);
  db.prepare('UPDATE fans SET taken_at = ? WHERE owner_id = ?').run(Date.now(), ownerId);
  addEvent.run(ownerId, 'likes', 1, Date.now());   // olgan odamning jamiga cost qo'shiladi; oldingi egasi o'sha miqdorni yo'qotadi (jami hisobdan)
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
  const prev = (fanQ.get.get(ownerId) || {}).holder_id;   // olinishidan oldingi egasi
  const r = takeFan(ownerId, me);
  if (r.ok && isAdult(q.get.get(me))) {
    // O'yinchi o'zini qaytarib olsa — bu rad etish; boshqa birov olsa — olib qo'yildi
    if (prev && prev !== ownerId) {
      alertUser(prev, ownerId, me === ownerId ? 'fan_refused' : 'fan_lost');
      if (me === ownerId) notify(prev, 'fan_refused', "💔 Siz yoqtirgan o'yinchi yoqtirishingizni rad etdi.", 10 * 60000);
      else notify(prev, 'fan_lost', "💔 Siz yoqtirgan o'yinchini kimdir sizdan olib qo'ydi.", 10 * 60000);
    }
    if (ownerId !== me) alertUser(ownerId, me, 'fan_got');
    if (ownerId !== me) notify(ownerId, 'fan_got', "❤️ Sizni kimdir yoqtirib oldi! Kimligini o'yinga kirib ko'ring.", 10 * 60000);
  }
  const body = { fan: fanState(ownerId, me), state: state(me) };
  if (!r.ok) return res.status(400).json(Object.assign({ error: r.reason }, body));
  res.json(Object.assign({ ok: true, cost: r.cost }, body));
});

// Telegram bio'si (getChat). 5 daqiqa keshda turadi; olinmasa yoki yo'q bo'lsa bo'sh matn qaytadi
const bios = new Map(), BIO_TTL = 5 * 60000;
async function bioOf(id) {
  const c = bios.get(id);
  if (c && Date.now() - c.at < BIO_TTL) return c.text;
  let text = c ? c.text : '';
  try {
    const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getChat?chat_id=${id}`, { signal: AbortSignal.timeout(2500) });
    const j = await r.json();
    if (j.ok) text = String(j.result.bio || '');
    else if (j.error_code !== 429) text = '';
  } catch (e) { console.warn('bio olinmadi:', e.name); }
  bios.set(id, { text, at: Date.now() });
  return text;
}

// Profil ma'lumoti (boshqa o'yinchi): reyting jadvallari bilan bir xil formulalar
app.post('/api/player', auth, async (req, res, next) => { try {
  const me = req.tg.id, id = Math.floor(Number(req.body && req.body.id));
  const u = q.get.get(id);
  if (!u) return res.status(404).json({ error: 'no target' });
  const bio = await bioOf(id);
  const collect = collectOfUser(id);
  const collectRank = db.prepare(`SELECT COUNT(*) + 1 c FROM (${COLLECT_SRC}) WHERE v > ?`).get(collect).c;
  // ❤️ (muxlis qiymati) reytingidagi o'rni: /api/board 'likes' bilan bir xil formula
  const lf = db.prepare('SELECT value - 1 v FROM fans WHERE owner_id = ? AND holder_id IS NOT NULL AND value > 1').get(id);
  const likesRank = lf ? db.prepare('SELECT COUNT(*) + 1 c FROM fans WHERE holder_id IS NOT NULL AND value - 1 > ?').get(lf.v).c : 0;
  res.json({
    giftsTotal: u.gifts_total || 0, likesRank,
    id, kisses: u.kisses, kissRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE kisses > ?').get(u.kisses).c,
    music: u.music || 0, musicRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE music > ?').get(u.music || 0).c,
    smiles: u.smiles || 0, smileRank: db.prepare('SELECT COUNT(*) + 1 c FROM users WHERE smiles > ?').get(u.smiles || 0).c,
    collect, collectRank,
    bio,
    fan: fanState(id, me)
  });
} catch (e) { next(e); } });

// ---------- 5 kunlik kirish bonusi: 1,2,3,4,5 ❤️. Bir kun o'tkazib yuborilsa 1-kundan boshlanadi ----------
for (const col of ['streak_n', 'streak_at']) if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} INTEGER NOT NULL DEFAULT 0`);
function streakOf(u) {
  const today = periodStart('day');
  if (u.streak_at >= today) return { day: u.streak_n, claimed: true };
  return { day: u.streak_at >= today - DAY ? Math.min(5, u.streak_n + 1) : 1, claimed: false };
}
const claimStreak = db.transaction(id => {
  const s = streakOf(q.get.get(id));
  if (s.claimed) return 0;
  db.prepare('UPDATE users SET hearts = hearts + ?, streak_n = ?, streak_at = ? WHERE id = ?').run(s.day, s.day, Date.now(), id);
  return s.day;
});
app.post('/api/streak', auth, (req, res) => {
  const id = req.tg.id;
  if (!q.get.get(id)) return res.status(404).json({ error: 'no user' });
  const got = claimStreak(id);
  res.json({ ok: got > 0, got, state: state(id) });
});

// ---------- Shishalar: Yashil tekin, qolganlari bir marta sotib olinadi ----------
const BOTTLE_PRICE = 5, BOTTLES = ['kema', 'foil', 'toj', 'konyak', 'shampan2027', 'milk', 'lemonade', 'sprite', 'vip', 'baby', 'jack', 'cola', 'safir', 'fanta', 'phoenix', 'standart'];
db.exec('CREATE TABLE IF NOT EXISTS bottles (user_id INTEGER NOT NULL, bottle TEXT NOT NULL, PRIMARY KEY (user_id, bottle))');
const bottlePrice = b => b === 'shampan2027' ? 3 : BOTTLE_PRICE;
const buyBottle = db.transaction((me, bottle) => {
  if (db.prepare('SELECT 1 FROM bottles WHERE user_id = ? AND bottle = ?').get(me, bottle)) return true;   // olingan: qayta pul yechilmaydi
  if (!spend.run(bottlePrice(bottle), me, bottlePrice(bottle)).changes) return false;
  db.prepare('INSERT INTO bottles (user_id, bottle) VALUES (?, ?)').run(me, bottle);
  return true;
});
app.post('/api/bottle', auth, (req, res) => {
  const me = req.tg.id, bottle = req.body && req.body.id;
  if (!q.get.get(me) || !BOTTLES.includes(bottle)) return res.status(400).json({ error: 'bad request' });
  if (!buyBottle(me, bottle)) return res.status(400).json({ error: 'no_hearts', state: state(me) });
  res.json({ ok: true, state: state(me) });
});

// ---------- Lider paneli ----------
app.post('/api/report', auth, (req, res) => {
  const me = req.tg.id, id = Math.floor(Number(req.body && req.body.id)), kind = req.body && req.body.kind;
  if (!['photo', 'user'].includes(kind) || !targetOk(me, id)) return res.status(400).json({ error: 'bad request' });
  db.prepare('INSERT OR IGNORE INTO reports (reporter_id, target_id, kind, ts) VALUES (?,?,?,?)').run(me, id, kind, Date.now());
  res.json({ ok: true });
});
const nameOf = id => (q.get.get(id) || {}).name || 'ID ' + id;

// ---------- Adminga murojaat: bazaga yoziladi va bot orqali Bosh liderga yuboriladi ----------
db.exec('CREATE TABLE IF NOT EXISTS support (mid INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, username TEXT, text TEXT NOT NULL, ts INTEGER NOT NULL, admin_msg INTEGER)');
async function forwardSupport(m) {
  const who = `${nameOf(m.user_id)}${m.username ? ' (@' + m.username + ')' : ''}\nID: ${m.user_id}`;
  try {
    const j = await tgApi('sendMessage', { chat_id: ADMIN_ID, text: `✉️ Murojaat\n${who}\n\n${m.text}\n\nJavob berish uchun shu xabarga "Reply" qiling.` });
    if (j.ok) db.prepare('UPDATE support SET admin_msg = ? WHERE mid = ?').run(j.result.message_id, m.mid);
    else console.warn('murojaat:', j.description);
  } catch (e) { console.warn('murojaat:', e.message); }
}
// Yetib bormaganlar qayta yuboriladi
setInterval(() => db.prepare('SELECT * FROM support WHERE admin_msg IS NULL ORDER BY mid LIMIT 10').all().forEach(forwardSupport), 5 * 60000).unref();
app.post('/api/support', auth, (req, res) => {
  const id = req.tg.id, text = String((req.body && req.body.text) || '').trim().slice(0, 1000), now = Date.now();
  if (!text) return res.status(400).json({ error: 'bad request' });
  const last = db.prepare('SELECT ts FROM support WHERE user_id = ? ORDER BY mid DESC LIMIT 1').get(id);
  if (last && now - last.ts < 60000) return res.json({ ok: false, wait: true });
  const username = req.tg.username || null;
  const mid = db.prepare('INSERT INTO support (user_id, username, text, ts) VALUES (?,?,?,?)').run(id, username, text, now).lastInsertRowid;
  forwardSupport({ mid, user_id: id, username, text });
  res.json({ ok: true });
});
// Admin botda "Reply" qilsa, javob o'yinchiga boradi
async function answerSupport(msg) {
  const m = db.prepare('SELECT user_id FROM support WHERE admin_msg = ?').get(msg.reply_to_message.message_id);
  if (!m) return;
  const j = await tgApi('sendMessage', { chat_id: m.user_id, text: `👑 Admin javobi:\n\n${msg.text}` });
  await tgApi('sendMessage', { chat_id: ADMIN_ID, text: j.ok ? '✅ Javob yuborildi' : "❌ Yuborilmadi: o'yinchi botni ishga tushirmagan yoki bloklagan" });
}
// Admin so'ragan yurak Bosh lider tasdiqlaguncha shu yerda kutadi
db.exec('CREATE TABLE IF NOT EXISTS heart_requests (rid INTEGER PRIMARY KEY AUTOINCREMENT, by_id INTEGER NOT NULL, target_id INTEGER NOT NULL, delta INTEGER NOT NULL, ts INTEGER NOT NULL)');
// So'rov bir marta hal qilinadi: o'chirish va yurak yozish birga bajariladi
const decideHearts = db.transaction((rid, approve) => {
  const r = db.prepare('SELECT * FROM heart_requests WHERE rid = ?').get(rid);
  if (!r) return null;
  db.prepare('DELETE FROM heart_requests WHERE rid = ?').run(rid);
  if (approve) q.addHearts.run(r.delta, r.target_id);
  return r;
});
// ---------- Yutuq mukofoti: har bir yulduzcha uchun bir marta yurak ----------
const ACH_PRIZE = [3, 6, 9, 15, 20];   // 1–5-yulduz
db.exec('CREATE TABLE IF NOT EXISTS ach_paid (user_id INTEGER NOT NULL, name TEXT NOT NULL, level INTEGER NOT NULL, PRIMARY KEY (user_id, name, level))');
const achPay = db.transaction(id => {
  const u = q.get.get(id);
  if (!u) return { hearts: 0, stars: 0, list: [] };
  const a = ach.get(id);
  const sum = (obj, ...keys) => keys.reduce((t, k) => t + (obj['png_' + k] || 0), 0);
  const got = (...k) => sum(a.got, ...k), sent = (...k) => sum(a.sent, ...k), row = g => a.best[g] || 0, flag = f => a.flag[f] || 0;
  const A = [50, 100, 200, 500, 1000], B = [10, 20, 50, 100, 200];
  // [nomi, bosqichlar, joriy qiymat] — nom va bosqichlar index.html dagi achievementDefs bilan bir xil
  const list = [
    ["Birinchi o'pish", [1, 5, 10, 25, 50], u.kisses], ['Raundlar', [1, 10, 50, 100, 500], a.rounds], ['Saxiy', [1, 5, 10, 25, 50], a.sentN],
    ['Omadli', A, u.hearts], ['Yulduzcha', [10, 50, 100, 250, 500], u.stars], ['Liga', [1], u.kisses + u.lg_sent - u.lg_base >= 5 ? 1 : 0],
    ['Profil', [1], u.age ? 1 : 0], ['Shisha ustasi', [1], db.prepare('SELECT COUNT(*) c FROM bottles WHERE user_id = ?').get(id).c ? 1 : 0],
    ['Yangi kelgan', [1], a.rounds], ['Qurbaqa malika', [1], flag('frog')], ['Ivan shahzoda', [1], flag('ivan')], ['8-mart', [5], row('flower')],
    ['Qizlar bazmi', [1], flag('girls')], ['Jek Chumchuq', B, sent('piratehat')], ['Dengizchilar kuni', [1], flag('navy')],
    ['Liga: Pro', [100], u.stars], ['Liga: Magistr', [500], u.stars], ['Liga: Chempion', [1000], u.stars], ['Liga: Oshiq', [200], u.stars],
    ['Kinoman', [5, 20, 50, 100, 200], got('oscar')], ['Bolalar bayrami', [1], flag('toys')], ['Shirinliklar ishqibozi', [5, 10, 20], row('sweet')],
    ['Kupidon', B, got('cupidheart')], ['Miya egasi', B, got('slug') + sent('slug')], ['Barista', [5, 10, 20], row('coffee')],
    ['Somelye', B, got('wine')], ["Tog'lik", B, got('lemonwater')], ['Achchiq qalampir', B, got('chili')], ['Sportchi', B, got('milk')],
    ['Doimiy mehmon', [10, 20, 30], a.run], ['Xeminguey', B, got('mojito')], ['Guru', [30, 90, 365], a.days], ['Fanat', [30, 60, 180, 300, 600], a.mins],
    ["To'y", [1], flag('wed')], ['Barmen', [5, 10, 20], row('alco')], ['Meksika', B, got('strawhat')], ['Janob Pomidor', [5, 10, 20, 50, 100], got('g_tomato')],
    ['Zargar', [5, 10, 20, 50], sent('weddingring1', 'weddingring2', 'weddingring3', 'weddingring4')],
    ["Qahvaxo'r", [1, 3, 5, 10, 20], sent('latte', 'coffeephoto', 'starbucks')], ["Tog' shohi", [50, 100, 300, 500, 1000], a.table],
    ['Ekstravert', [3, 10, 20, 40, 70], q.invited.get(id).c], ['Kuba', B, got('romcola')], ['Hushyor', [10], row('soft')],
    ["Yig'in", [1], flag('caps')], ["O'lik sandig'i", [1], flag('chest')], ['Daniya shahzodasi', [5, 10, 20, 50, 100], got('crown', 'g_crown1', 'g_crown2', 'g_crown3')],
    ['Motsart', [1], flag('mozart')]
  ];
  const add = db.prepare('INSERT OR IGNORE INTO ach_paid (user_id, name, level) VALUES (?, ?, ?)');
  let hearts = 0, stars = 0;
  const paid = [];   // klient har biriga alohida oyna ko'rsatadi
  for (const [name, lv, value] of list) lv.forEach((need, i) => {
    if (value >= need && add.run(id, name, i + 1).changes) { hearts += ACH_PRIZE[i]; stars++; paid.push({ name, level: i + 1, hearts: ACH_PRIZE[i] }); }
  });
  if (hearts) q.addHearts.run(hearts, id);
  return { hearts, stars, list: paid };
});
app.post('/api/ach-claim', auth, (req, res) => {
  const r = achPay(req.tg.id);
  res.json(Object.assign(r, r.hearts ? { state: state(req.tg.id) } : {}));
});

app.post('/api/admin', auth, (req, res) => {
  const me = req.tg.id, role = roleOf(me), b = req.body || {};
  if (role === 'user') return res.status(403).json({ error: 'forbidden' });
  const id = Math.floor(Number(b.id));
  const validId = Number.isSafeInteger(id) && id > 0;
  const deny = (code, error) => res.status(code).json({ error });
  const log = text => db.prepare('INSERT INTO admin_log (ts, by_id, text) VALUES (?,?,?)').run(Date.now(), me, text);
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
  } else if (b.action === 'give') {
    // Smayl, musiqa va o'pich: faqat Bosh lider
    const G = { smile: ['smile_wallet', '😊'], music: ['music', '🎵'], kiss: ['kisses', '💋'], like: ['value', '❤️ yoqtirish'], collect: ['collect_bonus', '💞 yoqtirish olgan'] };
    const g = Object.prototype.hasOwnProperty.call(G, b.what) && G[b.what], u = validId && q.get.get(id), d = Math.trunc(Number(b.delta));
    if (role !== 'super') return deny(403, 'forbidden');
    if (!g || !u || !d || Math.abs(d) > 1000000) return deny(400, 'bad request');
    // ❤️ yoqtirish soni muxlis qiymatida turadi (son = value - 1), qolganlari users jadvalida
    if (b.what === 'like') fanQ.ensure.run(id);
    const cur = b.what === 'like' ? fanQ.get.get(id).value - 1 : u[g[0]];
    const real = Math.max(0, cur + d) - cur;
    db.prepare(b.what === 'like' ? 'UPDATE fans SET value = value + ? WHERE owner_id = ?' : `UPDATE users SET ${g[0]} = ${g[0]} + ? WHERE id = ?`).run(real, id);
    // qo'lda berilgan o'pich liga shartiga (5 ta) sanalmaydi — qoida hammaga bir xil
    if (b.what === 'kiss') db.prepare('UPDATE users SET lg_base = lg_base + ? WHERE id = ?').run(real, id);
    log(`${nameOf(id)}: ${real > 0 ? '+' : ''}${real} ${g[1]}`);
  } else if (b.action === 'approveHearts' || b.action === 'rejectHearts') {
    if (role !== 'super') return deny(403, 'forbidden');
    const ok = b.action === 'approveHearts';
    const r = decideHearts(Math.floor(Number(b.rid)) || 0, ok);
    if (!r) return deny(404, 'no request');
    log(`${nameOf(r.target_id)}: +${r.delta} ❤️ ${ok ? 'tasdiqlandi' : 'rad etildi'} (so'ragan: ${nameOf(r.by_id)})`);
  } else if (b.action === 'ban' || b.action === 'unban') {
    // Bosh liderni hech kim, liderlarni faqat Bosh lider bloklaydi
    if (!validId || id === me || id === ADMIN_ID || (role !== 'super' && roleOf(id) !== 'user')) return deny(403, 'forbidden');
    db.prepare(b.action === 'ban' ? 'INSERT OR IGNORE INTO bans (id) VALUES (?)' : 'DELETE FROM bans WHERE id = ?').run(id);
    log(`${nameOf(id)}: ${b.action === 'ban' ? '🚫 bloklandi' : '✅ blokdan chiqarildi'}`);
  } else if (b.action === 'addAdmin' || b.action === 'removeAdmin') {
    if (role !== 'super' || !validId || id === ADMIN_ID) return deny(403, 'forbidden');
    if (b.action === 'addAdmin') { db.prepare('INSERT OR IGNORE INTO admins (id) VALUES (?)').run(id); db.prepare('DELETE FROM bans WHERE id = ?').run(id); }
    else db.prepare('DELETE FROM admins WHERE id = ?').run(id);
    log(`${nameOf(id)}: ${b.action === 'addAdmin' ? 'lider qilindi' : 'liderlikdan olindi'}`);
  } else if (b.action === 'closeReport') {
    db.prepare('DELETE FROM reports WHERE rid = ?').run(Math.floor(Number(b.rid)) || 0);
  } else if (b.action !== 'list') return deny(400, 'bad request');
  const su = validId && roleOf(me) === 'super' ? q.get.get(id) : null;
  res.json({
    stats: su ? { id, smile: su.smile_wallet, music: su.music, kiss: su.kisses, like: ((fanQ.get.get(id) || { value: 1 }).value) - 1, collect: collectOfUser(id) } : null,
    role: roleOf(me),
    superId: ADMIN_ID,
    pending,
    requests: role === 'super' ? db.prepare('SELECT * FROM heart_requests ORDER BY ts').all().map(r => ({ rid: r.rid, id: r.target_id, name: nameOf(r.target_id), by: nameOf(r.by_id), delta: r.delta })) : [],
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
// Narxni rubl/dollarda ko'rsatish uchun Markaziy bank kursi (6 soatda bir yangilanadi)
let rates = null, ratesAt = 0;
app.get('/api/rates', async (req, res) => {
  if (Date.now() - ratesAt > 6 * 3600000) {
    ratesAt = Date.now();
    try {
      const list = await (await fetch('https://cbu.uz/uz/arkhiv-kursov-valyut/json/', { signal: AbortSignal.timeout(5000) })).json();
      const get = c => { const x = list.find(v => v.Ccy === c); return Number(x.Rate) / Number(x.Nominal || 1); };
      const next = { RUB: get('RUB'), USD: get('USD') };
      if (next.RUB > 0 && next.USD > 0) rates = next;
    } catch (e) { console.warn('kurs olinmadi:', e.message); }
  }
  res.json(rates || {});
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
  if (!WEBHOOK_SECRET || req.get('X-Telegram-Bot-Api-Secret-Token') !== WEBHOOK_SECRET) return res.sendStatus(403);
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
    } else if (u.message && u.message.from && u.message.from.id === ADMIN_ID && u.message.reply_to_message && u.message.text) {
      await answerSupport(u.message);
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
// Ramka rasmlari: ramkalar/, public/ramkalar/ yoki loyiha ildizidan topiladi (katta-kichik harf farqi yo'q)
const FRAME_DIRS = ['ramkalar', 'public/ramkalar', '.', 'public'].map(d => path.join(__dirname, d));
function findFrame(file) {
  if (!/^[\w-]+\.webp$/i.test(file)) return null;
  const want = file.toLowerCase();
  for (const dir of FRAME_DIRS) {
    let names; try { names = require('fs').readdirSync(dir); } catch { continue; }
    const hit = names.find(n => n.toLowerCase() === want);
    if (hit) return path.join(dir, hit);
  }
  return null;
}
app.get('/ramkalar/:file', (req, res) => {
  const found = findFrame(req.params.file);
  if (!found) { console.warn('Ramka rasmi topilmadi:', req.params.file); return res.sendStatus(404); }
  res.sendFile(found, { maxAge: '7d' });
});
// O'yin fayli katta: server ishga tushganda bir marta siqiladi (gzip), shunda telefonga kamroq ma'lumot yuklanadi
const indexFile = path.join(__dirname, hasPublic ? 'public/index.html' : 'index.html');
let indexGz = null, indexTag = '';
try {
  const raw = require('fs').readFileSync(indexFile);
  indexGz = require('zlib').gzipSync(raw, { level: 9 });
  indexTag = '"' + crypto.createHash('sha1').update(raw).digest('hex') + '"';
} catch (e) { console.warn('index.html siqilmadi:', e.message); }
app.get(['/', '/index.html'], (req, res, next) => {
  if (!indexGz || !req.acceptsEncodings('gzip')) return next();
  res.set({ ETag: indexTag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' });
  if (req.get('If-None-Match') === indexTag) return res.status(304).end();   // o'zgarmagan bo'lsa qayta yuklanmaydi
  res.set('Content-Encoding', 'gzip').type('html').send(indexGz);
});
if (hasPublic) app.use(express.static(path.join(__dirname, 'public')));
else app.get(['/', '/index.html'], (_, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.use((err, req, res, next) => { console.error(err); res.status(err.status || 500).json({ error: 'server_error' }); });
const server = app.listen(PORT, () => console.log(`Server tayyor: http://localhost:${PORT} | baza: ${path.resolve(env.DB_FILE || './data.sqlite')} | o'yinchilar: ${db.prepare('SELECT COUNT(*) c FROM users').get().c}`));
const verifyActive = d => { const u = verifyInitData(d); return u && !isBanned(u.id) ? u : null; };
const tables = require('./tables')({ server, verifyInitData: verifyActive, DEV_MODE: false, db, q, ensureUser, awardKiss, addPts, kissPts, giftSent, state, ach, DAY });
checkSeason();

// O'chib qolgan paytda kutib qolgan o'pishlar yoziladi
for (const r of db.prepare('SELECT pid FROM pending_kisses').all()) landKiss(r.pid);
