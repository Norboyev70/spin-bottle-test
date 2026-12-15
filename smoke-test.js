// Sinov: node smoke-test.js  (server o'zi vaqtincha ishga tushadi, haqiqiy bazaga tegmaydi)
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const assert = require('assert');
const TOKEN = '123456:TEST-TOKEN', PORT = 3911, BASE = `http://localhost:${PORT}`;
const DB = './test-' + Date.now() + '.sqlite';

function signedInitData(user, extra = {}) {
  const p = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify(user), ...extra };
  const str = Object.entries(p).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  p.hash = crypto.createHmac('sha256', secret).update(str).digest('hex');
  return new URLSearchParams(p).toString();
}
const post = async (path, headers, body) => {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body || {}) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
(async () => {
  const srv = spawn('node', ['server.js'], { env: { ...process.env, BOT_TOKEN: TOKEN, BOT_USERNAME: 'test_bot', APP_SHORT_NAME: 'game', PORT, DB_FILE: DB, DEV_MODE: '0', START_HEARTS: '100' }, stdio: 'ignore' });
  await new Promise(r => setTimeout(r, 1200));
  try {
    const A = { id: 111, first_name: 'Ali' }, B = { id: 222, first_name: 'Vali', is_premium: true }, C = { id: 333, first_name: 'Sher' };
    const hA = { 'X-Init-Data': signedInitData(A) };
    // soxta imzo rad etilishi
    assert.strictEqual((await post('/api/me', { 'X-Init-Data': signedInitData(A).replace(/hash=\w{4}/, 'hash=0000') })).status, 401);
    assert.strictEqual((await post('/api/me', {})).status, 401);
    // A kiradi
    let r = await post('/api/me', hA); assert.strictEqual(r.json.hearts, 100);
    assert.strictEqual(r.json.link, 'https://t.me/test_bot/game?startapp=ref_111');
    // B (Premium) A havolasi orqali kiradi
    const hB = { 'X-Init-Data': signedInitData(B) };
    await post('/api/me', hB, { start_param: 'ref_111' });
    assert.strictEqual((await post('/api/me', hA)).json.invited, 1);
    // B 49 o'pish: hali mukofot yo'q (tezlik cheklovi bor, shuning uchun bazaga to'g'ridan-to'g'ri yozamiz)
    const Database = require('better-sqlite3'); const d = new Database(DB);
    d.prepare('UPDATE users SET kisses = 49 WHERE id = 222').run();
    assert.strictEqual((await post('/api/me', hA)).json.hearts, 100);
    await post('/api/kiss', hB);                              // 50-o'pish
    r = await post('/api/me', hA); assert.strictEqual(r.json.hearts, 150); assert.strictEqual(r.json.earned, 50);   // Premium: +50
    d.prepare('UPDATE users SET kisses = 49 WHERE id = 222').run(); d.prepare('UPDATE users SET daily_at = 0').run();
    await new Promise(r => setTimeout(r, 2100)); await post('/api/kiss', hB);
    assert.strictEqual((await post('/api/me', hA)).json.hearts, 150, 'mukofot 2 marta berilmasligi kerak');
    // o'zini o'zi taklif qila olmaydi; mavjud o'yinchi referal bo'la olmaydi
    await post('/api/me', { 'X-Init-Data': signedInitData(C) }, { start_param: 'ref_333' });
    await post('/api/me', hA, { start_param: 'ref_222' });
    assert.strictEqual((await post('/api/me', { 'X-Init-Data': signedInitData(C) })).json.invited, 0);
    assert.strictEqual((await post('/api/me', hB)).json.invited, 0);
    // sync: faqat kamayadi
    assert.strictEqual((await post('/api/sync', hA, { hearts: 999999 })).json.hearts, 150);
    assert.strictEqual((await post('/api/sync', hA, { hearts: 120 })).json.hearts, 120);
    // kunlik bonus: 1 marta
    r = await post('/api/daily', hA); assert.ok(r.json.ok); assert.strictEqual(r.json.state.hearts, 130);
    assert.strictEqual((await post('/api/daily', hA)).json.ok, false);
    // reyting
    r = await post('/api/board', hA, { tab: 'kisses', period: 'all' });
    assert.ok(r.json.top.length >= 1 && r.json.top[0].value >= 50 && r.json.me.rank >= 1);
    r = await post('/api/board', hA, { tab: 'kisses', period: 'day' }); assert.ok(Array.isArray(r.json.top));
    r = await post('/api/board', hA, { tab: 'hearts' }); assert.strictEqual(r.json.top[0].value >= 100, true);
    r = await post('/api/board', hA, { tab: 'stars', limit: 6 }); assert.ok(r.json.top.every(x => x.value > 0));
    assert.ok((await post('/api/me', hB)).json.stars >= 1);
    d.close();
    console.log('✅ Hamma sinovlar o\'tdi');
  } catch (e) { console.error('❌', e.message); process.exitCode = 1; }
  srv.kill(); for (const f of fs.readdirSync('.')) if (f.startsWith(DB.slice(2))) fs.unlinkSync(f);
})();
