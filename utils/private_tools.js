'use strict';
// 🧹 أدوات المحادثة الخاصة: (1) تتبّع معرّفات الرسائل (واردة + صادرة) آخر 48 ساعة
// (2) أمر «مسح» ينظّف المحادثة كلها (3) جسر الألعاب (ألعاب مخصّصة + دول) للخاص.
// تيليجرام لا يسمح للبوت بحذف ما مرّ عليه أكثر من 48 ساعة، ولا يوجد «مسح السجل» للبوتات.
const db = () => require('../database/db');
const logger = () => require('./logger');
const sm = () => require('./stateManager');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const buf = new Map();        // chatId -> Set(message_id) بانتظار الكتابة في القاعدة
let ready = false, flushing = false;

function rec(chatId, mid) {
  chatId = Number(chatId); mid = Number(mid);
  if (!(chatId > 0) || !(mid > 0)) return;           // الخاص فقط (معرّف موجب)
  let s = buf.get(chatId); if (!s) buf.set(chatId, (s = new Set()));
  s.add(mid);
}
// يُستدعى من Telegram.prototype.callApi بعد كل طلب ناجح
function record(method, payload, res) {
  if (!/^(send|copy|forward)/i.test(method || '') || !res) return;
  const cid = (r) => (r && r.chat && r.chat.id) || (payload && payload.chat_id);
  if (Array.isArray(res)) res.forEach(r => r && r.message_id && rec(cid(r), r.message_id));
  else if (res.message_id) rec(cid(res), res.message_id);
}
async function flush() {
  if (!ready || flushing || !buf.size) return;
  flushing = true;
  const batch = [...buf.entries()]; buf.clear();
  try {
    for (const [cid, set] of batch) {
      await db().run('INSERT INTO private_msgs(chat_id,message_id) SELECT $1, UNNEST($2::bigint[]) ON CONFLICT DO NOTHING', [cid, [...set]]);
    }
  } catch (e) { for (const [cid, set] of batch) set.forEach(m => rec(cid, m)); logger().error('[PrivateTools] flush: ' + e.message); }
  flushing = false;
}
async function init() {
  await db().run('CREATE TABLE IF NOT EXISTS private_msgs(chat_id BIGINT NOT NULL, message_id BIGINT NOT NULL, ts TIMESTAMPTZ DEFAULT NOW(), PRIMARY KEY(chat_id,message_id))');
  ready = true;
  setInterval(() => flush().catch(() => {}), 2500).unref();
  setInterval(() => db().run("DELETE FROM private_msgs WHERE ts < NOW() - INTERVAL '50 hours'").catch(() => {}), 3600000).unref();
}
// يلتقط معرّف كل رسالة واردة في الخاص
function recorder() {
  return (ctx, next) => { try { if (ctx.chat && ctx.chat.type === 'private' && ctx.message) rec(ctx.chat.id, ctx.message.message_id); } catch (_) {} return next(); };
}

// ───────────── أمر «مسح» ─────────────
const busy = new Set(), cool = new Map();
const isClean = (t) => /^(مسح|\/clear|\/مسح)$/i.test(String(t || '').trim());
async function stateOf(uid) { try { const s = sm(); return await (s.getStateAsync || s.getState)(uid); } catch (_) { return null; } }

async function cleanChat(ctx, opts) {
  const o = Object.assign({ sweep: 600, pause: 40 }, opts);
  const T = ctx.telegram, chatId = ctx.chat.id;
  const cur = ctx.message.message_id;
  const prog = await T.sendMessage(chatId, '🧹 جارٍ تنظيف المحادثة بالكامل...').catch(() => null);
  const progId = prog && prog.message_id;
  const top = Math.max(cur, progId || 0);
  await flush().catch(() => {});
  const rows = await db().all('SELECT message_id FROM private_msgs WHERE chat_id=$1 ORDER BY message_id DESC LIMIT 20000', [chatId]).catch(() => []);
  const ids = new Set(rows.map(r => Number(r.message_id)));
  const mine = buf.get(chatId); if (mine) mine.forEach(m => ids.add(m));
  for (let i = top; i > Math.max(0, top - o.sweep); i--) ids.add(i);      // رسائل سبقت التتبّع (بحدود المدى الأخير)
  ids.add(cur); if (progId) ids.delete(progId);
  const list = [...ids].filter(n => n > 0).sort((a, b) => b - a);
  let calls = 0;
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await T.callApi('deleteMessages', { chat_id: chatId, message_ids: chunk }); calls++; break; }
      catch (e) {
        const ra = e && e.parameters && e.parameters.retry_after;
        if (ra) { await sleep((ra + 1) * 1000); continue; }
        break;                                   // معرّفات غير موجودة/قديمة: تُتخطّى
      }
    }
    await sleep(o.pause);
  }
  await db().run('DELETE FROM private_msgs WHERE chat_id=$1', [chatId]).catch(() => {});
  if (mine) buf.delete(chatId);
  const done = '✨ تم تنظيف المحادثة بالكامل.\n(تيليجرام يمنع حذف ما مضى عليه أكثر من 48 ساعة)';
  const kb = { inline_keyboard: [[{ text: '🏠 الرئيسية', callback_data: 'main_menu' }]] };
  if (progId) await T.editMessageText(chatId, progId, undefined, done, { reply_markup: kb }).catch(() => T.sendMessage(chatId, done, { reply_markup: kb }).catch(() => {}));
  else await T.sendMessage(chatId, done, { reply_markup: kb }).catch(() => {});
  return { total: list.length, calls };
}
function cleanMiddleware() {
  return async (ctx, next) => {
    const t = ctx.message && ctx.message.text;
    if (!ctx.chat || ctx.chat.type !== 'private' || typeof t !== 'string' || !isClean(t) || !ctx.from) return next();
    if (await stateOf(ctx.from.id)) return next();                       // داخل خطوات إدخال: لا نعترض
    const cid = ctx.chat.id, now = Date.now();
    if (busy.has(cid) || now - (cool.get(cid) || 0) < 8000) return;      // حماية ضغط مزدوج
    busy.add(cid); cool.set(cid, now);
    cleanChat(ctx).catch(e => logger().error('[PrivateClean] ' + e.message)).finally(() => busy.delete(cid));
    return;
  };
}

// ───────────── جسر الألعاب في الخاص ─────────────
function gamesMiddleware() {
  return async (ctx, next) => {
    const t = ctx.message && ctx.message.text;
    if (!ctx.chat || ctx.chat.type !== 'private' || typeof t !== 'string' || !ctx.from || t.startsWith('/')) return next();
    if (await stateOf(ctx.from.id)) return next();
    try {
      const gb = require('../handlers/game_builder');
      for (const fn of ['checkAnswerReveal', 'checkGameSkip', 'checkGameAnswer', 'checkGameTrigger']) {
        if (await gb[fn](ctx).catch(() => false)) return;
      }
      if (await require('../handlers/countries_game').handleAnswer(ctx).catch(() => false)) return;
    } catch (e) { logger().error('[PrivateGames] ' + e.message); }
    return next();
  };
}

module.exports = { init, record, recorder, cleanMiddleware, gamesMiddleware, cleanChat, flush, isClean, _buf: buf };
