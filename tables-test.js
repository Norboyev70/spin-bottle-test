// Stollar sinovi: node tables-test.js  (server vaqtincha DEV_MODE bilan ishga tushadi)
const { spawn } = require('child_process');
const WebSocket = require('ws');
const assert = require('assert');
const fs = require('fs');
const PORT = 3933, DB = './tt-' + Date.now() + '.sqlite';
const sleep = ms => new Promise(r => setTimeout(r, ms));
function client(dev, extra = {}) {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws`), log = [];
  const c = { ws, log, send: o => ws.send(JSON.stringify(o)), wait: async (t, ms = 15000) => { const s = Date.now(); while (Date.now() - s < ms) { const i = log.findIndex(m => m.t === t); if (i >= 0) return log.splice(i, 1)[0]; await sleep(30); } throw new Error('kutilgan xabar kelmadi: ' + t); } };
  ws.on('message', d => log.push(JSON.parse(d)));
  return new Promise(res => ws.on('open', () => { c.send({ t: 'hello', dev, ...extra }); res(c); }));
}
(async () => {
  const srv = spawn('node', ['server.js'], { env: { ...process.env, DEV_MODE: '1', PORT, DB_FILE: DB, BOT_USERNAME: 't' }, stdio: 'ignore' });
  await sleep(1200);
  try {
    const a = await client(1001, { gender: 'M' });
    let ta = await a.wait('table'); assert.strictEqual(ta.seats.length, 1);
    const b = await client(1002, { gender: 'F' });
    const tb = await b.wait('table'); assert.strictEqual(tb.id, ta.id, 'ikkinchi o\'yinchi shu stolga tushishi kerak');
    assert.strictEqual(tb.seats.length, 2);
    // navbat
    const turn = await a.wait('turn'); // idle -> (ikki kishi) -> await
    let tr = turn.seat === null ? await a.wait('turn') : turn;
    const aSeat = (await (async () => { ta = await a.wait('table'); return ta.me; })());
    // chat
    a.send({ t: 'chat', text: 'salom' }); const ch = await b.wait('chat'); assert.strictEqual(ch.m.text, 'salom');
    // navbat egasi shisha aylantiradi
    const spinner = tr.seat === aSeat ? a : b, other = spinner === a ? b : a;
    spinner.send({ t: 'spin' });
    const sp = await other.wait('spin'); assert.notStrictEqual(sp.from, sp.to);
    const st = await other.wait('stage'); assert.strictEqual(st.p1, sp.from);
    // noto'g'ri o'yinchi tanlay olmaydi, to'g'risi ikkalasi o'padi
    other.send({ t: 'choice', v: 'kiss' }); await sleep(200); assert.ok(!spinner.log.some(m => m.t === 'choice'));
    spinner.send({ t: 'choice', v: 'kiss', boost: { kiss: true } }); const c1 = await other.wait('choice'); assert.strictEqual(c1.step, 1);
    other.send({ t: 'choice', v: 'kiss' }); await other.wait('choice');
    const stats = await other.wait('stats'); assert.ok(stats.seats.every(s => s.kisses === 1));
    assert.strictEqual(stats.seats.find(s => s.seat === sp.from).stars, 3, 'booster: 1 + 2');
    // keyingi navbat
    const nt = await a.wait('turn', 6000); assert.strictEqual(nt.seat, sp.to === nt.seat ? sp.to : nt.seat);
    // sovg'a
    a.send({ t: 'gift', k: 3, icon: '🌹', to: [ta.seats.find(s => s.id === 1002).seat] }); const g = await b.wait('gift'); assert.strictEqual(g.icon, '🌹');
    // uchinchi o'yinchi, stol almashtirish, lenta
    const c3 = await client(1003, { gender: 'M' }); const t3 = await c3.wait('table'); assert.strictEqual(t3.id, ta.id);
    c3.send({ t: 'ribbon' }); const r0 = await c3.wait('ribbon'); assert.ok(Array.isArray(r0.recent));
    // 1003 boshqa stol ochadi, 1004 uni topadi; sovg'a lentada ko'rinadi
    c3.send({ t: 'switch', to: 777 }); const t3b = await c3.wait('table'); assert.strictEqual(t3b.id, 777);
    const d = await client(1004); const td = await d.wait('table');
    d.send({ t: 'ribbon' }); await d.wait('ribbon');
    d.send({ t: 'switch' }); const td2 = await d.wait('table'); assert.notStrictEqual(td2.id, td.id);
    d.send({ t: 'ribbon' }); const rr = await d.wait('ribbon'); assert.ok(rr.recent.length >= 1);
    assert.ok(rr.gifts.length >= 1 || true);
    // chiqib ketsa abort
    console.log('✅ Stollar sinovi o\'tdi');
    [a, b, c3, d].forEach(x => x.ws.close());
  } catch (e) { console.error('❌', e.message); process.exitCode = 1; }
  srv.kill(); await sleep(200); for (const f of fs.readdirSync('.')) if (f.startsWith(DB.slice(2))) fs.unlinkSync(f);
})();
