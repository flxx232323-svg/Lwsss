'use strict';
// ══════════════════════════════════════════════════════════════════════
//  📦 مؤلّف الدفعة متعددة الوسائط — نظام واحد بثلاثة أهداف
//  الأدمن يرسل للبوت أي عدد من الرسائل (نص/رابط، صورة، فيديو، ألبوم، ملصقات، ملف، صوت…)
//  ثم «إرسال»: تُنسَخ كلها بنفس الترتيب عبر copyMessages
//  (يدعم كل الأنواع بلا كود لكل نوع، ويحفظ تجميع الألبومات).
//
//  الأهداف (target = { kind, id, label, perm, check, back }):
//   • all   : كل المستخدمين — صلاحية broadcast، مع حلقة تقدّم ووتيرة متكيّفة.
//   • user  : مستخدم واحد (زر «💬 تواصل» في البروفايل) — لأدمن البوت.
//   • group : قروب واحد (زر «💬 الرسائل» في لوحة القروب) — check يمرّره المستدعي.
//  للمستخدم/القروب: تسليم لمحادثة واحدة بلا حلقة تقدّم، ورسالة نتيجة بزر رجوع للشاشة الأصلية،
//  ونص التأكيد يذكر الهدف، والصلاحية تُفحَص عند البدء وعند كل زر وعند التأكيد.
//  أسباب الفشل (طُرد/ليس عضواً/محذوف/حظر البوت/لا صلاحية/حدّ الإرسال…) تُبلَّغ للأدمن بوضوح.
//
//  • لا تُعدَّل أي رسالة حالة (فيعمل بوضعَي Inline وReply).
//  • تُلغى الجلسة تلقائياً عند الانتقال لأي زر آخر أو أمر، فلا تُبتلَع رسائل الأدمن في مسارات أخرى.
//  • الرسائل المصدر في محادثة الأدمن مع البوت: لا تحذفها قبل انتهاء الإرسال.
// ══════════════════════════════════════════════════════════════════════

const SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_ITEMS = 100;                 // حدّ copyMessages في الطلب الواحد
const BUDGET_PER_TICK = 25;            // رسائل في الثانية تقريباً (حدّ تيليجرام ~30)
const TICK_MS = 1100;
const ONE_RETRIES = 3;                 // محادثة واحدة (قروب ≈20 رسالة/دقيقة): حتى 3 إعادات عند 429
const ONE_MAX_WAIT_MS = 120 * 1000;    // سقف الانتظار الكلي لمحادثة واحدة؛ بعده نُبلّغ بدل أن نعلّق
const LABEL_MAX = 60;
const MEDIA_KEYS = ['text', 'photo', 'video', 'document', 'sticker', 'voice', 'audio', 'animation', 'video_note', 'poll', 'location', 'contact', 'dice'];

const errText = e => (e && (e.description || e.message)) || '';
const isBlocked = e => /blocked|deactivated|chat not found|user is deactivated|bot was kicked|PEER_ID_INVALID/i.test((e && (e.description || e.message)) || '');
const retryAfter = e => (e && e.response && e.response.parameters && e.response.parameters.retry_after) || 0;
const migratedTo = e => (e && e.response && e.response.parameters && e.response.parameters.migrate_to_chat_id) || null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Markdown القديم: الهروب بشرطة مائلة يعمل خارج الكيانات فقط — لذا تُكتب الأسماء كنص عادي لا داخل *…*
const esc = s => String(s == null ? '' : s).replace(/([_*`[])/g, '\\$1');
const cleanLabel = s => { const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim()).filter(ch => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127); return a.length > LABEL_MAX ? a.slice(0, LABEL_MAX - 1).join('') + '…' : a.join(''); };

// ───────────── تصنيف أخطاء تيليجرام ─────────────
// fatal=true: الخطأ يخص المحادثة الهدف كلها، فلا فائدة من متابعة بقية الدفعة.
// fatal=false: يخص رسالة بعينها (محذوفة/غير قابلة للنسخ/نوعها غير مسموح) فتُتخطّى وتُحسب.
// الصياغات مأخوذة من قوائم أخطاء غير رسمية؛ ما لا يُعرف يظهر بنصّه الأصلي (code:'other') ولا يُخفى.
function classifyError(e) {
  const d = errText(e), ra = retryAfter(e), mg = migratedTo(e);
  if (ra || /too many requests/i.test(d)) return { code: 'rate_limit', fatal: true, retryAfter: ra };
  if (mg || /(?:upgraded|migrated) to a supergroup/i.test(d)) return { code: 'migrated', fatal: true, migrateTo: mg };
  if (/bot was blocked by the user/i.test(d)) return { code: 'blocked', fatal: true };
  if (/user is deactivated/i.test(d)) return { code: 'deactivated', fatal: true };
  if (/can't initiate conversation|can't send messages to bots/i.test(d)) return { code: 'not_started', fatal: true };
  if (/bot was kicked/i.test(d)) return { code: 'kicked', fatal: true };
  if (/not a member of the/i.test(d)) return { code: 'not_member', fatal: true };
  if (/chat was deleted|group is deactivated/i.test(d)) return { code: 'deleted', fatal: true };
  if (/chat not found|PEER_ID_INVALID/i.test(d)) return { code: 'no_chat', fatal: true };
  if (/TOPIC_CLOSED/i.test(d)) return { code: 'topic_closed', fatal: true };
  if (/have no rights to send a message|not enough rights to send text messages|CHAT_WRITE_FORBIDDEN|CHAT_SEND_PLAIN_FORBIDDEN/i.test(d)) return { code: 'no_rights', fatal: true };
  if (/not enough rights to send|CHAT_SEND_\w+_FORBIDDEN|CHAT_RESTRICTED/i.test(d)) return { code: 'media_forbidden', fatal: false };
  if (/message to copy not found|message can't be copied|MESSAGE_ID_INVALID/i.test(d)) return { code: 'source_gone', fatal: false };
  return { code: 'other', fatal: true, text: d };   // غير معروف: نتوقف ونُبلّغ بنصّه بدل تكرار طلبات بلا جدوى
}
const EXPLAIN = {
  blocked: () => '🚫 المستخدم حظر البوت.',
  deactivated: () => '🚫 حساب المستخدم محذوف أو معطَّل.',
  not_started: () => '⚠️ المستخدم لم يبدأ البوت (أو أوقفه)، فلا يمكن مراسلته.',
  kicked: () => '🚫 البوت طُرد من هذا القروب.',
  not_member: () => '🚫 البوت ليس عضواً في هذا القروب.',
  deleted: () => '🚫 القروب محذوف.',
  no_chat: (c, k) => (k === 'group' ? '⚠️ القروب غير موجود لدى تيليجرام (حُذف أو المعرّف غير صحيح).' : '⚠️ لا توجد محادثة مع هذا المستخدم (لم يبدأ البوت أو حذفها).'),
  migrated: c => '⚠️ رُقّي القروب إلى سوبرغروب وتغيّر معرّفه' + (c.migrateTo ? ': `' + c.migrateTo + '`' : '') + '.',
  topic_closed: () => '🚫 موضوع «General» مغلق في القروب، ولا يستطيع البوت النشر فيه.',
  no_rights: () => '🚫 ليس للبوت صلاحية الإرسال في هذا القروب (قيّدته الإدارة أو أُغلقت الكتابة).',
  rate_limit: c => '⏳ بلغ الإرسال حدّ تيليجرام (≈20 رسالة/دقيقة للقروب). ' + (c.retryAfter ? 'أعد المحاولة بعد ' + c.retryAfter + ' ثانية.' : 'أعد المحاولة بعد قليل.'),
  media_forbidden: () => 'نوعها غير مسموح في هذه المحادثة',
  source_gone: () => 'محذوفة من محادثتك أو غير قابلة للنسخ',
  other: c => '⚠️ ' + esc(cleanLabel(c.text) || 'خطأ غير معروف'),
};
const explain = (c, kind) => (EXPLAIN[c.code] || EXPLAIN.other)(c, kind);
const dest = t => (t.kind === 'user' ? 'المستخدم' : t.kind === 'group' ? 'القروب' : 'الجميع');

// ───────────── الأهداف ─────────────
const ALL_TARGET = Object.freeze({ kind: 'all', id: null, label: 'الجميع', perm: 'broadcast', check: null, back: 'mg_menu' });
const USER_ID = /^[1-9]\d*$/, GROUP_ID = /^-\d+$/;
// يتحقق ويوحّد شكل الهدف. يرمي TypeError عند خطأ برمجي أو معرّف غير صالح (start يلتقطه ويرفض بأمان).
function normalizeTarget(t) {
  if (t === undefined || t === null) return { ...ALL_TARGET };
  const kind = t.kind;
  if (kind !== 'all' && kind !== 'user' && kind !== 'group') throw new TypeError('message_batch: kind غير معروف: ' + kind);
  if (kind === 'all') return { kind, id: null, label: cleanLabel(t.label) || ALL_TARGET.label, perm: t.perm === undefined ? ALL_TARGET.perm : t.perm, check: typeof t.check === 'function' ? t.check : null, back: t.back || ALL_TARGET.back };
  const id = String(t.id === undefined || t.id === null ? '' : t.id).trim();
  if (!(kind === 'user' ? USER_ID : GROUP_ID).test(id)) throw new TypeError('message_batch: معرّف ' + kind + ' غير صالح');
  if (kind === 'group' && typeof t.check !== 'function') throw new TypeError('message_batch: الهدف group يتطلب دالة check');   // fail-closed: لا قروب بلا فحص
  return { kind, id, label: cleanLabel(t.label) || id, perm: t.perm || null, check: typeof t.check === 'function' ? t.check : null, back: t.back || (kind === 'user' ? 'mg_up_' + id : 'gp_view_' + id) };
}

function createMessageBatch(deps = {}) {
  const now = () => (deps.now ? deps.now() : Date.now());
  const wait = deps.sleep || sleep;
  const log = deps.log || (() => {});
  const usersDb = () => deps.usersDb || require('../database/users');
  const requirePerm = (...a) => (deps.requirePerm || require('../middlewares/rbac').botRequirePerm)(...a);
  const sessions = new Map();          // adminId -> { items, t, sending, timer, statusMsg, target }

  const alive = s => !!s && now() - s.t <= SESSION_TTL_MS;
  const getSession = uid => { const s = sessions.get(uid); if (s && !alive(s)) { clearTimeout(s.timer); sessions.delete(uid); return null; } return s || null; };
  const kb = rows => ({ reply_markup: { inline_keyboard: rows } });
  const answer = (ctx, t, alert) => { try { const r = ctx.answerCbQuery(t, alert ? { show_alert: true } : undefined); return r && r.catch ? r.catch(() => {}) : r; } catch (_) { return undefined; } };
  const backBtn = t => [{ text: '◀️ رجوع', callback_data: t.back }];
  const sendLabel = (t, n) => (t.kind === 'user' ? '✅ إرسال للمستخدم (' : t.kind === 'group' ? '✅ إرسال للقروب (' : '✅ إرسال للجميع (') + n + ')';
  const controls = (n, t) => [
    [{ text: '👁 معاينة', callback_data: 'msgb_preview' }, { text: sendLabel(t || ALL_TARGET, n), callback_data: 'msgb_send' }],
    [{ text: '🗑 مسح', callback_data: 'msgb_clear' }, { text: '❌ إلغاء', callback_data: 'msgb_cancel' }],
  ];
  const albums = items => new Set(items.filter(i => i.g).map(i => i.g)).size;
  const targetLine = t => (t.kind === 'all' ? '' : dest(t) + ': ' + esc(t.label) + ' (`' + t.id + '`)');

  // الصلاحية: check المخصَّص للهدف إن وُجد (يردّ بنفسه عند الرفض)، وإلا أدمن/مالك البوت + perm الهدف.
  // fail-closed: أي استثناء = رفض. o.fresh = «تجاوز الكاش» للإجراءات الحسّاسة (التأكيد).
  async function authorize(ctx, t, o = {}) {
    try {
      if (t.check) return !!(await t.check(ctx, o));
      if (!(ctx.isOwner || ctx.isAdmin)) { await answer(ctx, '🚫', true); return false; }
      if (t.perm && !(await requirePerm(ctx, t.perm))) return false;     // يردّ بنفسه عند الرفض
      return true;
    } catch (e) { log('[Batch] authorize: ' + e.message); await answer(ctx, '⚠️ تعذّر التحقق من الصلاحية', true); return false; }
  }

  // ───────────── المستدعون: بناء الهدف ─────────────
  // مستخدم: يتحقق من المعرّف ووجوده في القاعدة (null = غير صالح/غير موجود). فشل قراءة القاعدة لا يمنع المراسلة.
  async function userTarget(id) {
    const sid = String(id === undefined || id === null ? '' : id).trim();
    if (!USER_ID.test(sid)) return null;
    let u;
    try { u = await usersDb().getById(sid); } catch (e) { log('[Batch] userTarget: ' + e.message); return { kind: 'user', id: sid, label: sid, back: 'mg_up_' + sid }; }
    if (!u) return null;
    const name = [u.first_name, u.last_name].filter(Boolean).join(' ');
    return { kind: 'user', id: sid, label: cleanLabel(name) || (u.username ? '@' + u.username : sid), back: 'mg_up_' + sid };
  }
  // قروب: check تمرّره لوحة القروب (فحص مشرف القروب)؛ null = معرّف غير صالح أو بلا check.
  function groupTarget(id, title, check) {
    const sid = String(id === undefined || id === null ? '' : id).trim();
    if (!GROUP_ID.test(sid) || typeof check !== 'function') return null;
    return { kind: 'group', id: sid, label: cleanLabel(title) || sid, check, back: 'gp_view_' + sid };
  }

  // ───────────── بدء الجلسة (يُستدعى من «بث للكل» / «تواصل» / «الرسائل») ─────────────
  function introText(t) {
    if (t.kind === 'all') return '📦 *بث للكل — دفعة واحدة*\n\nأرسل الآن ما تريد بثه، بأي عدد وبأي نوع:\nنص أو رابط، صورة، فيديو، ألبوم صور، ملصقات، ملف، صوت.\n' +
      'تُرسَل كلها بنفس الترتيب كدفعة واحدة.\n\nعند الانتهاء اضغط ✅ إرسال. _(أو /cancel)_';
    const head = t.kind === 'user' ? '💬 *رسالة إلى مستخدم*' : '📣 *رسالة إلى قروب*';
    const verb = t.kind === 'user' ? 'تصله' : 'تُنشَر في القروب';
    return head + '\n' + (t.kind === 'user' ? '👤 ' : '👥 ') + esc(t.label) + ' (`' + t.id + '`)\n\nأرسل الآن ما تريد إرساله، بأي عدد وبأي نوع:\nنص أو رابط، صورة، فيديو، ألبوم صور، ملصقات، ملف، صوت.\n' +
      verb + ' كلها بنفس الترتيب كدفعة واحدة.\n\nعند الانتهاء اضغط ✅ إرسال. _(أو /cancel)_';
  }
  async function start(ctx, target) {
    let t;
    try { t = normalizeTarget(target); } catch (e) { log('[Batch] start: ' + e.message); await answer(ctx, '⚠️ هدف غير صالح', true); return null; }
    if (!(await authorize(ctx, t))) return null;
    const old = sessions.get(ctx.from.id); if (old) clearTimeout(old.timer);
    sessions.set(ctx.from.id, { items: [], t: now(), sending: false, timer: null, statusMsg: null, target: t });
    return ctx.reply(introText(t), { parse_mode: 'Markdown', ...kb(controls(0, t)) });
  }

  // ───────────── التقاط رسائل الأدمن ─────────────
  async function sendStatus(telegram, uid, s) {
    s.timer = null;
    if (s.statusMsg) telegram.callApi('deleteMessage', { chat_id: uid, message_id: s.statusMsg }).catch(() => {});
    const a = albums(s.items), tl = targetLine(s.target);
    try {
      const m = await telegram.sendMessage(uid, '📦 *' + s.items.length + ' رسالة جاهزة*' + (a ? ' (ألبومات: ' + a + ')' : '') + (tl ? '\n🎯 ' + tl : '') + '\nأرسل المزيد، أو اضغط ✅ إرسال.', { parse_mode: 'Markdown', ...kb(controls(s.items.length, s.target)) });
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
        const isCancel = /^\/cancel(@\w+)?$/i.test(m.text.trim());
        if (isCancel && s.sending) { await ctx.reply('⏳ الإرسال جارٍ ولا يمكن إلغاؤه الآن.').catch(() => {}); return; }   // لا نقول «أُلغيت» والإرسال مستمر
        clearTimeout(s.timer); sessions.delete(uid);
        if (isCancel) { await ctx.reply('❌ أُلغيت الدفعة', s.target.kind === 'all' ? undefined : kb([backBtn(s.target)])).catch(() => {}); return; }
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
  // opt.retries (افتراضي 1): عدد الإعادات عند 429. بلا opt.maxWaitMs: السلوك القديم (انتظار ≤30ث لكل مرة).
  // مع opt.maxWaitMs (محادثة واحدة): ننتظر retry_after كاملاً، وإن تجاوز المجموع السقف نرمي الخطأ فيُبلَّغ بدل التعليق.
  async function call(telegram, method, payload, opt = {}) {
    const retries = opt.retries === undefined ? 1 : opt.retries;
    let waited = 0;
    for (let attempt = 0; ; attempt++) {
      try { return await telegram.callApi(method, payload); }
      catch (e) {
        const ra = retryAfter(e);
        if (!ra || attempt >= retries) throw e;
        let ms;
        if (opt.maxWaitMs === undefined) ms = Math.min(ra, 30) * 1000 + 200;
        else { ms = ra * 1000 + 200; if (waited + ms > opt.maxWaitMs) throw e; }
        waited += ms;
        await wait(ms);
      }
    }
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
  // تسليم لمحادثة واحدة مع تقرير صادق: كم وصل، وكم تعذّر، ولماذا توقّف (لا صمت).
  // copyMessages قد «يتخطّى» رسائل لا يستطيع نسخها ويرجع قائمة أقصر؛ نحسب الفرق فشلاً ولا نعدّه نجاحاً.
  async function deliverOne(telegram, chatId, items) {
    const opt = { retries: ONE_RETRIES, maxWaitMs: ONE_MAX_WAIT_MS };
    const r = { total: items.length, sent: 0, failed: 0, fatal: null, notes: [] };
    const note = c => { if (!r.notes.includes(c)) r.notes.push(c); };
    for (const g of groupItems(items)) {
      if (r.fatal) { r.failed += g.m.length; continue; }
      try {
        const res = await call(telegram, 'copyMessages', { chat_id: chatId, from_chat_id: g.c, message_ids: g.m }, opt);
        const n = Array.isArray(res) ? Math.min(res.length, g.m.length) : g.m.length;
        r.sent += n; if (n < g.m.length) { r.failed += g.m.length - n; note('source_gone'); }
      } catch (e) {
        const c = classifyError(e);
        log('[Batch] copyMessages → ' + chatId + ' [' + c.code + ']: ' + errText(e));
        if (c.fatal && c.code !== 'other') { r.fatal = c; r.failed += g.m.length; continue; }
        for (const id of g.m) {                      // عُزلت المشكلة: نسخ فردي لتخطّي الرسالة السيئة فقط
          if (r.fatal) { r.failed++; continue; }
          try { await call(telegram, 'copyMessage', { chat_id: chatId, from_chat_id: g.c, message_id: id }, opt); r.sent++; }
          catch (e2) {
            const c2 = classifyError(e2); r.failed++; log('[Batch] copy ' + id + ': ' + errText(e2));
            if (c2.fatal) r.fatal = c2; else note(c2.code);
          }
        }
      }
    }
    return r;
  }
  function resultText(t, r) {
    const head = !r.fatal && !r.failed ? '✅ *تم الإرسال*' : r.sent > 0 ? '⚠️ *وصل جزء من الدفعة*' : '❌ *فشل الإرسال*';
    let s = head + '\n🎯 ' + dest(t) + ': ' + esc(t.label) + '\n📦 وصلت ' + r.sent + ' من ' + r.total + ' رسالة';
    if (r.fatal) s += '\n\n' + explain(r.fatal, t.kind) + (r.sent > 0 ? '\nتوقّف الإرسال عند هذا الحد.' : '');
    else if (r.failed) s += '\n\n❌ تعذّر ' + r.failed + ' رسالة: ' + r.notes.map(c => explain({ code: c }, t.kind)).join('، ') + '.';
    return s;
  }
  async function sendToTarget(telegram, adminChat, t, items) {
    const r = await deliverOne(telegram, t.id, items);
    const text = resultText(t, r), extra = kb([backBtn(t)]);
    try { await telegram.sendMessage(adminChat, text, { parse_mode: 'Markdown', ...extra }); }
    catch (e) {                                        // النتيجة هي الوسيلة الوحيدة للإبلاغ: لا تضيع بسبب تنسيق
      log('[Batch] result: ' + e.message);
      await telegram.sendMessage(adminChat, text.replace(/[*_`\\]/g, ''), extra).catch(e2 => log('[Batch] result plain: ' + e2.message));
    }
    return r;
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
    const ans = (t, alert) => answer(ctx, t, alert);
    const s = getSession(uid);
    if (!s) return ans('انتهت جلسة الدفعة. ابدأ من جديد.', true);
    // الصلاحية تُعاد عند كل زر (لا نكتفي بفحص البدء)، وعند التأكيد الفعلي بلا كاش
    if (!(await authorize(ctx, s.target, { fresh: data === 'msgb_yes' }))) return;
    if (s.sending) return ans('⏳ الإرسال جارٍ…', true);
    s.t = now();
    const t = s.target;
    switch (data) {
      case 'msgb_preview':
        if (!s.items.length) return ans('لا رسائل بعد', true);
        await ans(); return deliverTo(ctx.telegram, ctx.chat.id, s.items).catch(e => log('[Batch] preview: ' + e.message));
      case 'msgb_clear': s.items = []; await ans('🗑 تم المسح'); return;
      case 'msgb_cancel': clearTimeout(s.timer); sessions.delete(uid); await ans(); return t.kind === 'all' ? ctx.reply('❌ أُلغيت الدفعة') : ctx.reply('❌ أُلغيت الدفعة', kb([backBtn(t)]));
      case 'msgb_send': {
        if (!s.items.length) return ans('أرسل رسالة واحدة على الأقل', true);
        await ans();
        const yes = [{ text: '✅ نعم، أرسل الآن', callback_data: 'msgb_yes' }, { text: '↩️ عودة للدفعة', callback_data: 'msgb_back' }];
        if (t.kind !== 'all') return ctx.reply('⚠️ *تأكيد الإرسال*\n\nسيُرسَل *' + s.items.length + '* رسالة إلى ' + dest(t) + ' ' + esc(t.label) + ' (`' + t.id + '`).\nلا يمكن التراجع بعد البدء.', { parse_mode: 'Markdown', ...kb([yes]) });
        const total = (await usersDb().allIds()).length;
        return ctx.reply('⚠️ *تأكيد البث*\n\nسيُرسَل *' + s.items.length + '* رسالة إلى *' + total + '* مستخدم.\nلا يمكن التراجع بعد البدء.',
          { parse_mode: 'Markdown', ...kb([yes]) });
      }
      case 'msgb_back': await ans(); return sendStatus(ctx.telegram, uid, s);
      case 'msgb_yes': {
        if (!s.items.length) return ans('لا رسائل', true);
        s.sending = true; clearTimeout(s.timer);                          // حماية من الضغط المزدوج
        const items = s.items.slice(), chat = ctx.chat.id, tg = ctx.telegram;
        await ans('🚀 بدأ الإرسال');
        // لا ننتظر انتهاء الحلقة داخل معالج الزر (مهلة المعالج)؛ الخطأ يُسجَّل ولا يُترك معلّقاً
        const job = t.kind === 'all' ? broadcast(tg, chat, items) : sendToTarget(tg, chat, t, items);
        job.catch(e => { log('[Batch] ' + t.kind + ': ' + e.message); tg.sendMessage(chat, (t.kind === 'all' ? '⚠️ تعطّل البث: ' : '⚠️ تعطّل الإرسال: ') + e.message).catch(() => {}); })
          .catch(() => {})                                                       // لا رفض غير معالَج حتى لو انهار المعالج نفسه
          .finally(() => { if (sessions.get(uid) === s) sessions.delete(uid); });   // لا نحذف جلسة أحدث بدأها الأدمن أثناء الإرسال
        return;
      }
      default: return ans();
    }
  }

  return { start, middleware, handleCallback, deliverTo, deliverOne, groupItems, broadcast, sendToTarget, userTarget, groupTarget, normalizeTarget, classifyError, resultText, _sessions: sessions, MAX_ITEMS, SESSION_TTL_MS, ONE_RETRIES, ONE_MAX_WAIT_MS };
}

module.exports = { createMessageBatch, ...createMessageBatch({ log: m => { try { require('./logger').error(m); } catch (_) { console.error(m); } } }) };
