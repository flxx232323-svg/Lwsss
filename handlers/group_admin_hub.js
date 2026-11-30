'use strict';
/**
 * 👮 handlers/group_admin_hub.js — مركز الإدارة المتقدم للقروب (بادئة gah_)
 * شاشة رئيسية بإحصاءات حيّة + المشرفون + إجراءات سريعة على أي عضو (ID/@username)
 * + المحظورون + المحذَّرون + قفل/فتح القروب. الصلاحيات حسب رتب البوت (group_roles).
 */
const { get, all, run } = require('../database/db');
const db = require('../database/group_pro_db');
const roles = require('./group_roles');
const { build: kbBuild, btn: kbBtn } = require('../utils/keyboard');
const { eos } = require('../utils/helpers');
const { setState, delState } = require('../utils/stateManager');

const MAX_WARNS = 3;
const esc = (t) => String(t == null ? '' : t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const nm = (u) => esc([u?.first_name, u?.last_name].filter(Boolean).join(' ') || u?.username || String(u?.id || ''));
const H = { parse_mode: 'HTML' };

const ACTION_PERM = { warn: 'warn', clearwarns: 'warn', mute: 'mute', unmute: 'mute', kick: 'ban', ban: 'ban', unban: 'ban', promote: 'roles', demote: 'roles', role: 'roles', unrole: 'roles' };

async function allowed(ctx, chatId, perm) {
  if (ctx.isOwner) return true;
  try {
    const m = await ctx.telegram.getChatMember(chatId, ctx.from.id);
    if (['administrator', 'creator'].includes(m?.status)) return true;
  } catch (_) {}
  return roles.hasPerm(ctx, chatId, ctx.from.id, perm);
}
async function deny(ctx, msg) { return ctx.answerCbQuery(msg || '🚫 لا تملك هذه الصلاحية', { show_alert: true }).catch(() => {}); }

async function tgMember(ctx, chatId, uid) { return ctx.telegram.getChatMember(chatId, uid).catch(() => null); }
async function userInfo(ctx, chatId, uid) {
  const m = await tgMember(ctx, chatId, uid);
  if (m && m.user) return { user: m.user, status: m.status, m };
  const r = await get('SELECT first_name, username FROM group_members WHERE chat_id=$1 AND user_id=$2', [chatId, uid]).catch(() => null)
    || await get('SELECT first_name, username FROM users WHERE id=$1', [uid]).catch(() => null);
  return { user: { id: uid, first_name: r?.first_name || '', username: r?.username || '' }, status: m ? m.status : 'unknown', m: null };
}
const STATUS_AR = { creator: '👑 مالك', administrator: '🛡 مشرف', member: '👤 عضو', restricted: '🔇 مقيَّد', left: '🚪 غادر', kicked: '⛔ محظور', unknown: '❔ غير معروف' };

// ───────────────────────── الشاشة الرئيسية ─────────────────────────
async function showHub(ctx, chatId) {
  const [rl, bans, warns, g] = await Promise.all([
    db.listRoles(chatId).catch(() => []),
    get('SELECT COUNT(*) AS c FROM group_bans WHERE chat_id=$1', [chatId]).catch(() => ({ c: 0 })),
    get('SELECT COUNT(DISTINCT user_id) AS c FROM group_warns WHERE chat_id=$1', [chatId]).catch(() => ({ c: 0 })),
    ctx.telegram.getChat(chatId).catch(() => null),
  ]);
  const admins = await ctx.telegram.getChatAdministrators(chatId).catch(() => []);
  const locked = g?.permissions ? g.permissions.can_send_messages === false : null;
  let t = '👮 <b>مركز الإدارة</b>\n━━━━━━━━━━━━━━━━━━\n\n';
  t += '🛡 المشرفون: <b>' + admins.length + '</b>   🎭 الرتب المخصّصة: <b>' + rl.length + '</b>\n';
  t += '🚫 المحظورون: <b>' + (bans?.c || 0) + '</b>   ⚠️ أعضاء عليهم تحذير: <b>' + (warns?.c || 0) + '</b>\n';
  if (locked !== null) t += (locked ? '🔒 الدردشة <b>مقفلة</b>' : '🔓 الدردشة <b>مفتوحة</b>') + '\n';
  t += '\nاختر ما تريد:';
  const rows = [
    [kbBtn('🎭 الرتب والصلاحيات', 'gpx_roles_' + chatId), kbBtn('🛡 المشرفون', 'gah_admins_' + chatId)],
    [kbBtn('⚡ إجراء على عضو', 'gah_target_' + chatId), kbBtn('🔒 قفل/فتح القروب', 'gah_lock_' + chatId)],
    [kbBtn('🚫 المحظورون', 'gah_bans_' + chatId), kbBtn('⚠️ المحذَّرون', 'gah_warns_' + chatId)],
    [kbBtn('📋 سجل الإدارة', 'gpx_logs_' + chatId), kbBtn('👥 الأعضاء', 'grp_main_' + chatId)],
    [kbBtn('◀️ رجوع', 'gp_view_' + chatId)],
  ];
  return eos(ctx, t, { ...H, ...kbBuild(rows) });
}

async function showAdmins(ctx, chatId) {
  const admins = await ctx.telegram.getChatAdministrators(chatId).catch(() => []);
  const rl = await db.listRoles(chatId).catch(() => []);
  const rmap = new Map(rl.map(r => [String(r.user_id), r.role_key]));
  const rows = admins.filter(a => !a.user.is_bot).slice(0, 40).map(a => {
    const r = rmap.get(String(a.user.id));
    const tag = a.status === 'creator' ? '👑' : '🛡';
    const full = [a.user.first_name, a.user.last_name].filter(Boolean).join(' ') || a.user.username || a.user.id;
    return [kbBtn(tag + ' ' + String(full).slice(0, 22) + (r ? ' · ' + roles.ROLE_LABELS[r] : ''), 'gah_user_' + a.user.id + '_' + chatId)];
  });
  const n = rows.length;
  rows.push([kbBtn('◀️ رجوع', 'gah_home_' + chatId)]);
  return eos(ctx, '🛡 <b>مشرفو القروب</b> (' + n + ')\n\nاضغط على أي مشرف لإدارته.', { ...H, ...kbBuild(rows) });
}

// ───────────────────────── بطاقة العضو ─────────────────────────
async function showUserCard(ctx, chatId, uid) {
  const { user, status } = await userInfo(ctx, chatId, uid);
  const [w, role, ban] = await Promise.all([
    get('SELECT COUNT(*) AS c FROM group_warns WHERE chat_id=$1 AND user_id=$2', [chatId, uid]).catch(() => ({ c: 0 })),
    db.getRole(chatId, uid).catch(() => null),
    get('SELECT reason FROM group_bans WHERE chat_id=$1 AND user_id=$2 ORDER BY id DESC LIMIT 1', [chatId, uid]).catch(() => null),
  ]);
  let t = '👤 <b>' + nm(user) + '</b>\n━━━━━━━━━━━━━━━━━━\n';
  t += '🆔 <code>' + uid + '</code>' + (user.username ? '  @' + esc(user.username) : '') + '\n';
  t += '📌 الحالة: ' + (STATUS_AR[status] || status) + '\n';
  t += '🎭 رتبة البوت: ' + (role ? roles.roleLabel(role) : '—') + '\n';
  t += '⚠️ التحذيرات: <b>' + (w?.c || 0) + '/' + MAX_WARNS + '</b>\n';
  if (ban) t += '⛔ سبب الحظر: ' + esc(ban.reason || '—') + '\n';
  const a = (k, label) => kbBtn(label, 'gah_act_' + k + '_' + uid + '_' + chatId);
  const rows = [
    [a('warn', '⚠️ تحذير'), a('clearwarns', '♻️ مسح التحذيرات')],
    [a('mute10', '🔇 10د'), a('mute60', '🔇 ساعة'), a('mute1440', '🔇 يوم')],
    [a('mutep', '🔇 كتم دائم'), a('unmute', '🔊 فك الكتم')],
    [a('kick', '👢 طرد'), a('ban', '⛔ حظر'), a('unban', '✅ فك حظر')],
  ];
  if (status === 'administrator') rows.push([a('demote', '⬇️ تنزيل من الإشراف')]);
  else if (status === 'member' || status === 'restricted') rows.push([a('promote', '⬆️ ترقية لمشرف')]);
  rows.push([kbBtn('🎭 تعيين رتبة', 'gah_roles_' + uid + '_' + chatId)]);
  if (role) rows.push([a('unrole', '🗑 إزالة رتبة البوت')]);
  rows.push([kbBtn('◀️ رجوع', 'gah_home_' + chatId)]);
  return eos(ctx, t, { ...H, ...kbBuild(rows) });
}

async function showRolePick(ctx, chatId, uid) {
  const rows = roles.ROLE_ORDER.map(k => [kbBtn(roles.ROLE_LABELS[k], 'gah_act_role:' + k + '_' + uid + '_' + chatId)]);
  rows.push([kbBtn('◀️ رجوع', 'gah_user_' + uid + '_' + chatId)]);
  return eos(ctx, '🎭 <b>اختر الرتبة:</b>', { ...H, ...kbBuild(rows) });
}

// ───────────────────────── تنفيذ الإجراءات ─────────────────────────
async function doAction(ctx, chatId, uid, act) {
  const [kind, arg] = act.split(':');
  const key = kind.startsWith('mute') ? 'mute' : kind;
  if (!(await allowed(ctx, chatId, ACTION_PERM[key] || 'ban'))) return deny(ctx);
  if (String(uid) === String(ctx.from.id) && key !== 'role') return deny(ctx, '❌ لا يمكنك تنفيذ هذا على نفسك');
  const me = await ctx.telegram.getMe().catch(() => null);
  if (me && String(uid) === String(me.id)) return deny(ctx, '❌ هذا البوت نفسه');
  const OWNER = String(process.env.OWNER_ID || '');
  const info = await userInfo(ctx, chatId, uid);
  const protectedTarget = String(uid) === OWNER || ['creator', 'administrator'].includes(info.status);
  const punitive = ['warn', 'mute', 'kick', 'ban'].includes(key);
  if (punitive && protectedTarget) return deny(ctx, '❌ لا يمكن تنفيذ إجراء عقابي على مشرف/مالك');
  const T = ctx.telegram, by = ctx.from.id, tname = [info.user.first_name, info.user.last_name].filter(Boolean).join(' ') || info.user.username || '';
  const log = (type, d) => db.addLog(chatId, type, by, ctx.from.first_name || '', uid, tname, d).catch(() => {});
  let note = '✅ تم';
  try {
    if (key === 'warn') {
      await run('INSERT INTO group_warns(chat_id,user_id,warned_by,reason,created_at) VALUES($1,$2,$3,$4,CURRENT_TIMESTAMP)', [chatId, uid, by, 'من مركز الإدارة']);
      const c = parseInt((await get('SELECT COUNT(*) AS c FROM group_warns WHERE chat_id=$1 AND user_id=$2', [chatId, uid]))?.c || 0);
      note = '⚠️ تحذير ' + c + '/' + MAX_WARNS;
      if (c >= MAX_WARNS) {
        await T.banChatMember(chatId, uid);
        await run('INSERT INTO group_bans(chat_id,user_id,banned_by,reason) VALUES($1,$2,$3,$4)', [chatId, uid, by, 'بلوغ حد التحذيرات']).catch(() => {});
        await run('DELETE FROM group_warns WHERE chat_id=$1 AND user_id=$2', [chatId, uid]).catch(() => {});
        note += ' — ⛔ حظر تلقائي';
      }
      await log('warn', 'تحذير (' + c + '/' + MAX_WARNS + ')');
    } else if (key === 'clearwarns') {
      await run('DELETE FROM group_warns WHERE chat_id=$1 AND user_id=$2', [chatId, uid]); await log('warn', 'مسح التحذيرات'); note = '♻️ مُسحت التحذيرات';
    } else if (key === 'mute') {
      const min = kind === 'mutep' ? 0 : parseInt(kind.replace('mute', '')) || 60;
      await T.restrictChatMember(chatId, uid, { permissions: { can_send_messages: false }, ...(min ? { until_date: Math.floor(Date.now() / 1000) + min * 60 } : {}) });
      await log('mute', min ? 'كتم ' + min + ' دقيقة' : 'كتم دائم'); note = min ? '🔇 كتم ' + min + ' د' : '🔇 كتم دائم';
    } else if (key === 'unmute') {
      await T.restrictChatMember(chatId, uid, { permissions: { can_send_messages: true, can_send_audios: true, can_send_documents: true, can_send_photos: true, can_send_videos: true, can_send_video_notes: true, can_send_voice_notes: true, can_send_polls: true, can_send_other_messages: true, can_add_web_page_previews: true, can_invite_users: true } });
      await log('mute', 'فك الكتم'); note = '🔊 فُكّ الكتم';
    } else if (key === 'kick') {
      await T.banChatMember(chatId, uid); await T.unbanChatMember(chatId, uid, { only_if_banned: true }); await log('kick', 'طرد'); note = '👢 تم الطرد';
    } else if (key === 'ban') {
      await T.banChatMember(chatId, uid);
      await run('INSERT INTO group_bans(chat_id,user_id,banned_by,reason) VALUES($1,$2,$3,$4)', [chatId, uid, by, 'من مركز الإدارة']).catch(() => {});
      await log('ban', 'حظر'); note = '⛔ تم الحظر';
    } else if (key === 'unban') {
      await T.unbanChatMember(chatId, uid, { only_if_banned: true });
      await run('DELETE FROM group_bans WHERE chat_id=$1 AND user_id=$2', [chatId, uid]).catch(() => {});
      await log('ban', 'فك الحظر'); note = '✅ فُكّ الحظر';
    } else if (key === 'promote' || key === 'demote') {
      const on = key === 'promote';
      if (on && !ctx.isOwner) { const me2 = await tgMember(ctx, chatId, ctx.from.id); if (me2?.status !== 'creator') return deny(ctx, '❌ الترقية لمالك القروب أو مالك البوت فقط'); }
      await T.promoteChatMember(chatId, uid, { can_delete_messages: on, can_restrict_members: on, can_pin_messages: on, can_invite_users: on, can_manage_chat: on });
      await log('role_change', on ? 'ترقية لمشرف' : 'تنزيل من الإشراف'); note = on ? '⬆️ تمت الترقية' : '⬇️ تم التنزيل';
    } else if (key === 'role') {
      if (!roles.ROLE_ORDER.includes(arg)) return deny(ctx, '❌ رتبة غير معروفة');
      await db.setRole(chatId, uid, arg, by); roles.clearRoleCache(chatId, uid);
      await log('role_change', 'تعيين رتبة: ' + roles.ROLE_LABELS[arg]); note = '🎭 ' + roles.ROLE_LABELS[arg];
    } else if (key === 'unrole') {
      await db.removeRole(chatId, uid); roles.clearRoleCache(chatId, uid); await log('role_change', 'إزالة رتبة'); note = '🗑 أُزيلت الرتبة';
    }
  } catch (e) {
    let h = e.description || e.message || '';
    if (/not enough rights|CHAT_ADMIN_REQUIRED/i.test(h)) h = 'البوت يحتاج صلاحية إدارة الأعضاء في القروب';
    else if (/administrator of the chat/i.test(h)) h = 'لا يمكن تطبيقه على مشرف';
    return ctx.answerCbQuery('❌ ' + String(h).slice(0, 180), { show_alert: true }).catch(() => {});
  }
  await ctx.answerCbQuery(note).catch(() => {});
  return showUserCard(ctx, chatId, uid);
}

// ───────────────────────── القوائم ─────────────────────────
async function showBans(ctx, chatId) {
  const rows0 = await all('SELECT user_id, reason, banned_at FROM group_bans WHERE chat_id=$1 ORDER BY id DESC LIMIT 15', [chatId]).catch(() => []);
  const rows = [];
  for (const b of rows0) {
    const r = await get('SELECT first_name, username FROM group_members WHERE chat_id=$1 AND user_id=$2', [chatId, b.user_id]).catch(() => null);
    rows.push([kbBtn('✅ فك: ' + String(r?.first_name || r?.username || b.user_id).slice(0, 24), 'gah_act_unban_' + b.user_id + '_' + chatId)]);
  }
  rows.push([kbBtn('◀️ رجوع', 'gah_home_' + chatId)]);
  return eos(ctx, rows0.length ? '🚫 <b>آخر المحظورين</b> (' + rows0.length + ')\nاضغط لفك الحظر مباشرة.' : '🚫 لا يوجد محظورون مسجّلون.', { ...H, ...kbBuild(rows) });
}
async function showWarnList(ctx, chatId) {
  const list = await all('SELECT user_id, COUNT(*) AS c FROM group_warns WHERE chat_id=$1 GROUP BY user_id ORDER BY c DESC LIMIT 15', [chatId]).catch(() => []);
  const rows = [];
  for (const w of list) {
    const r = await get('SELECT first_name, username FROM group_members WHERE chat_id=$1 AND user_id=$2', [chatId, w.user_id]).catch(() => null);
    rows.push([kbBtn('⚠️ ' + w.c + ' · ' + String(r?.first_name || r?.username || w.user_id).slice(0, 24), 'gah_user_' + w.user_id + '_' + chatId)]);
  }
  rows.push([kbBtn('◀️ رجوع', 'gah_home_' + chatId)]);
  return eos(ctx, list.length ? '⚠️ <b>الأعضاء المحذَّرون</b>\nاضغط لفتح بطاقة العضو.' : '⚠️ لا يوجد أعضاء عليهم تحذيرات.', { ...H, ...kbBuild(rows) });
}

// ───────────────────────── قفل/فتح القروب ─────────────────────────
const OPEN = { can_send_messages: true, can_send_audios: true, can_send_documents: true, can_send_photos: true, can_send_videos: true, can_send_video_notes: true, can_send_voice_notes: true, can_send_polls: true, can_send_other_messages: true, can_add_web_page_previews: true, can_invite_users: true };
const NOMEDIA = { ...OPEN, can_send_audios: false, can_send_documents: false, can_send_photos: false, can_send_videos: false, can_send_video_notes: false, can_send_voice_notes: false, can_send_polls: false, can_send_other_messages: false };
const CLOSED = Object.fromEntries(Object.keys(OPEN).map(k => [k, false]));
async function showLock(ctx, chatId) {
  const g = await ctx.telegram.getChat(chatId).catch(() => null);
  const p = g?.permissions || {};
  const st = p.can_send_messages === false ? '🔒 مقفلة بالكامل' : (p.can_send_photos === false ? '🖼 نص فقط (الوسائط مقفلة)' : '🔓 مفتوحة');
  const rows = [
    [kbBtn('🔒 قفل الدردشة بالكامل', 'gah_lk_all_' + chatId)],
    [kbBtn('🖼 نص فقط (قفل الوسائط)', 'gah_lk_text_' + chatId)],
    [kbBtn('🔓 فتح الدردشة', 'gah_lk_open_' + chatId)],
    [kbBtn('◀️ رجوع', 'gah_home_' + chatId)],
  ];
  return eos(ctx, '🔒 <b>قفل / فتح القروب</b>\n━━━━━━━━━━━━━━━━━━\nالحالة الحالية: <b>' + st + '</b>\n\n<i>يؤثر على صلاحيات كل الأعضاء العاديين؛ المشرفون غير متأثرين.</i>', { ...H, ...kbBuild(rows) });
}

// ───────────────────────── الراوتر ─────────────────────────
async function handleCallback(ctx, data) {
  const m = data.match(/^gah_([a-z]+)_(.+)$/);
  if (!m) return false;
  const kind = m[1], rest = m[2];
  const parts = rest.split('_');
  const chatId = parts[parts.length - 1];
  if (!/^-?\d+$/.test(chatId)) return false;
  if (!(await allowed(ctx, chatId, 'logs'))) return deny(ctx, '🚫 ليس لديك صلاحية إدارة هذا القروب');
  ctx.answerCbQuery().catch(() => {});
  if (kind === 'home') return showHub(ctx, chatId);
  if (kind === 'admins') return showAdmins(ctx, chatId);
  if (kind === 'bans') return showBans(ctx, chatId);
  if (kind === 'warns') return showWarnList(ctx, chatId);
  if (kind === 'lock') return showLock(ctx, chatId);
  if (kind === 'user') return showUserCard(ctx, chatId, parts[0]);
  if (kind === 'roles') return showRolePick(ctx, chatId, parts[0]);
  if (kind === 'target') {
    await setState(ctx.from.id, { type: 'gah_target', chatId });
    return eos(ctx, '⚡ <b>إجراء على عضو</b>\n\nأرسل الآن <b>ID</b> العضو أو <b>@username</b> (أو حوّل رسالة منه).\n<i>/cancel للإلغاء</i>', { ...H, ...kbBuild([[kbBtn('❌ إلغاء', 'gah_home_' + chatId)]]) });
  }
  if (kind === 'act') { const uid = parts[parts.length - 2]; const act = parts.slice(0, parts.length - 2).join('_'); return doAction(ctx, chatId, uid, act); }
  if (kind === 'lk') {
    if (!(await allowed(ctx, chatId, 'lock'))) return deny(ctx);
    const mode = parts[0];
    try {
      await ctx.telegram.setChatPermissions(chatId, mode === 'all' ? CLOSED : mode === 'text' ? NOMEDIA : OPEN);
      db.addLog(chatId, 'lock', ctx.from.id, ctx.from.first_name || '', null, '', 'وضع الدردشة: ' + mode).catch(() => {});
    } catch (e) { return ctx.answerCbQuery('❌ ' + String(e.description || e.message).slice(0, 150), { show_alert: true }).catch(() => {}); }
    return showLock(ctx, chatId);
  }
  return false;
}

async function handleText(ctx, txt, state) {
  if (state.type !== 'gah_target') return false;
  const chatId = state.chatId;
  const t = (txt || '').trim();
  if (t === '/cancel') { await delState(ctx.from.id); return showHub(ctx, chatId); }
  let uid = null;
  const fwd = ctx.message?.forward_from || ctx.message?.forward_origin?.sender_user;
  if (fwd) uid = fwd.id;
  else if (/^-?\d{5,}$/.test(t)) uid = t;
  else if (/^@?[A-Za-z0-9_]{4,32}$/.test(t)) {
    const u = t.replace('@', '');
    const r = await get('SELECT user_id FROM group_members WHERE chat_id=$1 AND LOWER(username)=LOWER($2) LIMIT 1', [chatId, u]).catch(() => null)
      || await get('SELECT id AS user_id FROM users WHERE LOWER(username)=LOWER($1) LIMIT 1', [u]).catch(() => null);
    if (r) uid = r.user_id;
  }
  if (!uid) return ctx.reply('⚠️ لم أجد العضو. أرسل ID رقمي أو @username لعضو سبق ظهوره في القروب، أو /cancel').catch(() => {});
  await delState(ctx.from.id);
  return showUserCard(ctx, chatId, uid);
}

module.exports = { showHub, showUserCard, handleCallback, handleText };
