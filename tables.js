'use strict';
// Stollar: o'rindiqlar, navbat, shisha, tanlovlar, chat, sovg'alar va stol almashtirish (WebSocket, /ws)
const { WebSocketServer } = require('ws');

module.exports = function setupTables({ server, verifyInitData, DEV_MODE, db, q, ensureUser, awardKiss }) {
  const SEATS = 12;
  const TABLES = 100;        // stol raqamlari: 1..100
  const validTable = n => Number.isInteger(n) && n >= 1 && n <= TABLES;
  const AWAIT_MS = 10000;    // shisha aylantirish uchun navbat egasiga beriladigan vaqt
  const SPIN_MS = 3300;      // shisha aylanish animatsiyasi
  const CHOOSE_MS = 10000;   // ikkala o'yinchi uchun BITTA umumiy vaqt
  const RESULT_MS = 2800;    // natija ko'rsatilgach keyingi navbat
  const GIFT_TTL = 15 * 60 * 1000;

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
  const online = new Map();      // userId -> conn
  const tables = new Map();      // tableId -> table
  const sessions = new Map();    // userId -> { gifts: { icon: soni }, kisses, sid } — o'yinga har yangi kirganda 0 dan boshlanadi
  let nextSid = 1;
  const giftFeed = [];           // oxirgi tashlangan sovg'alar (lenta uchun)

  const send = (c, o) => { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(o)); };
  const members = t => t.seats.filter(Boolean);
  const cast = (t, o, except) => { for (const c of members(t)) if (c !== except) send(c, o); };
  const rand = a => a[Math.floor(Math.random() * a.length)];
  const counts = t => {
    const ms = t ? members(t) : [];
    const m = ms.filter(c => c.gender === 'M').length;
    return { m, f: ms.length - m };
  };

  // 💋 va ⭐ sonlarini stoldagi hammaga yuborish
  const castStats = t => cast(t, { t: 'stats', seats: members(t).map(c => { const p = pub(c); return { seat: p.seat, stars: p.stars, kisses: p.kisses, total: p.total, hearts: p.hearts }; }) });

  // O'pich sovg'asi yuzga tushganda (server.js chaqiradi): sonlar stoldagi hammaga darhol yangilanadi
  function refreshKisses(userId) {
    const c = online.get(userId), t = c && tables.get(c.tableId), u = q.get.get(userId);
    if (!c || !u) return;
    c.session.kisses++;
    if (t) castStats(t);
  }

  // ---------- Stol va o'rindiqlar ----------
  function createTable(id) {
    if (!id) {
      const free = []; for (let n = 1; n <= TABLES; n++) if (!tables.has(n)) free.push(n);
      if (!free.length) return null;
      id = rand(free);
    }
    const t = { id, seats: Array(SEATS + 1).fill(null), turn: null, phase: 'idle', timer: null, deadline: 0, match: null, chat: [] };
    tables.set(id, t);
    return t;
  }
  function pickOther(exceptId) {
    const cand = [...tables.values()].filter(t => t.id !== exceptId && members(t).length > 0 && members(t).length < SEATS);
    return cand.length ? rand(cand) : null;
  }
  function pub(c) {
    const u = q.get.get(c.id) || {};
    return { seat: c.seat, id: c.id, name: c.name, img: c.img, gender: c.gender, flag: c.flag, frame: c.frame, gifts: c.session.gifts, sid: c.session.sid, stars: u.stars || 0, kisses: c.session.kisses, total: u.kisses || 0, hearts: u.hearts || 0 };
  }
  function tableMsg(t, c) {
    return { t: 'table', id: t.id, me: c.seat, seats: members(t).map(pub), turn: t.turn, phase: t.phase, ms: Math.max(0, t.deadline - Date.now()) };
  }
  function castTable(t) { for (const c of members(t)) send(c, tableMsg(t, c)); }

  function join(c, t) {
    const free = []; for (let s = 1; s <= SEATS; s++) if (!t.seats[s]) free.push(s);
    c.seat = rand(free); c.tableId = t.id; t.seats[c.seat] = c;
    send(c, { t: 'chat_hist', msgs: t.chat });
    castTable(t);
    // Stolda qo'shiq ketayotgan bo'lsa (6 daqiqagacha), yangi kirganga o'sha joyidan qo'yib beriladi
    const s = t.music;
    if (s && Date.now() - s.at < 6 * 60 * 1000) {
      // Qo'ygan odam chiqib ketgan yoki qayta ulangan bo'lsa ham qo'shiq davom etadi
      const seatOf = id => (members(t).find(x => x.id === id) || {}).seat || null;
      send(c, Object.assign({}, s.m, { from: seatOf(s.by.id), by: s.by, to: seatOf(s.toId), start: Math.floor((Date.now() - s.at) / 1000) }));
    }
    if (members(t).length >= 2 && t.phase === 'idle') ensureTurn(t);
  }
  function leave(c) {
    const t = tables.get(c.tableId);
    if (!t) return;
    const seat = c.seat;
    t.seats[seat] = null; c.tableId = null; c.seat = 0;
    c.recent = [t.id, ...c.recent.filter(x => x !== t.id)].slice(0, 6);
    if (!members(t).length) { clearTimeout(t.timer); tables.delete(t.id); return; }
    const inMatch = t.match && (t.match.p1 === seat || t.match.p2 === seat);
    castTable(t);
    if ((t.phase === 'spin' || t.phase === 'choose') && inMatch) abort(t);
    else if (t.phase === 'await' && t.turn === seat) { t.turn = nextSeat(t, seat); ensureTurn(t); }
    else if (members(t).length < 2) ensureTurn(t);
  }

  // ---------- O'yin: navbat → shisha → tanlov → natija ----------
  function nextSeat(t, from) {
    for (let k = 1; k <= SEATS; k++) { const s = ((from - 1 + k) % SEATS) + 1; if (t.seats[s]) return s; }
    return null;
  }
  function ensureTurn(t) {
    clearTimeout(t.timer); t.match = null;
    if (members(t).length < 2) { t.phase = 'idle'; t.turn = null; t.deadline = 0; cast(t, { t: 'turn', seat: null }); return; }
    if (!t.turn || !t.seats[t.turn]) t.turn = nextSeat(t, t.turn || 0);
    t.phase = 'await'; t.deadline = Date.now() + AWAIT_MS;
    cast(t, { t: 'turn', seat: t.turn, ms: AWAIT_MS });
    t.timer = setTimeout(() => doSpin(t), AWAIT_MS + 300);
  }
  function doSpin(t) {
    if (t.phase !== 'await') return;
    clearTimeout(t.timer);
    const p1 = t.seats[t.turn];
    if (!p1) return ensureTurn(t);
    const others = members(t).filter(c => c !== p1);
    if (!others.length) return ensureTurn(t);
    const opposite = others.filter(c => c.gender && p1.gender && c.gender !== p1.gender);   // qoida: avval qarama-qarshi jins
    const p2 = rand(opposite.length ? opposite : others);
    t.match = { p1: p1.seat, p2: p2.seat, c1: null, c2: null, b1: null, b2: null, step: 1 };
    t.phase = 'spin';
    cast(t, { t: 'spin', from: p1.seat, to: p2.seat });
    t.timer = setTimeout(() => startChoose(t), SPIN_MS);
  }
  function startChoose(t) {
    if (t.phase !== 'spin') return;
    t.phase = 'choose'; t.deadline = Date.now() + CHOOSE_MS;
    cast(t, { t: 'stage', p1: t.match.p1, p2: t.match.p2, ms: CHOOSE_MS });
    t.timer = setTimeout(() => timeoutChoose(t), CHOOSE_MS + 400);
  }
  const boostOf = b => ({ kiss: !!(b && b.kiss), double: !!(b && b.double) });
  const gainOf = b => { let g = 1; if (b.kiss) g += 2; if (b.double) g *= 2; return Math.min(6, g); };
  // "Kiss" bosilsa, sherik o'yinchiga darhol 1 💋 va 1 ⭐ yoziladi (sherik rad etsa ham)
  function giveKiss(t, seat) {
    const c = t.seats[seat];
    if (!c) return;
    q.kiss.run(c.id); q.kissEv.run(c.id, Date.now()); q.addStars.run(1, c.id);
    c.session.kisses++;
    castStats(t);
  }
  function onChoice(c, msg) {
    const t = tables.get(c.tableId), m = t && t.match;
    if (!t || t.phase !== 'choose' || !m) return;
    const v = msg.v === 'kiss' ? 'kiss' : msg.v === 'refuse' ? 'refuse' : null;
    if (!v) return;
    // Tugmalar ikkalasiga bir vaqtda chiqadi: javoblar istalgan tartibda qabul qilinadi
    if (c.seat === m.p1 && !m.c1) { m.c1 = v; m.b1 = boostOf(msg.boost); }
    else if (c.seat === m.p2 && !m.c2) { m.c2 = v; m.b2 = boostOf(msg.boost); }
    else return;
    // Mijozlarga esa har doim tartib bilan yuboriladi: avval p1, keyin p2
    if (m.step === 1 && m.c1) { m.step = 2; cast(t, { t: 'choice', seat: m.p1, v: m.c1, step: 1 }); if (m.c1 === 'kiss') giveKiss(t, m.p2); }
    if (m.step === 2 && m.c2) { m.step = 3; cast(t, { t: 'choice', seat: m.p2, v: m.c2, step: 2 }); if (m.c2 === 'kiss') giveKiss(t, m.p1); finish(t, false); }
  }
  function timeoutChoose(t) {
    if (t.phase !== 'choose') return;
    const m = t.match;   // kim nimani tanlashga ulgurgani (tanlamagan bo'lsa null)
    cast(t, { t: 'timeout', c1: m.c1, c2: m.c2 });
    if (m.step === 1 && m.c2 === 'kiss') giveKiss(t, m.p1);   // p2 bosgan, p1 ulgurmagan: hali hisoblanmagan
    finish(t, true);
  }
  function finish(t, timedOut) {
    clearTimeout(t.timer);
    const m = t.match; t.phase = 'result'; t.deadline = 0;
    if (!timedOut && m.c1 === 'kiss' && m.c2 === 'kiss') {
      for (const [seat, b] of [[m.p1, m.b1], [m.p2, m.b2]]) { const c = t.seats[seat]; if (c) { awardKiss(c.id, gainOf(b)); } }
      castStats(t);
    }
    const from = m.p1;
    t.timer = setTimeout(() => { t.turn = nextSeat(t, from); ensureTurn(t); }, RESULT_MS);
  }
  function abort(t) {
    clearTimeout(t.timer); t.match = null; t.phase = 'idle';
    cast(t, { t: 'abort' });
    t.timer = setTimeout(() => ensureTurn(t), 600);
  }

  // ---------- Xabarlar ----------
  function onChat(c, msg) {
    const t = tables.get(c.tableId); if (!t) return;
    const text = String(msg.text || '').trim().slice(0, 300);
    const now = Date.now();
    if (!text || now - c.lastChat < 600) return;
    c.lastChat = now;
    const m = { id: c.id, name: c.name, img: c.img, text, ts: now };
    t.chat.push(m); if (t.chat.length > 40) t.chat.shift();
    cast(t, { t: 'chat', m });
  }
  function onGift(c, msg) {
    const t = tables.get(c.tableId); if (!t) return;
    const icon = String(msg.icon || '').slice(0, 24), k = Math.floor(Number(msg.k));
    if (!icon || !(k >= 0 && k < 500)) return;
    const to = [...new Set((Array.isArray(msg.to) ? msg.to : []).map(Number))].filter(s => s !== c.seat && t.seats[s]).slice(0, 11);
    if (!to.length) return;
    for (const s of to) {
      const g = t.seats[s].session.gifts;
      if (g[icon] || Object.keys(g).length < 40) g[icon] = (g[icon] || 0) + 1;
    }
    giftFeed.unshift({ table: t.id, ts: Date.now(), from: { id: c.id, name: c.name, img: c.img }, icon });
    giftFeed.length = Math.min(giftFeed.length, 40);
    cast(t, { t: 'gift', from: c.seat, to, k, icon }, c);
  }
  // Musiqa: stoldagi boshqa hamma o'yinchiga yuboriladi (yuborgan odamda o'zi ijro etiladi)
  function onMusic(c, msg) {
    const t = tables.get(c.tableId); if (!t) return;
    const title = String(msg.title || '').trim().slice(0, 200);
    const vid = /^[\w-]{11}$/.test(String(msg.vid || '')) ? String(msg.vid) : null;
    const now = Date.now();
    if (!title || now - (c.lastMusic || 0) < 3000) return;
    c.lastMusic = now;
    const to = Number.isInteger(msg.to) && t.seats[msg.to] ? msg.to : null;
    const m = { t: 'music', from: c.seat, title, vid, to, one: !!msg.one };
    t.music = { m, by: { id: c.id, name: c.name, img: c.img }, toId: to ? t.seats[to].id : null, at: now };   // keyin kirganlar ham eshitishi uchun
    cast(t, m, c);
  }
  const friendIds = id => {
    const ids = new Set(db.prepare('SELECT id FROM users WHERE referrer_id = ?').all(id).map(r => r.id));
    const me = q.get.get(id); if (me && me.referrer_id) ids.add(me.referrer_id);
    return ids;
  };
  function onRibbon(c, msg) {
    const now = Date.now(), recent = [], seen = new Set([c.tableId]);
    // Mijozda saqlangan stollar ham so'raladi: o'yinchilar soni ular uchun ham yangi bo'ladi
    const asked = Array.isArray(msg.ids) ? msg.ids.slice(0, 5).filter(validTable) : [];
    for (const id of [...asked, ...c.recent]) { if (seen.has(id) || recent.length >= 10) continue; seen.add(id); recent.push({ n: id, ...counts(tables.get(id)) }); }
    const fr = friendIds(c.id), friends = [];
    for (const id of fr) { const o = online.get(id); if (o && o.tableId && o.tableId !== c.tableId) friends.push({ id: o.id, name: o.name, img: o.img, table: o.tableId, ...counts(tables.get(o.tableId)) }); }
    const gifts = [], gseen = new Set();
    for (const e of giftFeed) {
      if (now - e.ts > GIFT_TTL || !tables.has(e.table) || e.table === c.tableId || gseen.has(e.table)) continue;
      gseen.add(e.table); gifts.push({ table: e.table, from: e.from, icon: e.icon, ts: e.ts, ...counts(tables.get(e.table)) });
      if (gifts.length >= 8) break;
    }
    send(c, { t: 'ribbon', recent, friends: friends.slice(0, 10), gifts });
  }
  function onSwitch(c, msg) {
    const cur = tables.get(c.tableId);
    let target;
    if (msg.to != null) {
      const n = Math.floor(Number(msg.to));
      if (!validTable(n)) return;
      if (n === c.tableId) return send(c, { t: 'toast', m: 'Siz allaqachon shu stoldasiz' });
      target = tables.get(n);
      if (target && members(target).length >= SEATS) return send(c, { t: 'toast', m: "Bu stol to'la" });
      if (!target) target = createTable(n);
    } else {
      // Tasodifiy stol: 1..100 orasidagi istalgan stol (joriy va to'la stollardan tashqari)
      const open = [];
      for (let n = 1; n <= TABLES; n++) if (n !== c.tableId && (!tables.has(n) || members(tables.get(n)).length < SEATS)) open.push(n);
      if (!open.length) return send(c, { t: 'toast', m: "Hozircha bo'sh stol yo'q" });
      const n = rand(open);
      target = tables.get(n) || createTable(n);
    }
    if (cur) leave(c);
    join(c, target);
  }
  function onProfile(c, msg) {
    if (msg.gender === 'M' || msg.gender === 'F') c.gender = msg.gender;
    if (typeof msg.flag === 'string') c.flag = msg.flag.slice(0, 8);
    if (msg.frame === null || Number.isInteger(msg.frame)) c.frame = msg.frame;
    if (typeof msg.name === 'string' && msg.name.trim()) c.name = msg.name.trim().slice(0, 40);
    const t = tables.get(c.tableId); if (t) castTable(t);
  }

  // ---------- Ulanish ----------
  wss.on('connection', ws => {
    let c = null, count = 0;
    const rate = setInterval(() => { count = 0; }, 1000);
    const helloTimer = setTimeout(() => { if (!c) ws.close(4001, 'hello'); }, 10000);
    ws.isAlive = true; ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', raw => {
      if (++count > 30) return ws.close(4002, 'rate');
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg.t !== 'string') return;
      if (!c) {
        if (msg.t !== 'hello') return;
        let user = verifyInitData(msg.initData);
        if (!user && DEV_MODE && msg.dev) user = { id: Number(msg.dev), first_name: 'Dev' + msg.dev, is_premium: !!msg.premium };
        if (!user || !Number.isFinite(user.id)) return ws.close(4003, 'auth');
        clearTimeout(helloTimer);
        ensureUser(user, msg.start_param);
        const old = online.get(user.id);
        if (old) { leave(old); old.ws.close(4000, 'replaced'); }
        // resume = ulanish uzilib qayta tiklandi (o'yin yopilmagan): hisob saqlanadi
        if (!msg.resume || !sessions.has(user.id)) sessions.set(user.id, { gifts: {}, kisses: 0, sid: nextSid++ });
        const row = q.get.get(user.id);
        c = { ws, id: user.id, name: row.name || 'Player', img: row.avatar || '', gender: row.gender === 'F' || row.gender === 'M' ? row.gender : (msg.gender === 'F' ? 'F' : 'M'), flag: String(msg.flag || '🇺🇿').slice(0, 8), frame: Number.isInteger(msg.frame) ? msg.frame : null,
              session: sessions.get(user.id), tableId: null, seat: 0, recent: [], lastChat: 0 };
        online.set(user.id, c);
        // Ulanish uzilib qayta ulangan bo'lsa (masalan, o'yin pastga tushirilganda), avvalgi stolga qaytariladi
        const back = msg.resume && Number.isInteger(msg.table) ? tables.get(msg.table) : null;
        const first = back && members(back).length < SEATS ? back : (pickOther(null) || createTable());
        if (!first) { send(c, { t: 'toast', m: "Hamma stollar to'la, birozdan keyin kiring" }); return ws.close(4004, 'full'); }
        join(c, first);
        return;
      }
      switch (msg.t) {
        case 'spin': { const t = tables.get(c.tableId); if (t && t.phase === 'await' && t.turn === c.seat) doSpin(t); break; }
        case 'choice': onChoice(c, msg); break;
        case 'chat': onChat(c, msg); break;
        case 'gift': onGift(c, msg); break;
        case 'music': onMusic(c, msg); break;
        case 'ribbon': onRibbon(c, msg); break;
        case 'switch': onSwitch(c, msg); break;
        case 'profile': onProfile(c, msg); break;
      }
    });
    ws.on('close', () => {
      clearInterval(rate); clearTimeout(helloTimer);
      if (c && online.get(c.id) === c) { leave(c); online.delete(c.id); }
    });
    ws.on('error', () => {});
  });
  setInterval(() => wss.clients.forEach(ws => { if (!ws.isAlive) return ws.terminate(); ws.isAlive = false; ws.ping(); }), 25000).unref();
  return { refreshKisses };
};
