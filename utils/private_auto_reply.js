'use strict';
// 🤖 رد تلقائي في المحادثة الخاصة — نفس جدول auto_replies ونفس المطابقة المستعملة في القروبات.
// شروط الرد في الخاص: رسالة نصية لا تبدأ بـ / ، والمستخدم ليس داخل أي حالة (state)،
// والميزة غير مُوقَفة (settings.auto_reply_private='0' يوقفها؛ الافتراضي مُفعّلة).
// لا يحجب التدفق أبداً: يستدعي next() دائماً.

const ENABLED_KEY = 'auto_reply_private';
const LIST_KEY = 'auto_replies_all';   // نفس مفتاح كاش القروبات (يُمسح عند إضافة/حذف رد)

function matches(ar, txt) {
  try {
    if (ar.match_type === 'regex') return new RegExp(ar.trigger, 'i').test(txt);
    if (ar.match_type === 'exact') return txt.toLowerCase() === String(ar.trigger).toLowerCase();
    const esc = String(ar.trigger).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(^|\\s)' + esc + '($|\\s|[.,!?؟،])', 'i').test(txt);
  } catch (_) {
    return txt.toLowerCase() === String(ar.trigger).toLowerCase();
  }
}

function send(ctx, pick) {
  const t = pick.resp_type || 'text', f = pick.file_id;
  const o = { reply_to_message_id: ctx.message.message_id };
  const cap = { ...o, caption: pick.response || undefined };
  const id = ctx.chat.id, tg = ctx.telegram;
  if (t === 'sticker' && f) return tg.sendSticker(id, f, o);
  if (t === 'photo' && f) return tg.sendPhoto(id, f, { ...cap, parse_mode: 'Markdown' });
  if (t === 'video' && f) return tg.sendVideo(id, f, { ...cap, parse_mode: 'Markdown' });
  if (t === 'voice' && f) return tg.sendVoice(id, f, cap);
  if (t === 'animation' && f) return tg.sendAnimation(id, f, { ...cap, parse_mode: 'Markdown' });
  if (t === 'document' && f) return tg.sendDocument(id, f, { ...cap, parse_mode: 'Markdown' });
  return ctx.reply(pick.response, { reply_to_message_id: ctx.message.message_id, parse_mode: 'Markdown' });
}

function createPrivateAutoReply(deps = {}) {
  const lazy = (m) => () => require(m);
  const db = deps.db || lazy('../database/db');
  const cache = deps.cache || lazy('./cache');
  const sm = deps.stateManager || lazy('./stateManager');
  const d = (x) => (typeof x === 'function' ? x() : x);

  async function isEnabled() {
    const c = d(cache);
    let v = c.cacheGet(ENABLED_KEY);
    if (v === null || v === undefined) {
      const row = await d(db).get('SELECT value FROM settings WHERE key=$1', [ENABLED_KEY]).catch(() => null);
      v = row && row.value === '0' ? 0 : 1;
      c.cacheSet(ENABLED_KEY, v, 60000);
    }
    return v === 1;
  }

  async function handle(ctx) {
    const m = ctx.message;
    if (!m || typeof m.text !== 'string' || !ctx.from || !ctx.chat || ctx.chat.type !== 'private') return false;
    const txt = m.text.trim();
    if (!txt || txt.startsWith('/')) return false;
    const s = d(sm);
    const st = await (s.getStateAsync || s.getState)(ctx.from.id).catch(() => null);
    if (st) return false;
    if (!(await isEnabled())) return false;
    const c = d(cache);
    let list = c.cacheGet(LIST_KEY);
    if (!list) {
      list = await d(db).all('SELECT * FROM auto_replies WHERE is_active=1').catch(() => []);
      c.cacheSet(LIST_KEY, list, 120000);
    }
    const hit = list.filter(ar => ar && ar.trigger && matches(ar, txt));
    if (!hit.length) return false;
    const pick = hit[Math.floor(Math.random() * hit.length)];
    Promise.resolve(send(ctx, pick)).catch(() => {});
    return true;
  }

  function middleware() {
    return async (ctx, next) => {
      try { await handle(ctx); } catch (_) {}
      return next();
    };
  }
  return { handle, middleware, matches, ENABLED_KEY };
}

module.exports = { createPrivateAutoReply, matches, ENABLED_KEY, LIST_KEY, ...createPrivateAutoReply() };
