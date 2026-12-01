'use strict';
/**
 * 👥 handlers/group_members_panel.js  — v2 «مركز الأعضاء»
 * لوحة إحصاءات حيّة + قوائم ذكية بصفحات (الكل/جدد/نشطون/غير نشطين/محذَّرون/محظورون/مشرفون)
 * + بحث + لوحة المتصدرين + بطاقة عضو كاملة (تحذير/كتم بمدد/طرد/حظر/ترقية/ملاحظات/سجل/مراسلة)
 * + تصدير CSV + تنظيف الخاملين (بتأكيد). كل التنقل بتعديل رسالة واحدة. البادئة: gm_
 */
const { run, get, all } = require('../database/db');
const logger = require('../utils/logger');
const groupAuth = require('../utils/group_auth');
const isTgAdmin = (ctx, chatId) => groupAuth.isGroupAdmin(ctx, { chatId, bypass: groupAuth.BYPASS.STAFF });

const PAGE = 8, MAX_WARNS = 3;
const maxWarns = async (chatId) => { try { return await require('./group_admin_hub').getMaxWarns(chatId); } catch (_) { return MAX_WARNS; } };
const uidOf = (ctx) => String(ctx.uid || ctx.from?.id || '');
const lastQuery = new Map();   // uid -> نص البحث الأخير
const lastList = new Map();    // uid -> {mode,page} لزر الرجوع

(async () => {
  try {
    await run('ALTER TABLE group_members ADD COLUMN IF NOT EXISTS joined_at TIMESTAMP DEFAULT NOW()');
    await run('CREATE TABLE IF NOT EXISTS group_member_notes(id SERIAL PRIMARY KEY, chat_id BIGINT NOT NULL, user_id BIGINT NOT NULL, note TEXT NOT NULL, by_id BIGINT, created_at TIMESTAMPTZ DEFAULT NOW())');
  } catch (_) {}
})();

const esc = (t) => String(t == null ? '' : t).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
const trunc = (n, max = 20) => { n = String(n || 'مجهول').replace(/[\r\n]/g, ' ').trim(); return n.length > max ? n.slice(0, max - 1) + '…' : n; };
const fmtDate = (d) => { if (!d) return '—'; try { return new Date(d).toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' }); } catch { return '—'; } };
function ago(d) {
  if (!d) return '—';
  const m = Math.floor((Date.now() - new Date(d).getTime()) / 60000);
  if (m < 1) return 'الآن'; if (m < 60) return m + ' د'; if (m < 1440) return Math.floor(m / 60) + ' س';
  const dd = Math.floor(m / 1440); return dd < 60 ? dd + ' يوم' : Math.floor(dd / 30) + ' شهر';
}
const bar = (p, n = 10) => { p = Math.max(0, Math.min(1, p || 0)); const f = Math.round(p * n); return '▰'.repeat(f) + '▱'.repeat(n - f); };
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const num = (x) => parseInt(x?.c ?? x ?? 0) || 0;
const kb = (rows) => ({ inline_keyboard: rows });
const B = (text, cb) => ({ text, callback_data: cb });

async function show(ctx, text, rows, html = true) {
  const o = { reply_markup: kb(rows), ...(html ? { parse_mode: 'HTML' } : {}), disable_web_page_preview: true };
  if (ctx.callbackQuery) {
    try { await ctx.editMessageText(text, o); }
    catch (e) { if (!/not modified/i.test(e.description || e.message || '')) await ctx.reply(text, o).catch(() => {}); }
    return ctx.answerCbQuery().catch(() => {});
  }
  return ctx.reply(text, o).catch(() => {});
}
const deny = (ctx, m) => ctx.answerCbQuery(m || '🚫 للمشرفين فقط', { show_alert: true }).catch(() => {});

// ═════════════ 🏠 اللوحة الرئيسية ═════════════
async function showMembersHub(ctx, chatId) {
  if (!await isTgAdmin(ctx, chatId)) return deny(ctx, '🚫 هذا القسم للمشرفين فقط');
  const [tg, st, w, bn, ad] = await Promise.all([
    ctx.telegram.getChatMembersCount(chatId).catch(() => 0),
    get(`SELECT COUNT(*) AS c,
           COUNT(*) FILTER (WHERE last_active > NOW() - INTERVAL '24 hours') AS a24,
           COUNT(*) FILTER (WHERE last_active > NOW() - INTERVAL '7 days') AS a7,
           COUNT(*) FILTER (WHERE joined_at > NOW() - INTERVAL '24 hours') AS n24,
           COUNT(*) FILTER (WHERE joined_at > NOW() - INTERVAL '7 days') AS n7,
           COUNT(*) FILTER (WHERE last_active < NOW() - INTERVAL '30 days') AS d30,
           COALESCE(SUM(msg_count),0) AS msgs
         FROM group_members WHERE chat_id=$1`, [chatId]).catch(() => null),
    get('SELECT COUNT(DISTINCT user_id) AS c FROM group_warns WHERE chat_id=$1', [chatId]).catch(() => null),
    get('SELECT COUNT(*) AS c FROM group_bans WHERE chat_id=$1', [chatId]).catch(() => null),
    ctx.telegram.getChatAdministrators(chatId).catch(() => []),
  ]);
  const total = num(st?.c), a7 = num(st?.a7);
  const t = `👥 <b>مركز الأعضاء</b>\n━━━━━━━━━━━━━━━━━━\n` +
    `📈 في القروب: <b>${tg}</b>   🗂 مسجّلون بالبوت: <b>${total}</b>\n` +
    `🛡 المشرفون: <b>${ad.length}</b>   💬 إجمالي الرسائل: <b>${num(st?.msgs)}</b>\n━━━━━━━━━━━━━━━━━━\n` +
    `🟢 نشطون آخر 24 ساعة: <b>${num(st?.a24)}</b>\n` +
    `📅 نشطون آخر 7 أيام: <b>${a7}</b>  ${bar(a7 / (total || 1))} ${pct(a7, total)}%\n` +
    `🆕 جدد: <b>${num(st?.n24)}</b> اليوم · <b>${num(st?.n7)}</b> هذا الأسبوع\n` +
    `😴 خاملون +30 يوم: <b>${num(st?.d30)}</b>\n` +
    `⚠️ محذَّرون: <b>${num(w)}</b>   🚫 محظورون: <b>${num(bn)}</b>\n━━━━━━━━━━━━━━━━━━\nاختر القسم 👇`;
  const L = (m) => `gm_list_${m}_${chatId}_0`;
  return show(ctx, t, [
    [B('🔎 بحث عن عضو', `gm_search_${chatId}`)],
    [B('📋 كل الأعضاء', L('all')), B('👑 المشرفون', L('admins'))],
    [B('🆕 الجدد', L('new')), B('🔥 الأكثر نشاطاً', L('active'))],
    [B('🟢 نشطون الآن', L('today')), B('😴 الخاملون', L('inactive'))],
    [B('⚠️ المحذَّرون', L('warned')), B('🚫 المحظورون', L('banned'))],
    [B('🏆 المتصدرون', `gm_top_${chatId}`), B('📤 تصدير CSV', `gm_export_${chatId}`)],
    [B('🧹 تنظيف الخاملين', `gm_clean_${chatId}`)],
    [B('◀️ رجوع', `gp_view_${chatId}`)],
  ]);
}

// ═════════════ 📋 القوائم ═════════════
const MODE = {
  all:      { label: '📋 كل الأعضاء',      where: '',                                           order: 'last_active DESC NULLS LAST' },
  new:      { label: '🆕 الأعضاء الجدد',   where: '',                                           order: 'joined_at DESC NULLS LAST' },
  active:   { label: '🔥 الأكثر نشاطاً',   where: 'AND msg_count > 0',                          order: 'msg_count DESC NULLS LAST' },
  today:    { label: '🟢 نشطون آخر 24 ساعة', where: "AND last_active > NOW() - INTERVAL '24 hours'", order: 'last_active DESC' },
  inactive: { label: '😴 الخاملون +30 يوم', where: "AND last_active < NOW() - INTERVAL '30 days'", order: 'last_active ASC' },
  warned:   { label: '⚠️ المحذَّرون',      where: 'AND user_id IN (SELECT user_id FROM group_warns WHERE chat_id=$1)', order: 'updated_at DESC' },
  admins:   { label: '👑 المشرفون' }, banned: { label: '🚫 المحظورون' }, search: { label: '🔎 نتائج البحث' },
};

async function fetchPage(ctx, chatId, mode, page, q) {
  const off = page * PAGE;
  if (mode === 'admins') {
    const ad = await ctx.telegram.getChatAdministrators(chatId).catch(() => []);
    const l = ad.filter(a => !a.user.is_bot).map(a => ({ user_id: a.user.id, first_name: a.user.first_name, username: a.user.username, tag: a.status === 'creator' ? '👑' : '🛡' }));
    return { rows: l.slice(off, off + PAGE), total: l.length };
  }
  if (mode === 'banned') {
    const rows = await all(`SELECT b.user_id, m.first_name, m.username FROM group_bans b LEFT JOIN group_members m ON m.chat_id=b.chat_id AND m.user_id=b.user_id WHERE b.chat_id=$1 ORDER BY b.id DESC LIMIT $2 OFFSET $3`, [chatId, PAGE, off]).catch(() => []);
    const c = await get('SELECT COUNT(*) AS c FROM group_bans WHERE chat_id=$1', [chatId]).catch(() => null);
    return { rows: rows.map(r => ({ ...r, tag: '⛔' })), total: num(c) };
  }
  if (mode === 'search') {
    const num_ = /^\d+$/.test(q || '');
    const cond = `(first_name ILIKE $2 OR username ILIKE $2${num_ ? ' OR user_id::text = $3' : ''})`;
    const base = num_ ? [chatId, `%${q}%`, q] : [chatId, `%${q}%`];
    const rows = await all(`SELECT user_id, first_name, username, msg_count FROM group_members WHERE chat_id=$1 AND ${cond} ORDER BY msg_count DESC NULLS LAST LIMIT ${PAGE} OFFSET ${off}`, base).catch(() => []);
    const c = await get(`SELECT COUNT(*) AS c FROM group_members WHERE chat_id=$1 AND ${cond}`, base).catch(() => null);
    return { rows, total: num(c) };
  }
  const M = MODE[mode] || MODE.all;
  const extra = mode === 'warned' ? ', (SELECT COUNT(*) FROM group_warns w WHERE w.chat_id=$1 AND w.user_id=group_members.user_id) AS wc' : '';
  const rows = await all(`SELECT user_id, first_name, username, msg_count, last_active, joined_at${extra} FROM group_members WHERE chat_id=$1 ${M.where} ORDER BY ${M.order} LIMIT ${PAGE} OFFSET ${off}`, [chatId]).catch(() => []);
  const c = await get(`SELECT COUNT(*) AS c FROM group_members WHERE chat_id=$1 ${M.where}`, [chatId]).catch(() => null);
  return { rows, total: num(c) };
}

function rowLabel(mode, m, i, page) {
  const medal = ['🥇', '🥈', '🥉'][page * PAGE + i] || '👤';
  const nm = trunc(m.first_name || m.username || m.user_id);
  if (mode === 'active') return `${medal} ${nm} · ${m.msg_count || 0}💬`;
  if (mode === 'new') return `🆕 ${nm} · ${ago(m.joined_at)}`;
  if (mode === 'inactive' || mode === 'today') return `${mode === 'today' ? '🟢' : '😴'} ${nm} · ${ago(m.last_active)}`;
  if (mode === 'warned') return `⚠️${m.wc || 0} ${nm}`;
  if (mode === 'admins' || mode === 'banned') return `${m.tag || '👤'} ${nm}`;
  return `👤 ${nm}${m.username ? ' @' + trunc(m.username, 12) : ''}`;
}

async function showMembersList(ctx, chatId, mode, page, query) {
  if (!await isTgAdmin(ctx, chatId)) return deny(ctx);
  page = Math.max(0, parseInt(page) || 0); if (!MODE[mode]) mode = 'all';
  const uid = uidOf(ctx);
  if (mode === 'search') { if (query) lastQuery.set(uid, query); query = lastQuery.get(uid) || ''; }
  lastList.set(uid, { mode, page });
  const { rows, total } = await fetchPage(ctx, chatId, mode, page, query);
  const pages = Math.max(1, Math.ceil(total / PAGE));
  if (!rows.length) return show(ctx, `📭 لا يوجد أعضاء في «${MODE[mode].label}»${query ? ` لـ "${esc(query)}"` : ''}.`, [[B('◀️ رجوع للمركز', `gm_home_${chatId}`)]]);
  const head = `${MODE[mode].label}\n━━━━━━━━━━━━━━━━━━\n📄 صفحة <b>${page + 1}</b> من <b>${pages}</b> · الإجمالي: <b>${total}</b>${query ? `\n🔎 "${esc(query)}"` : ''}\n\nاضغط على عضو لفتح بطاقته 👇`;
  const btns = rows.map((m, i) => [B(rowLabel(mode, m, i, page), `gm_card_${chatId}_${m.user_id}`)]);
  const L = (p) => `gm_list_${mode}_${chatId}_${p}`;
  const nav = [];
  if (page > 0) nav.push(B('⏮', L(0)), B('◀', L(page - 1)));
  nav.push(B(`${page + 1}/${pages}`, 'gm_noop'));
  if (page + 1 < pages) nav.push(B('▶', L(page + 1)), B('⏭', L(pages - 1)));
  return show(ctx, head, [...btns, ...(pages > 1 ? [nav] : []), [B('◀️ رجوع للمركز', `gm_home_${chatId}`)]]);
}

// ═════════════ 🏆 المتصدرون ═════════════
async function showTop(ctx, chatId) {
  if (!await isTgAdmin(ctx, chatId)) return deny(ctx);
  const rows = await all('SELECT user_id, first_name, username, msg_count FROM group_members WHERE chat_id=$1 AND msg_count > 0 ORDER BY msg_count DESC LIMIT 10', [chatId]).catch(() => []);
  const sum = await get('SELECT COALESCE(SUM(msg_count),0) AS c FROM group_members WHERE chat_id=$1', [chatId]).catch(() => null);
  const tot = num(sum);
  let t = '🏆 <b>لوحة المتصدرين</b>\n━━━━━━━━━━━━━━━━━━\n';
  if (!rows.length) t += 'لا توجد بيانات نشاط بعد.';
  rows.forEach((r, i) => { t += `${['🥇', '🥈', '🥉'][i] || (i + 1) + '.'} <a href="tg://user?id=${r.user_id}">${esc(trunc(r.first_name || r.username, 18))}</a> — <b>${r.msg_count}</b> (${pct(r.msg_count, tot)}%)\n`; });
  const btns = rows.slice(0, 5).map(r => [B('👤 ' + trunc(r.first_name || r.username, 22), `gm_card_${chatId}_${r.user_id}`)]);
  return show(ctx, t, [...btns, [B('◀️ رجوع للمركز', `gm_home_${chatId}`)]]);
}

// ═════════════ 🪪 بطاقة العضو ═════════════
const STATUS = { creator: '👑 مالك', administrator: '🛡️ مشرف', member: '👤 عضو', restricted: '🔇 مقيّد', left: '🚪 غادر', kicked: '🚫 محظور' };
async function showMemberCard(ctx, chatId, tid) {
  if (!await isTgAdmin(ctx, chatId)) return deny(ctx);
  const [row, tm, w, nt] = await Promise.all([
    get('SELECT * FROM group_members WHERE chat_id=$1 AND user_id=$2', [chatId, tid]).catch(() => null),
    ctx.telegram.getChatMember(chatId, tid).catch(() => null),
    get('SELECT COUNT(*) AS c FROM group_warns WHERE chat_id=$1 AND user_id=$2', [chatId, tid]).catch(() => null),
    get('SELECT COUNT(*) AS c, MAX(note) AS n FROM group_member_notes WHERE chat_id=$1 AND user_id=$2', [chatId, tid]).catch(() => null),
  ]);
  if (!row && !tm) return deny(ctx, '❌ العضو غير موجود');
  const rank = row ? await get('SELECT COUNT(*)+1 AS c FROM group_members WHERE chat_id=$1 AND msg_count > $2', [chatId, row.msg_count || 0]).catch(() => null) : null;
  const tot = await get('SELECT COUNT(*) AS c FROM group_members WHERE chat_id=$1', [chatId]).catch(() => null);
  const name = tm?.user?.first_name || row?.first_name || 'مجهول', un = tm?.user?.username || row?.username, st = tm?.status;
  const wc = num(w), MW = await maxWarns(chatId);
  let t = `🪪 <b>بطاقة العضو</b>\n━━━━━━━━━━━━━━━━━━\n👤 <a href="tg://user?id=${tid}">${esc(name)}</a>\n`;
  if (un) t += `🔗 @${esc(un)}\n`;
  t += `🆔 <code>${tid}</code>\n🎖️ الحالة: ${STATUS[st] || '❓'}\n`;
  t += `💬 الرسائل: <b>${row?.msg_count || 0}</b>${rank ? ` · المركز <b>#${num(rank)}</b> من ${num(tot)}` : ''}\n`;
  t += `📅 انضم: ${fmtDate(row?.joined_at)}\n🕓 آخر نشاط: ${row?.last_active ? 'منذ ' + ago(row.last_active) : '—'}\n`;
  t += `⚠️ التحذيرات: <b>${wc}/${MW}</b> ${bar(wc / MW, 3)}\n`;
  if (num(nt)) t += `📝 ملاحظات: <b>${num(nt)}</b>\n`;
  const A = (a) => `gm_act_${a}_${chatId}_${tid}`;
  const rows = [];
  if (st === 'kicked') rows.push([B('✅ فك الحظر', A('unban'))]);
  else if (st === 'administrator' || st === 'creator') { if (st === 'administrator') rows.push([B('⬇️ تنزيل رتبة', A('demote'))]); }
  else {
    rows.push([B('⚠️ تحذير', A('warn')), ...(wc ? [B('♻️ مسح التحذيرات', A('clearwarns'))] : [])]);
    rows.push(st === 'restricted' ? [B('🔊 فك الكتم', A('unmute')), B('🔇 كتم دائم', A('mutep'))]
      : [B('🔇 10د', A('mute10')), B('🔇 ساعة', A('mute60')), B('🔇 يوم', A('mute1440')), B('🔇 دائم', A('mutep'))]);
    rows.push([B('👢 طرد', A('kick')), B('⛔ حظر', A('ban')), B('⬆️ ترقية', A('promote'))]);
  }
  rows.push([B('📝 الملاحظات', `gm_notes_${chatId}_${tid}`), B('📜 السجل', `gm_log_${chatId}_${tid}`)]);
  rows.push([B('✉️ مراسلة', A('msg'))]);
  const ll = lastList.get(uidOf(ctx));
  rows.push([B('◀️ رجوع', ll ? `gm_list_${ll.mode}_${chatId}_${ll.page}` : `gm_home_${chatId}`), B('🏠 المركز', `gm_home_${chatId}`)]);
  return show(ctx, t, rows);
}

// ═════════════ ⚡ الإجراءات ═════════════
async function guard(ctx, chatId, tid, punitive) {
  if (String(tid) === uidOf(ctx)) return 'لا يمكنك تنفيذ هذا على نفسك';
  const me = await ctx.telegram.getMe().catch(() => null);
  if (me && String(me.id) === String(tid)) return 'هذا البوت نفسه';
  if (punitive) {
    if (String(tid) === String(process.env.OWNER_ID || '')) return 'لا يمكن تنفيذ إجراء عقابي على المالك';
    const m = await ctx.telegram.getChatMember(chatId, tid).catch(() => null);
    if (m && ['creator', 'administrator'].includes(m.status)) return 'لا يمكن تنفيذ إجراء عقابي على مشرف';
  }
  return null;
}
const OPEN_PERMS = { can_send_messages: true, can_send_audios: true, can_send_documents: true, can_send_photos: true, can_send_videos: true, can_send_video_notes: true, can_send_voice_notes: true, can_send_polls: true, can_send_other_messages: true, can_add_web_page_previews: true, can_invite_users: true };

async function handleMemberAction(ctx, action, chatId, tid) {
  if (!await isTgAdmin(ctx, chatId)) return deny(ctx);
  const T = ctx.telegram, by = ctx.from.id;
  if (action === 'msg') {
    await require('../utils/stateManager').setState(ctx.uid, { type: 'gm_dm', chatId, targetUserId: tid });
    await ctx.answerCbQuery().catch(() => {});
    return ctx.reply('✉️ اكتب أو أرسل (نص/ستيكر/صورة/فيديو/فويس) ما تريد إرساله لهذا العضو:\n(أو /cancel)').catch(() => {});
  }
  const punitive = ['warn', 'mute10', 'mute60', 'mute1440', 'mutep', 'kick', 'ban'].includes(action);
  const g = await guard(ctx, chatId, tid, punitive);
  if (g) return deny(ctx, '❌ ' + g);
  let name = '';
  try { const m = await T.getChatMember(chatId, tid); name = [m.user.first_name, m.user.last_name].filter(Boolean).join(' ') || m.user.username || ''; } catch (_) {}
  const log = (type, d) => { try { require('../database/group_pro_db').addLog(chatId, type, by, ctx.from.first_name || '', tid, name, d); } catch (_) {} };
  let note = '✅ تم';
  try {
    if (action === 'warn') {
      await run('INSERT INTO group_warns(chat_id,user_id,warned_by,reason,created_at) VALUES($1,$2,$3,$4,CURRENT_TIMESTAMP)', [chatId, tid, by, 'من مركز الأعضاء']);
      const MW = await maxWarns(chatId);
      const c = num(await get('SELECT COUNT(*) AS c FROM group_warns WHERE chat_id=$1 AND user_id=$2', [chatId, tid]));
      note = `⚠️ تحذير ${c}/${MW}`; log('warn', `تحذير (${c}/${MW})`);
      if (c >= MW) {
        await T.banChatMember(chatId, tid);
        await run('INSERT INTO group_bans(chat_id,user_id,banned_by,reason) VALUES($1,$2,$3,$4) ON CONFLICT(chat_id,user_id) DO UPDATE SET reason=$4, banned_by=$3', [chatId, tid, by, 'بلوغ حد التحذيرات']).catch(() => {});
        await run('DELETE FROM group_warns WHERE chat_id=$1 AND user_id=$2', [chatId, tid]).catch(() => {});
        note += ' — ⛔ حظر تلقائي'; log('ban', 'حظر تلقائي (حد التحذيرات)');
      }
    } else if (action === 'clearwarns') {
      await run('DELETE FROM group_warns WHERE chat_id=$1 AND user_id=$2', [chatId, tid]); log('warn', 'مسح التحذيرات'); note = '♻️ مُسحت التحذيرات';
    } else if (action.startsWith('mute')) {
      const min = action === 'mutep' ? 0 : parseInt(action.slice(4)) || 60;
      await T.restrictChatMember(chatId, tid, { permissions: { can_send_messages: false }, ...(min ? { until_date: Math.floor(Date.now() / 1000) + min * 60 } : {}) });
      note = min ? `🔇 كتم ${min >= 1440 ? 'يوم' : min >= 60 ? 'ساعة' : min + ' د'}` : '🔇 كتم دائم'; log('mute', note);
    } else if (action === 'unmute') {
      await T.restrictChatMember(chatId, tid, { permissions: OPEN_PERMS }); log('mute', 'فك الكتم'); note = '🔊 فُكّ الكتم';
    } else if (action === 'kick') {
      await T.banChatMember(chatId, tid); await T.unbanChatMember(chatId, tid, { only_if_banned: true }); log('kick', 'طرد'); note = '👢 تم الطرد';
    } else if (action === 'ban') {
      await T.banChatMember(chatId, tid);
      await run('INSERT INTO group_bans(chat_id,user_id,banned_by,reason) VALUES($1,$2,$3,$4) ON CONFLICT(chat_id,user_id) DO UPDATE SET reason=$4, banned_by=$3', [chatId, tid, by, 'من مركز الأعضاء']).catch(() => {});
      log('ban', 'حظر'); note = '⛔ تم الحظر';
    } else if (action === 'unban') {
      await T.unbanChatMember(chatId, tid, { only_if_banned: true });
      await run('DELETE FROM group_bans WHERE chat_id=$1 AND user_id=$2', [chatId, tid]).catch(() => {}); log('ban', 'فك الحظر'); note = '✅ فُكّ الحظر';
    } else if (action === 'promote' || action === 'demote') {
      const on = action === 'promote';
      await T.promoteChatMember(chatId, tid, { can_delete_messages: on, can_restrict_members: on, can_pin_messages: on, can_invite_users: on, can_manage_chat: on });
      log('role_change', on ? 'ترقية لمشرف' : 'تنزيل من الإشراف'); note = on ? '⬆️ تمت الترقية' : '⬇️ تم التنزيل';
    } else return false;
  } catch (e) {
    logger.error('[gm_act] ' + action + ': ' + e.message);
    let h = e.description || e.message || '';
    if (/not enough rights|CHAT_ADMIN_REQUIRED/i.test(h)) h = 'البوت يحتاج صلاحية إدارة الأعضاء في هذا القروب';
    else if (/administrator of the chat/i.test(h)) h = 'لا يمكن تطبيق هذا على مشرف';
    return deny(ctx, '❌ ' + String(h).slice(0, 180));
  }
  await ctx.answerCbQuery(note).catch(() => {});
  return showMemberCard(ctx, chatId, tid);
}

// ═════════════ 📝 الملاحظات + 📜 السجل ═════════════
async function showNotes(ctx, chatId, tid) {
  if (!await isTgAdmin(ctx, chatId)) return deny(ctx);
  const rows = await all('SELECT id, note, created_at FROM group_member_notes WHERE chat_id=$1 AND user_id=$2 ORDER BY id DESC LIMIT 6', [chatId, tid]).catch(() => []);
  let t = '📝 <b>ملاحظات الإدارة عن العضو</b>\n(لا يراها العضو)\n━━━━━━━━━━━━━━━━━━\n';
  t += rows.length ? rows.map(r => `• ${esc(String(r.note).slice(0, 200))}\n  <i>${fmtDate(r.created_at)}</i>`).join('\n') : 'لا توجد ملاحظات.';
  const del = rows.slice(0, 3).map(r => [B('🗑 حذف: ' + trunc(r.note, 18), `gm_notedel_${chatId}_${tid}_${r.id}`)]);
  return show(ctx, t, [[B('➕ إضافة ملاحظة', `gm_noteadd_${chatId}_${tid}`)], ...del, [B('◀️ رجوع للبطاقة', `gm_card_${chatId}_${tid}`)]]);
}
async function showMemberLog(ctx, chatId, tid) {
  if (!await isTgAdmin(ctx, chatId)) return deny(ctx);
  const rows = await all('SELECT log_type, actor_name, details, created_at FROM group_logs WHERE chat_id=$1 AND target_id=$2 ORDER BY id DESC LIMIT 8', [chatId, tid]).catch(() => []);
  let t = '📜 <b>سجل الإجراءات على العضو</b>\n━━━━━━━━━━━━━━━━━━\n';
  t += rows.length ? rows.map(r => `• ${esc(r.details || r.log_type)} — <i>${esc(r.actor_name || '')}</i> · ${fmtDate(r.created_at)}`).join('\n') : 'لا توجد إجراءات مسجّلة.';
  return show(ctx, t, [[B('◀️ رجوع للبطاقة', `gm_card_${chatId}_${tid}`)]]);
}

// ═════════════ 📤 التصدير 🧹 التنظيف ═════════════
async function exportCsv(ctx, chatId) {
  if (!await isTgAdmin(ctx, chatId)) return deny(ctx);
  await ctx.answerCbQuery('⏳ جارٍ التجهيز...').catch(() => {});
  const rows = await all('SELECT user_id, first_name, username, msg_count, joined_at, last_active FROM group_members WHERE chat_id=$1 ORDER BY msg_count DESC NULLS LAST LIMIT 20000', [chatId]).catch(() => []);
  const q = (s) => '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"';
  const csv = '\ufeffuser_id,name,username,messages,joined_at,last_active\n' + rows.map(r => [r.user_id, q(r.first_name), q(r.username), r.msg_count || 0, r.joined_at ? new Date(r.joined_at).toISOString() : '', r.last_active ? new Date(r.last_active).toISOString() : ''].join(',')).join('\n');
  try {
    await ctx.telegram.sendDocument(ctx.from.id, { source: Buffer.from(csv, 'utf8'), filename: `members_${String(chatId).replace('-', '')}.csv` }, { caption: `📤 ${rows.length} عضو` });
  } catch (_) { return deny(ctx, '❌ تعذّر الإرسال (ابدأ محادثة مع البوت أولاً)'); }
}
const cleanSql = (days) => `chat_id=$1 AND last_active < NOW() - INTERVAL '${days} days' AND joined_at < NOW() - INTERVAL '${days} days'`;
async function showClean(ctx, chatId, days) {
  if (!await isTgAdmin(ctx, chatId)) return deny(ctx);
  days = [30, 60, 90].includes(+days) ? +days : 30;
  const c = num(await get(`SELECT COUNT(*) AS c FROM group_members WHERE ${cleanSql(days)}`, [chatId]).catch(() => null));
  const d = (n) => B((n === days ? '✅ ' : '') + n + ' يوم', `gm_clean_${chatId}_${n}`);
  return show(ctx, `🧹 <b>تنظيف الخاملين</b>\n━━━━━━━━━━━━━━━━━━\nأعضاء بلا أي نشاط منذ <b>${days}</b> يوماً: <b>${c}</b>\n\n⚠️ التنفيذ <b>طرد</b> (يستطيعون العودة برابط الدعوة) ويشمل 200 عضو كحد أقصى لكل مرة، ولا يمسّ المشرفين.`,
    [[d(30), d(60), d(90)], ...(c ? [[B(`🧹 طرد ${Math.min(c, 200)} عضو (تأكيد)`, `gm_cleango_${chatId}_${days}`)]] : []), [B('◀️ رجوع للمركز', `gm_home_${chatId}`)]]);
}
async function runClean(ctx, chatId, days) {
  if (!await isTgAdmin(ctx, chatId)) return deny(ctx);
  days = [30, 60, 90].includes(+days) ? +days : 30;
  await ctx.answerCbQuery('⏳ جارٍ التنفيذ...').catch(() => {});
  const ad = new Set((await ctx.telegram.getChatAdministrators(chatId).catch(() => [])).map(a => String(a.user.id)));
  const me = await ctx.telegram.getMe().catch(() => null);
  const rows = await all(`SELECT user_id FROM group_members WHERE ${cleanSql(days)} ORDER BY last_active ASC LIMIT 200`, [chatId]).catch(() => []);
  let ok = 0, fail = 0;
  for (const r of rows) {
    const id = String(r.user_id);
    if (ad.has(id) || (me && String(me.id) === id) || id === String(process.env.OWNER_ID || '')) continue;
    try { await ctx.telegram.banChatMember(chatId, r.user_id); await ctx.telegram.unbanChatMember(chatId, r.user_id, { only_if_banned: true }); await run('DELETE FROM group_members WHERE chat_id=$1 AND user_id=$2', [chatId, r.user_id]).catch(() => {}); ok++; }
    catch (_) { fail++; }
    await new Promise(r2 => setTimeout(r2, 60));
  }
  try { require('../database/group_pro_db').addLog(chatId, 'kick', ctx.from.id, ctx.from.first_name || '', null, '', `تنظيف الخاملين +${days} يوم: ${ok} طُرد / ${fail} فشل`); } catch (_) {}
  return show(ctx, `🧹 <b>انتهى التنظيف</b>\n✅ طُرد: <b>${ok}</b>\n❌ فشل: <b>${fail}</b>`, [[B('🧹 دفعة أخرى', `gm_clean_${chatId}_${days}`)], [B('◀️ رجوع للمركز', `gm_home_${chatId}`)]]);
}

// ═════════════ 🔎 النصوص (حالات) ═════════════
async function handleText(ctx, txt, state) {
  const sm = require('../utils/stateManager');
  if (state.type === 'gm_dm') {
    sm.delState(ctx.uid);
    if (txt === '/cancel') return ctx.reply('❌ تم الإلغاء.').catch(() => {});
    try { await ctx.telegram.sendMessage(state.targetUserId, `📩 رسالة من إدارة القروب:\n\n${txt}`); return ctx.reply('✅ تم إرسال الرسالة.').catch(() => {}); }
    catch (_) { return ctx.reply('❌ تعذّر الإرسال (ربما لم يبدأ العضو محادثة مع البوت).').catch(() => {}); }
  }
  if (state.type === 'gm_search') {
    sm.delState(ctx.uid);
    if (txt === '/cancel') return ctx.reply('❌ تم الإلغاء.').catch(() => {});
    return showMembersList(ctx, state.chatId, 'search', 0, txt.trim().slice(0, 60));
  }
  if (state.type === 'gm_note') {
    sm.delState(ctx.uid);
    if (txt === '/cancel') return ctx.reply('❌ تم الإلغاء.').catch(() => {});
    await run('INSERT INTO group_member_notes(chat_id,user_id,note,by_id) VALUES($1,$2,$3,$4)', [state.chatId, state.targetUserId, txt.trim().slice(0, 500), ctx.from.id]).catch(() => {});
    return showNotes(ctx, state.chatId, state.targetUserId);
  }
  return false;
}
async function requestSearch(ctx, chatId) {
  if (!await isTgAdmin(ctx, chatId)) return deny(ctx);
  await require('../utils/stateManager').setState(ctx.uid, { type: 'gm_search', chatId });
  await ctx.answerCbQuery().catch(() => {});
  return ctx.reply('🔎 اكتب اسم العضو أو اليوزر أو الـ ID للبحث:\n(أو /cancel)').catch(() => {});
}

// ═════════════ 🧭 الراوتر ═════════════
async function handleCallback(ctx, data) {
  if (data === 'gm_noop') return ctx.answerCbQuery().catch(() => {});
  let m;
  if ((m = data.match(/^gm_home_(-?\d+)$/))) return showMembersHub(ctx, m[1]);
  if ((m = data.match(/^gm_search_(-?\d+)$/))) return requestSearch(ctx, m[1]);
  if ((m = data.match(/^gm_list_([a-z]+)_(-?\d+)_(\d+)/))) return showMembersList(ctx, m[2], m[1], m[3]);
  if ((m = data.match(/^gm_card_(-?\d+)_(\d+)$/))) return showMemberCard(ctx, m[1], m[2]);
  if ((m = data.match(/^gm_act_([a-z0-9]+)_(-?\d+)_(\d+)$/))) return handleMemberAction(ctx, m[1], m[2], m[3]);
  if ((m = data.match(/^gm_top_(-?\d+)$/))) return showTop(ctx, m[1]);
  if ((m = data.match(/^gm_export_(-?\d+)$/))) return exportCsv(ctx, m[1]);
  if ((m = data.match(/^gm_clean_(-?\d+)(?:_(\d+))?$/))) return showClean(ctx, m[1], m[2]);
  if ((m = data.match(/^gm_cleango_(-?\d+)_(\d+)$/))) return runClean(ctx, m[1], m[2]);
  if ((m = data.match(/^gm_notes_(-?\d+)_(\d+)$/))) return showNotes(ctx, m[1], m[2]);
  if ((m = data.match(/^gm_log_(-?\d+)_(\d+)$/))) return showMemberLog(ctx, m[1], m[2]);
  if ((m = data.match(/^gm_noteadd_(-?\d+)_(\d+)$/))) {
    if (!await isTgAdmin(ctx, m[1])) return deny(ctx);
    await require('../utils/stateManager').setState(ctx.uid, { type: 'gm_note', chatId: m[1], targetUserId: m[2] });
    await ctx.answerCbQuery().catch(() => {});
    return ctx.reply('📝 اكتب الملاحظة (لن يراها العضو):\n(أو /cancel)').catch(() => {});
  }
  if ((m = data.match(/^gm_notedel_(-?\d+)_(\d+)_(\d+)$/))) {
    if (!await isTgAdmin(ctx, m[1])) return deny(ctx);
    await run('DELETE FROM group_member_notes WHERE id=$1 AND chat_id=$2', [m[3], m[1]]).catch(() => {});
    return showNotes(ctx, m[1], m[2]);
  }
  return false;
}

module.exports = { showMembersHub, showMembersList, showMemberCard, handleMemberAction, handleCallback, handleText, requestSearch };
