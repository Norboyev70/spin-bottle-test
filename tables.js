'use strict';
// Stollar: o'rindiqlar, navbat, shisha, tanlovlar, chat, sovg'alar va stol almashtirish (WebSocket, /ws)
const { WebSocketServer } = require('ws');

module.exports = function setupTables({ server, verifyInitData, db, q, ensureUser, awardKiss, addPts, kissPts }) {
  const SEATS = 12;
  const TABLES = 100;        // stol raqamlari: 1..100
  const validTable = n => Number.isInteger(n) && n >= 1 && n <= TABLES;
  const AWAIT_MS = 10000;    // shisha aylantirish uchun navbat egasiga beriladigan vaqt
  const SPIN_MS = 3300;      // shisha aylanish animatsiyasi
  const CHOOSE_MS = 10000;   // ikkala o'yinchi uchun BITTA umumiy vaqt
  const RESULT_MS = 2800;    // natija ko'rsatilgach keyingi navbat
  const GIFT_TTL = 15 * 60 * 1000;
  // Sovg'a narxlari. Tartibi index.html dagi giftList bilan bir xil bo'lishi SHART (k = tartib raqami)
  const GIFTS = [
    ['png_crown', 60], ['png_vip', 40], ['🏎️', 20], ['png_jester', 15], ['png_bouquet', 5], ['png_bow_pink', 5],
    ['png_bow_blue', 5], ['png_cocktail', 2], ['png_tomato', 2], ['png_lemonwater', 1], ['png_limeshot', 3],
    ['png_bunny', 10], ['png_grapecocktail', 4], ['png_dollar', 50], ['png_brandy', 5], ['png_bosscap', 12], ['png_feather', 20],
    ['png_hookah', 15], ['png_icecrown', 60], ['png_tophat', 12], ['png_pearlshell', 40], ['png_spartan', 25], ['png_orangecocktail', 4],
    ['png_poison', 4], ['png_musketeer', 12], ['png_oscar', 35], ['png_pacifier', 3], ['png_coconut', 6], ['png_jackbox', 10],
    ['png_napoleon', 15], ['png_pickle', 2], ['png_turban', 25], ['png_mic', 8], ['png_voodoo', 6], ['png_jam', 3],
    ['png_chili', 2], ['png_colander', 3], ['png_genie', 30], ['png_oj', 2], ['png_coffeecup', 3], ['png_champagne', 5],
    ['png_beer', 2], ['png_martini', 4], ['png_rose2', 3], ['png_earrbox', 25], ['png_lovepack', 5], ['png_iloveyou_btn', 8],
    ['png_maracas2', 10], ['png_pinkheartbow', 12], ['png_heartglasses', 15], ['png_redheels2', 20], ['png_redheart', 30], ['png_drumpurple', 6],
    ['png_harpgold', 25], ['png_bucketnote', 10], ['png_grandpiano', 50], ['png_coffeephoto', 3], ['png_vipchampagne', 30],
    ['png_cocktailstar', 8], ['png_fries', 3], ['png_viplegbox', 15], ['png_clutch', 12], ['png_viproses', 20], ['png_hamburger', 3],
    ['png_candyheartcup', 4], ['png_vipgold', 50], ['png_viplovering', 25], ['png_vipkalash', 35], ['png_blackring', 15], ['png_blackrose', 12],
    ['png_blackcrown', 35], ['png_fireheart', 10], ['png_bandageheart', 2], ['png_heartred', 2], ['png_rolexblack', 40], ['png_goldsignet', 20],
    ['png_prankbox', 5], ['png_sparkhearts', 12], ['png_glowrose', 20], ['png_cupidheart', 15], ['png_loveglow', 2], ['png_impcrown', 40],
    ['png_blackcrown2', 35], ['png_piratehat', 12], ['png_rosehat', 15], ['png_lipsheart', 8], ['png_kisspink', 2], ['png_kissglossy', 2],
    ['png_fedora', 20], ['png_phone', 25], ['png_watch', 40], ['png_sbcap', 10], ['png_cake', 15], ['png_mousemask', 25],
    ['png_studheels', 20], ['png_strawberry', 4], ['png_aquagem', 30], ['png_goldcrown2', 40], ['png_crowncap', 10], ['png_luxtable', 50],
    ['png_tiara', 15], ['png_weddress', 30], ['png_crystalheels', 25], ['png_rosebouquet2', 20], ['png_goldpistol', 35], ['png_tableflag', 10],
    ['png_piratehat2', 12], ['png_beret', 10], ['png_salyut', 30], ['png_heartdevil', 10], ['png_brokenheart', 5], ['png_heartangel', 10],
    ['png_maroccantea', 3], ['png_crown4', 50], ['png_wholeegg', 2], ['png_starbucks', 3], ['png_alarmclock', 5], ['png_manygifts1', 10], ['png_snakepot', 10], ['png_noteshatw', 10], ['png_furhandcuffs', 12], ['png_bra1', 12], ['png_pants1', 12], ['png_leatherbra', 15], ['png_leathergag1', 15], ['png_ringflower', 25], ['png_ringiy', 25], ['png_ringwhite', 30], ['png_rolexwhite', 45], ['png_pinacolada', 5], ['png_sexonthebeach', 5], ['png_b52', 3], ['png_daiquiri', 5], ['png_tarhun', 2], ['png_mojito', 4], ['png_latte', 3], ['png_bloodymary', 4], ['png_pilotka', 10], ['png_rasta', 12], ['png_kotelok', 12], ['png_cappy', 10], ['png_strawhat', 12], ['png_weddingring1', 30], ['png_weddingring2', 30], ['png_weddingring3', 35], ['png_weddingring4', 25], ['png_dice', 1], ['png_romcola', 5], ['png_clownhat', 15], ['png_bunnyears', 10], ['png_foxears', 10], ['png_cowears', 10], ['png_bearears', 10], ['png_lgbirds', 10], ['png_lgcakehim', 10], ['png_lgcakeher', 10]
  ];
  // Liga sovg'alari: 1–4-o'rin uchun 3 kunga ochiladi
  const LG = ['png_lgbirds', 'png_lgcakehim', 'png_lgcakeher', 'png_heartangel', 'png_heartdevil', 'png_brokenheart'];
  const lgOpen = id => (q.get.get(id).lg_gifts || 0) > Date.now();
  // Lab sovg'alarining pulini /api/gift-kiss yechadi
  const LIPS = ['png_lipsheart', 'png_kisspink', 'png_kissglossy'];
  const pay = db.prepare('UPDATE users SET hearts = hearts - ? WHERE id = ? AND hearts >= ?');
  const take = { kiss: db.prepare('UPDATE users SET b_kiss = b_kiss - 1 WHERE id = ? AND b_kiss > 0'),
                 double: db.prepare('UPDATE users SET b_double = b_double - 1 WHERE id = ? AND b_double > 0') };
  // Boost faqat zaxirada bo'lsa hisoblanadi va zaxiradan ayriladi
  const useBoost = (id, b) => ({ kiss: b.kiss && take.kiss.run(id).changes === 1, double: b.double && take.double.run(id).changes === 1 });

  // To'lov cheklari: server.js pul yechgach yozadi, stolga yuborilganda bir marta ishlatiladi
  const receipts = new Map();   // "userId|nima" -> [muddati]
  const fresh = key => (receipts.get(key) || []).filter(exp => exp > Date.now());
  function paid(userId, what) { const key = userId + '|' + what; receipts.set(key, [...fresh(key), Date.now() + 60000]); }
  function usePaid(userId, what) {
    const key = userId + '|' + what, list = fresh(key);
    if (!list.length) return false;
    list.shift(); receipts.set(key, list);
    return true;
  }

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
  const online = new Map();      // userId -> conn
  const tables = new Map();      // tableId -> table
  // Stoldagi holat (avatardagi sovg'alar, 💋, oxirgi stol) bazada saqlanadi: qayta kirganda yoki server o'chib yonsa ham davom etadi
  db.exec('CREATE TABLE IF NOT EXISTS sessions (user_id INTEGER PRIMARY KEY, sid INTEGER NOT NULL, gifts TEXT NOT NULL, kisses INTEGER NOT NULL, table_id INTEGER)');
  const sesGet = db.prepare('SELECT * FROM sessions WHERE user_id = ?');
  const sesPut = db.prepare('INSERT OR REPLACE INTO sessions (user_id, sid, gifts, kisses, table_id) VALUES (?,?,?,?,?)');
  let nextSid = (db.prepare('SELECT MAX(sid) m FROM sessions').get().m || 0) + 1;
  const save = c => sesPut.run(c.id, c.session.sid, JSON.stringify(c.session.gifts), c.session.kisses, c.tableId || c.session.table || null);
  function loadSession(id) {
    const r = sesGet.get(id);
    if (!r) return { gifts: {}, kisses: 0, sid: nextSid++, table: null };
    let gifts = {}; try { gifts = JSON.parse(r.gifts) || {}; } catch { }
    dropFace(gifts);
    return { gifts, kisses: r.kisses, sid: r.sid, table: r.table_id };
  }
  // Yuzga tushadigan sovg'alar (o'pich izi ham) faqat o'yinchi stolda o'tirganida turadi.
  // Bosh kiyim va burchakdagi sovg'alar qoladi (ro'yxat index.html dagi HEAD_GIFTS va CORNER_GIFTS bilan bir xil).
  const SLOT_ICONS = new Set(["png_bunnyears", "png_foxears", "png_cowears", "png_bearears", "png_clownhat", "png_mousemask", "png_pilotka", "png_rasta", "png_kotelok", "png_cappy", "png_strawhat", "png_noteshatw", "png_crown4", "png_pinkheartbow", "png_heartglasses", "png_bucketnote", "png_colander", "png_musketeer", "png_napoleon", "png_turban", "png_bosscap", "png_feather", "png_icecrown", "png_tophat", "png_spartan", "👑", "🎩", "🧢", "🎓", "png_crown", "png_bow_pink", "png_bow_pinkpair", "png_bow_red", "png_bow_blue", "png_heartbow", "png_musichat", "png_crownjewel", "png_ushanka", "png_jester", "png_straw", "png_blackcrown", "png_impcrown", "png_blackcrown2", "png_piratehat", "png_rosehat", "png_fedora", "png_sbcap", "png_goldcrown2", "png_crowncap", "png_tiara", "png_piratehat2", "png_beret", "png_romcola", "png_pinacolada", "png_sexonthebeach", "png_b52", "png_daiquiri", "png_tarhun", "png_mojito", "png_bloodymary", "png_weddingring1", "png_weddingring2", "png_weddingring3", "png_weddingring4", "png_wholeegg", "png_starbucks", "png_alarmclock", "png_manygifts1", "png_snakepot", "png_furhandcuffs", "png_bra1", "png_pants1", "png_leatherbra", "png_leathergag1", "png_ringflower", "png_ringiy", "png_ringwhite", "png_rolexwhite", "png_maroccantea", "png_heartdevil", "png_brokenheart", "png_heartangel", "png_coffeephoto", "png_redheels2", "png_redheart", "png_drumpurple", "png_grandpiano", "png_notes3d", "png_earrbox", "png_rose2", "png_dollar", "png_pearlshell", "png_poison", "png_oscar", "png_pacifier", "png_mic", "png_genie", "png_coconut", "png_jackbox", "png_pickle", "png_jam", "png_oj", "png_coffeecup", "png_champagne", "png_beer", "png_martini", "png_limeshot", "png_bunny", "png_grapecocktail", "png_brandy", "png_hookah", "png_orangecocktail", "☕", "🍺", "🍸", "🍷", "🥂", "🍾", "🍹", "png_cocktail", "png_flowercocktail", "png_rose", "png_cola", "png_latte", "png_tomato", "png_lemonwater", "png_vip", "png_chest", "png_mask", "🍰", "🎂", "🍫", "🍦", "🍩", "🍪", "🍭", "💍", "🏎️", "🧸", "🌹", "💐", "🌷", "png_bouquet", "png_vipchampagne", "png_cocktailstar", "png_fries", "png_viplegbox", "png_clutch", "png_viproses", "png_hamburger", "png_candyheartcup", "png_vipgold", "png_viplovering", "png_vipkalash", "png_blackring", "png_fireheart", "png_rolexblack", "png_goldsignet", "png_prankbox", "png_bandageheart", "png_heartred", "png_sparkhearts", "png_glowrose", "png_cupidheart", "png_lipsheart", "png_phone", "png_watch", "png_cake", "png_studheels", "png_luxtable", "png_weddress", "png_crystalheels", "png_rosebouquet2", "png_goldpistol", "png_tableflag"]);
  const dropFace = gifts => Object.keys(gifts).forEach(ic => { if (!SLOT_ICONS.has(ic)) delete gifts[ic]; });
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
    c.session.kisses++; save(c);
    if (t) castStats(t);
  }

  // ---------- Tepki va qutqarish ----------
  const KICK_PRICE = 50, RESCUE_PRICE = 50, KICK_MS = 30000, KICK_BAN_MS = 15 * 60 * 1000;
  const kicks = new Map();      // "stol:userId" -> { at, timer }
  const saved = new Set();      // qutqarilganlar ("stol:userId"): avatarda qalqon turadi
  const kickBans = new Map();   // "stol:userId" -> taqiq tugash vaqti
  const barred = (tableId, userId) => (kickBans.get(tableId + ':' + userId) || 0) > Date.now();
  const kickLeft = (tableId, userId) => { const k = kicks.get(tableId + ':' + userId); return k ? Math.max(0, k.at - Date.now()) : 0; };
  function onKick(c, msg) {
    const t = tables.get(c.tableId); if (!t) return;
    const x = t.seats[Number(msg.seat)];
    if (!x || x === c || x.id !== msg.id) return;
    const key = t.id + ':' + x.id, tableId = t.id;
    if (kicks.has(key)) return send(c, { t: 'toast', m: "Bu o'yinchi allaqachon tepilyapti" });
    if (!pay.run(KICK_PRICE, c.id, KICK_PRICE).changes) return send(c, { t: 'gift_fail' });
    const timer = setTimeout(() => doKick(tableId, x.id), KICK_MS);
    kicks.set(key, { at: Date.now() + KICK_MS, timer }); saved.delete(key);
    cast(t, { t: 'kick', from: c.seat, to: x.seat, id: x.id, ms: KICK_MS });
    castStats(t);
  }
  function onRescue(c, msg) {
    const t = tables.get(c.tableId); if (!t) return;
    const key = t.id + ':' + msg.id, k = kicks.get(key);
    const x = members(t).find(m => m.id === msg.id);
    if (!k || !x) return;
    if (x !== c && !pay.run(RESCUE_PRICE, c.id, RESCUE_PRICE).changes) return send(c, { t: 'gift_fail' });
    clearTimeout(k.timer); kicks.delete(key); saved.add(key);
    cast(t, { t: 'rescue', from: c.seat, to: x.seat, id: x.id });
    castStats(t);
  }
  function doKick(tableId, userId) {
    const key = tableId + ':' + userId;
    kicks.delete(key); kickBans.set(key, Date.now() + KICK_BAN_MS);
    const x = online.get(userId);
    if (!x || x.tableId !== tableId) return;   // chiqib ketgan bo'lsa ham taqiq qoladi
    const next = pickOther(tableId, userId) || createTable(null, userId);
    leave(x);
    if (next) { join(x, next); send(x, { t: 'toast', m: 'Sizni stoldan tepishdi. 15 daqiqa qaytib kira olmaysiz' }); }
  }

  // ---------- Stol va o'rindiqlar ----------
  function createTable(id, userId) {
    if (!id) {
      const free = []; for (let n = 1; n <= TABLES; n++) if (!tables.has(n) && !barred(n, userId)) free.push(n);
      if (!free.length) return null;
      id = rand(free);
    }
    const t = { id, seats: Array(SEATS + 1).fill(null), turn: null, phase: 'idle', timer: null, deadline: 0, match: null, chat: [] };
    tables.set(id, t);
    return t;
  }
  function pickOther(exceptId, userId) {
    const cand = [...tables.values()].filter(t => t.id !== exceptId && !barred(t.id, userId) && members(t).length > 0 && members(t).length < SEATS);
    return cand.length ? rand(cand) : null;
  }
  function pub(c) {
    const u = q.get.get(c.id) || {};
    return { seat: c.seat, id: c.id, name: c.name, img: c.img, gender: c.gender, flag: c.flag, frame: c.frame, gifts: c.session.gifts, sid: c.session.sid, stars: u.stars || 0, kisses: c.session.kisses, kickMs: kickLeft(c.tableId, c.id), saved: saved.has(c.tableId + ':' + c.id), total: u.kisses || 0, hearts: u.hearts || 0 };
  }
  function tableMsg(t, c) {
    return { t: 'table', id: t.id, me: c.seat, seats: members(t).map(pub), turn: t.turn, phase: t.phase, ms: Math.max(0, t.deadline - Date.now()) };
  }
  function castTable(t) { for (const c of members(t)) send(c, tableMsg(t, c)); }

  function join(c, t) {
    const free = []; for (let s = 1; s <= SEATS; s++) if (!t.seats[s]) free.push(s);
    c.seat = rand(free); c.tableId = t.id; t.seats[c.seat] = c;
    c.session.table = t.id; save(c);
    send(c, { t: 'chat_hist', msgs: t.chat });
    castTable(t);
    // Qo'shiq hali tugamagan bo'lsa, yangi kirganga o'sha joyidan qo'yib beriladi (davomiylik noma'lum bo'lsa — 6 daqiqagacha)
    const s = t.music;
    if (s && Date.now() - s.at < (s.dur ? (s.dur - 3) * 1000 : 6 * 60 * 1000)) {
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
    saved.delete(t.id + ':' + c.id);
    dropFace(c.session.gifts); save(c);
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
    q.kiss.run(c.id); q.kissEv.run(c.id, Date.now());
    kissPts(c.id);
    c.session.kisses++; save(c);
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
      for (const [seat, b] of [[m.p1, m.b1], [m.p2, m.b2]]) { const c = t.seats[seat]; if (c) { awardKiss(c.id, 1); } }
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
    let to = [...new Set((Array.isArray(msg.to) ? msg.to : []).map(Number))].filter(s => s !== c.seat && t.seats[s]).slice(0, 11);
    if (!to.length) return;
    if (!GIFTS[k] || GIFTS[k][0] !== icon) return;
    if (icon === 'png_dice') return onDice(c, t, to);
    if (LG.includes(icon) && !lgOpen(c.id)) return send(c, { t: 'gift_fail' });
    if (LIPS.includes(icon)) {
      to = to.filter(s => usePaid(c.id, 'lip:' + t.seats[s].id + ':' + icon));
      if (!to.length) return;
    } else {
      const total = GIFTS[k][1] * to.length;
      if (!pay.run(total, c.id, total).changes) return send(c, { t: 'gift_fail' });
    }
    deliverGift(c, t, to, k, c);
  }
  function deliverGift(c, t, to, k, skip) {
    const icon = GIFTS[k][0];
    const addGift = db.prepare('UPDATE users SET gifts_total = gifts_total + 1 WHERE id = ?');
    for (const s of to) {
      addGift.run(t.seats[s].id);
      addPts(t.seats[s].id, 1); addPts(c.id, 1);   // narxidan qat'i nazar: oluvchiga +1, yuboruvchiga +1
      const g = t.seats[s].session.gifts;
      if (g[icon] || Object.keys(g).length < 40) g[icon] = (g[icon] || 0) + 1;
      save(t.seats[s]);
    }
    giftFeed.unshift({ table: t.id, ts: Date.now(), from: { id: c.id, name: c.name, img: c.img }, icon });
    giftFeed.length = Math.min(giftFeed.length, 40);
    cast(t, { t: 'gift', from: c.seat, to, k, icon }, skip);
    castStats(t);
  }
  // Zar: 1 ❤️ (har bir qabul qiluvchi uchun), sovg'ani server tanlaydi — klient qimmatini o'zi tanlay olmaydi
  const NO_DICE = ['png_dice', ...LIPS];
  const PREMIUM_ONLY = ['png_vip'];   // index.html dagi PREMIUM_ONLY bilan bir xil bo'lsin
  function onDice(c, t, to) {
    const u = db.prepare('SELECT is_premium FROM users WHERE id = ?').get(c.id);
    const vip = (u && u.is_premium) || c.id === (Number(process.env.ADMIN_ID) || 8711342484) || db.prepare('SELECT 1 FROM admins WHERE id = ?').get(c.id);
    const pool = GIFTS.map((g, n) => n).filter(n => !NO_DICE.includes(GIFTS[n][0]) && (!LG.includes(GIFTS[n][0]) || lgOpen(c.id)) && (vip || !PREMIUM_ONLY.includes(GIFTS[n][0])));
    const total = GIFTS.find(g => g[0] === 'png_dice')[1] * to.length;
    if (!pay.run(total, c.id, total).changes) return send(c, { t: 'gift_fail' });
    // har bir qabul qiluvchiga boshqa sovg'a (takrorlanmaydi); yuborgan odam ham ko'radi
    for (const s of to) deliverGift(c, t, [s], pool.splice(Math.floor(Math.random() * pool.length), 1)[0], null);
  }
  // Musiqa: stoldagi boshqa hamma o'yinchiga yuboriladi (yuborgan odamda o'zi ijro etiladi)
  function onMusic(c, msg) {
    const t = tables.get(c.tableId); if (!t) return;
    const title = String(msg.title || '').trim().slice(0, 200);
    const vid = /^[\w-]{11}$/.test(String(msg.vid || '')) ? String(msg.vid) : null;
    const now = Date.now();
    if (!title || now - (c.lastMusic || 0) < 3000 || !usePaid(c.id, 'music')) return;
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
      if (barred(n, c.id)) return send(c, { t: 'toast', m: "Sizni bu stoldan tepishgan, birozdan keyin kiring" });
      if (n === c.tableId) return send(c, { t: 'toast', m: 'Siz allaqachon shu stoldasiz' });
      target = tables.get(n);
      if (target && members(target).length >= SEATS) return send(c, { t: 'toast', m: "Bu stol to'la" });
      if (!target) target = createTable(n);
    } else {
      // Tasodifiy stol: 1..100 orasidagi istalgan stol (joriy va to'la stollardan tashqari)
      const open = [];
      for (let n = 1; n <= TABLES; n++) if (n !== c.tableId && !barred(n, c.id) && (!tables.has(n) || members(tables.get(n)).length < SEATS)) open.push(n);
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

    const handle = raw => {
      if (++count > 30) return ws.close(4002, 'rate');
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg.t !== 'string') return;
      if (!c) {
        if (msg.t !== 'hello') return;
        const user = verifyInitData(msg.initData);
        if (!user || !Number.isFinite(user.id)) return ws.close(4003, 'auth');
        clearTimeout(helloTimer);
        ensureUser(user, msg.start_param);
        const old = online.get(user.id);
        if (old) { leave(old); old.ws.close(4000, 'replaced'); }
        const row = q.get.get(user.id);
        c = { ws, id: user.id, name: row.name || 'Player', img: row.avatar || '', gender: row.gender === 'F' || row.gender === 'M' ? row.gender : (msg.gender === 'F' ? 'F' : 'M'), flag: String(msg.flag || '🇺🇿').slice(0, 8), frame: Number.isInteger(msg.frame) ? msg.frame : null,
              session: loadSession(user.id), tableId: null, seat: 0, recent: [], lastChat: 0 };
        online.set(user.id, c);
        // O'yinchi avvalgi stoliga qaytariladi (stol bo'shab qolgan bo'lsa, shu raqam bilan qayta ochiladi)
        const last = msg.resume && validTable(msg.table) ? msg.table : c.session.table;
        const back = validTable(last) && !barred(last, c.id) ? (tables.get(last) || createTable(last)) : null;
        const first = back && members(back).length < SEATS ? back : (pickOther(null, c.id) || createTable(null, c.id));
        if (!first) { send(c, { t: 'toast', m: "Hamma stollar to'la, birozdan keyin kiring" }); return ws.close(4004, 'full'); }
        join(c, first);
        return;
      }
      // Ulanib turgan o'yinchi bloklansa, darhol uziladi
      if (db.prepare('SELECT 1 FROM bans WHERE id = ?').get(c.id)) return ws.close(4003, 'banned');
      switch (msg.t) {
        case 'spin': { const t = tables.get(c.tableId); if (t && t.phase === 'await' && t.turn === c.seat) doSpin(t); break; }
        case 'choice': onChoice(c, msg); break;
        case 'chat': onChat(c, msg); break;
        case 'kick': onKick(c, msg); break;
        case 'rescue': onRescue(c, msg); break;
        case 'gift': onGift(c, msg); break;
        case 'music': onMusic(c, msg); break;
        case 'music_dur': {   // qo'shiq davomiyligini klientdagi YouTube pleyeri aytadi
          const t = tables.get(c.tableId), dur = Number(msg.dur);
          if (t && t.music && !t.music.dur && t.music.m.vid === msg.vid && dur > 0 && dur < 36000) t.music.dur = dur;
          break;
        }
        case 'ribbon': onRibbon(c, msg); break;
        case 'switch': onSwitch(c, msg); break;
        case 'profile': onProfile(c, msg); break;
      }
    };
    // Noto'g'ri xabar butun serverni to'xtatib qo'ymasin
    ws.on('message', raw => { try { handle(raw); } catch (e) { console.error('ws:', e.message); } });
    ws.on('close', () => {
      clearInterval(rate); clearTimeout(helloTimer);
      if (c && online.get(c.id) === c) { leave(c); online.delete(c.id); }
    });
    ws.on('error', () => {});
  });
  setInterval(() => wss.clients.forEach(ws => { if (!ws.isAlive) return ws.terminate(); ws.isAlive = false; ws.ping(); }), 25000).unref();
  return { refreshKisses, paid };
};
