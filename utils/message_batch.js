'use strict';
// ══════════════════════════════════════════════════════════════════════
//  📦 بث للكل بدفعة متعددة الوسائط
//  الأدمن يرسل للبوت أي عدد من الرسائل (نص/رابط، صورة، فيديو، ألبوم، ملصقات، ملف، صوت…)
//  ثم «إرسال للجميع»: تُنسَخ كلها لكل مستخدم بنفس الترتيب عبر copyMessages
//  (يدعم كل الأنواع بلا كود لكل نوع، ويحفظ تجميع الألبومات).
//  • لا تُعدَّل أي رسالة حالة (فيعمل بوضعَي Inline وReply).
//  • تُلغى الجلسة تلقائياً عند الانتقال لأي زر آخر أو أمر، فلا تُبتلَع رسائل الأدمن في مسارات أخرى.
//  • الرسائل المصدر في محادثة الأدمن مع البوت: لا تحذفها قبل انتهاء الإرسال.
// ══════════════════════════════════════════════════════════════════════

const SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_ITEMS = 100;                 // حدّ copyMessages في الطلب الواحد
const BUDGET_PER_TICK = 25;            // رسائل في الثانية تقريباً (حدّ تيليجرام ~30)
const TICK_MS = 1100;
const MEDIA_KEYS = ['text', 'photo', 'video', 'document', 'sticker', 'voice', 'audio', 'animation', 'video_note', 'poll', 'location', 'contact', 'dice'];

const isBlocked = e => /blocked|deactivated|chat not found|user is deactivated|bot was kicked|PEER_ID_INVALID/i.test((e && (e.description || e.message)) || '');
const retryAfter = e => (e && e.response && e.response.parameters && e.response.parameters.retry_after) || 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function createMessageBatch(deps = {}) {
  const now = () => (deps.now ? deps.now() : Date.now());
  const wait = deps.sleep || sleep;
  const log = deps.log || (() => {});
  const usersDb = () => deps.usersDb || require('../database/users');
  const requirePerm = (...a) => (deps.requirePerm || require('../middlewares/rbac').botRequirePerm)(...a);
  const sessions = new Map();          // adminId -> { items, t, sending, timer, statusMsg }

  const alive = s => !!s && now() - s.t <= SESSION_TTL_MS;
  const getSession = uid => { const s = sessions.get(uid); if (s && !alive(s)) { clearTimeout(s.timer); sessions.delete(uid); return null; } return s || null; };
  const kb = rows => ({ reply_markup: { inline_keyboard: rows } });
  const controls = n => [
    [{ text: '👁 معاينة', callback_data: 'msgb_preview' }, { text: '✅ إرسال للجميع (' + n + ')', callback_data: 'msgb_send' }],
    [{ text: '🗑 مسح', callback_data: 'msgb_clear' }, { text: '❌ إلغاء', callback_data: 'msgb_cancel' }],
  ];
  const albums = items => new Set(items.filter(i => i.g).map(i => i.g)).size;

  // ───────────── بدء الجلسة (يُستدعى من «بث للكل») ─────────────
  async function start(ctx) {
    const old = sessions.get(ctx.from.id); if (old) clearTimeout(old.timer);
    sessions.set(ctx.from.id, { items: [], t: now(), sending: false, timer: null, statusMsg: null });
    return ctx.reply('📦 *بث للكل — دفعة واحدة*\n\nأرسل الآن ما تريد بثه، بأي عدد وبأي نوع:\nنص أو رابط، صورة، فيديو، ألبوم صور، ملصقات، ملف، صوت.\n' +
      'تُرسَل كلها بنفس الترتيب كدفعة واحدة.\n\nعند الانتهاء اضغط ✅ إرسال. _(أو /cancel)_',
      { parse_mode: 'Markdown', ...kb(controls(0)) });
  }

  // ───────────── التقاط رسائل الأدمن ─────────────
  async function sendStatus(telegram, uid, s) {
    s.timer = null;
    if (s.statusMsg) telegram.callApi('deleteMessage', { chat_id: uid, message_id: s.statusMsg }).catch(() => {});
    const a = albums(s.items);
    try {
      const m = await telegram.sendMessage(uid, '📦 *' + s.items.length + ' رسالة جاهزة*' + (a ? ' (ألبومات: ' + a + ')' : '') + '\nأرسل المزيد، أو اضغط ✅ إرسال.', { parse_mode: 'Markdown', ...kb(controls(s.items.length)) });
      s.statusMsg = m && m.message_id;
    } catch (e) { log('[Batch] status: ' + e.message); }
  }
  function scheduleStatus(telegram, uid, s) {
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => sendStatus(telegram, uid, s), deps.statusDelayMs === undefined ? 1200 : deps.statusDelayMs);
    if (s.timer.unref) s.timer.unref();
  }
  function middleware() {
    return async (ctx, next) => {
      const uid = ctx.from && ctx.from.id;
      if (!uid) return next();
      const s = getSession(uid);
      if (!s) return next();
      // انتقال لزر آخر = خروج من الدفعة (حتى لا تُبتلَع رسائل مسارات أخرى)
      if (ctx.callbackQuery) { if (!String(ctx.callbackQuery.data || '').startsWith('msgb_') && !s.sending) { clearTimeout(s.timer); sessions.delete(uid); } return next(); }
      const m = ctx.message;
      if (!m || !m.chat || m.chat.type !== 'private') return next();
      if (typeof m.text === 'string' && m.text.startsWith('/')) {
        clearTimeout(s.timer); sessions.delete(uid);
        if (/^\/cancel(@\w+)?$/i.test(m.text.trim())) { await ctx.reply('❌ أُلغيت الدفعة').catch(() => {}); return; }
        return next();
      }
      if (!MEDIA_KEYS.some(k => m[k] !== undefined)) return next();
      if (s.sending) return;
      if (s.items.length >= MAX_ITEMS) { await ctx.reply('⚠️ بلغتَ الحد الأقصى (' + MAX_ITEMS + ' رسالة). اضغط ✅ إرسال.').catch(() => {}); return; }
      s.items.push({ c: m.chat.id, m: m.message_id, g: m.media_group_id || null });
      s.t = now();
      ctx.telegram.callApi('setMessageReaction', { chat_id: m.chat.id, message_id: m.message_id, reaction: [{ type: 'emoji', emoji: '👍' }] }).catch(() => {});
      scheduleStatus(ctx.telegram, uid, s);
    };
  }

  // ───────────── التسليم ─────────────
  // يقسّم إلى مجموعات متتالية من المحادثة نفسها (≤100) ويستعمل copyMessages، ويرجع للنسخ الفردي عند فشلها
  function groupItems(items) {
    const groups = [];
    for (const it of items) {
      const g = groups[groups.length - 1];
      if (g && g.c === it.c && g.m.length < MAX_ITEMS && it.m > g.m[g.m.length - 1]) g.m.push(it.m); else groups.push({ c: it.c, m: [it.m] });
    }
    return groups;
  }
  async function call(telegram, method, payload) {
    try { return await telegram.callApi(method, payload); }
    catch (e) { const ra = retryAfter(e); if (ra) { await wait(Math.min(ra, 30) * 1000 + 200); return telegram.callApi(method, payload); } throw e; }
  }
  async function deliverTo(telegram, userId, items) {
    for (const g of groupItems(items)) {
      try { await call(telegram, 'copyMessages', { chat_id: userId, from_chat_id: g.c, message_ids: g.m }); }
      catch (e) {
        if (isBlocked(e)) throw e;
        for (const id of g.m) {                      // نسخ فردي: رسالة محذوفة لا توقف الباقي
          try { await call(telegram, 'copyMessage', { chat_id: userId, from_chat_id: g.c, message_id: id }); }
          catch (e2) { if (isBlocked(e2)) throw e2; log('[Batch] copy ' + id + ': ' + e2.message); }
        }
      }
    }
  }
  async function broadcast(telegram, adminChat, items) {
    const ids = await usersDb().allIds();
    const per = Math.max(1, Math.floor(BUDGET_PER_TICK / Math.max(1, items.length)));
    const sm = await telegram.sendMessage(adminChat, '📢 *جاري الإرسال...*\n✅ 0 | ❌ 0 | ⏳ ' + ids.length, { parse_mode: 'Markdown' });
    let sent = 0, failed = 0, lastEdit = 0;
    for (let i = 0; i < ids.length; i += per) {
      await Promise.all(ids.slice(i, i + per).map(async id => { try { await deliverTo(telegram, id, items); sent++; } catch (_) { failed++; } }));
      if (now() - lastEdit > 3000 && i + per < ids.length) {
        lastEdit = now();
        telegram.editMessageText(adminChat, sm.message_id, null, '📢 *جاري الإرسال...*\n✅ ' + sent + ' | ❌ ' + failed + ' | ⏳ ' + (ids.length - sent - failed), { parse_mode: 'Markdown' }).catch(() => {});
      }
      if (i + per < ids.length) await wait(TICK_MS);
    }
    telegram.editMessageText(adminChat, sm.message_id, null, '✅ *اكتمل!*\n📦 ' + items.length + ' رسالة × ' + ids.length + ' مستخدم\n✅ ' + sent + ' | ❌ ' + failed,
      { parse_mode: 'Markdown', ...kb([[{ text: '◀️ رجوع', callback_data: 'mg_menu' }]]) }).catch(() => {});
    return { sent, failed, total: ids.length };
  }

  // ───────────── أزرار التحكم ─────────────
  async function handleCallback(ctx, data) {
    const uid = ctx.from.id;
    const ans = (t, alert) => ctx.answerCbQuery(t, alert ? { show_alert: true } : undefined).catch(() => {});
    if (!(ctx.isOwner || ctx.isAdmin)) return ans('🚫', true);
    if (!(await requirePerm(ctx, 'broadcast'))) return;                // يردّ بنفسه عند الرفض
    const s = getSession(uid);
    if (!s) return ans('انتهت جلسة الدفعة. ابدأ من «بث للكل».', true);
    if (s.sending) return ans('⏳ الإرسال جارٍ…', true);
    s.t = now();
    switch (data) {
      case 'msgb_preview':
        if (!s.items.length) return ans('لا رسائل بعد', true);
        await ans(); return deliverTo(ctx.telegram, ctx.chat.id, s.items).catch(e => log('[Batch] preview: ' + e.message));
      case 'msgb_clear': s.items = []; await ans('🗑 تم المسح'); return;
      case 'msgb_cancel': clearTimeout(s.timer); sessions.delete(uid); await ans(); return ctx.reply('❌ أُلغيت الدفعة');
      case 'msgb_send': {
        if (!s.items.length) return ans('أرسل رسالة واحدة على الأقل', true);
        await ans();
        const total = (await usersDb().allIds()).length;
        return ctx.reply('⚠️ *تأكيد البث*\n\nسيُرسَل *' + s.items.length + '* رسالة إلى *' + total + '* مستخدم.\nلا يمكن التراجع بعد البدء.',
          { parse_mode: 'Markdown', ...kb([[{ text: '✅ نعم، أرسل الآن', callback_data: 'msgb_yes' }, { text: '↩️ عودة للدفعة', callback_data: 'msgb_back' }]]) });
      }
      case 'msgb_back': await ans(); return sendStatus(ctx.telegram, uid, s);
      case 'msgb_yes': {
        if (!s.items.length) return ans('لا رسائل', true);
        s.sending = true; clearTimeout(s.timer);                          // حماية من الضغط المزدوج
        const items = s.items.slice(), chat = ctx.chat.id;
        await ans('🚀 بدأ الإرسال');
        // لا ننتظر انتهاء الحلقة داخل معالج الزر (مهلة المعالج)؛ الخطأ يُسجَّل ولا يُترك معلّقاً
        broadcast(ctx.telegram, chat, items).catch(e => { log('[Batch] broadcast: ' + e.message); ctx.telegram.sendMessage(chat, '⚠️ تعطّل البث: ' + e.message).catch(() => {}); })
          .finally(() => sessions.delete(uid));
        return;
      }
      default: return ans();
    }
  }

  return { start, middleware, handleCallback, deliverTo, groupItems, broadcast, _sessions: sessions, MAX_ITEMS, SESSION_TTL_MS };
}

module.exports = { createMessageBatch, ...createMessageBatch({ log: m => { try { require('./logger').error(m); } catch (_) { console.error(m); } } }) };
