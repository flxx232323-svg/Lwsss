'use strict';
/**
 * ⚡ handlers/group_super2.js — «المستوى التالي» من المزايا الخارقة (بادئة gsy_)
 * 📅 حضور يومي + سلاسل ومكافآت   🤝 نظام السمعة   💰 صناديق حظ عشوائية في القروب
 * 🏅 ألقاب المستويات + بطاقة غنية   💎 مكافآت عملات (البنك) عند الترقية   🏆 أبطال الأسبوع (نشر تلقائي)
 * يعتمد على group_super (gsx_xp) ويستعمل جدول البنك pro_bank_accounts إن وُجد.
 */
const { get, all, run } = require('../database/db');
const roles = require('./group_roles');
const logger = require('../utils/logger');
const { build: kbBuild, btn: B } = require('../utils/keyboard');
const { eos } = require('../utils/helpers');
const gdb = () => require('../database/group_pro_db');

const H = { parse_mode: 'HTML', disable_web_page_preview: true };
const esc = (t) => String(t == null ? '' : t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const num = (x) => parseInt(x?.c ?? x ?? 0) || 0;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const bar = (p, n = 10) => { p = Math.max(0, Math.min(1, p || 0)); const f = Math.round(p * n); return '▰'.repeat(f) + '▱'.repeat(n - f); };
const mention = (id, name) => `<a href="tg://user?id=${id}">${esc(name || id)}</a>`;
const nmOf = (u) => [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || String(u.id);
const nav = (chatId, back) => [...(back ? [B('◀️ رجوع', back)] : []), B('🏠 الرئيسية', 'gah_home_' + chatId)];
const lvlOf = (xp) => Math.floor(Math.sqrt(Math.max(0, Number(xp) || 0) / 40));
const needFor = (l) => 40 * l * l;
const TITLES = [[0, 'مبتدئ 🌱'], [3, 'نشيط ⚡'], [6, 'متفاعل 🔥'], [10, 'محترف 💎'], [15, 'خبير 👑'], [20, 'أسطورة 🐉']];
const titleOf = (l) => TITLES.filter(t => l >= t[0]).pop()[1];
function algNow(d) {
  const o = {}; new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Algiers', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short' }).formatToParts(d || new Date()).forEach(x => { o[x.type] = x.value; });
  return { day: `${o.year}-${o.month}-${o.day}`, hour: (+o.hour) % 24, dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(o.weekday) };
}
const dayShift = (n) => algNow(new Date(Date.now() - n * 86400000)).day;
function weekKey(day) { const d = new Date(day + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 1) % 7)); return d.toISOString().slice(0, 10); }
function autoDelete(T, chatId, mid, ms) { setTimeout(() => T.deleteMessage(chatId, mid).catch(() => {}), ms); }

// ───────────── التخزين ─────────────
let _ready = null;
const ensure = () => _ready || (_ready = (async () => {
  await run('CREATE TABLE IF NOT EXISTS gsy_cfg(chat_id BIGINT PRIMARY KEY, att_on BOOLEAN DEFAULT false, rep_on BOOLEAN DEFAULT false, drop_mode INT DEFAULT 0, coins INT DEFAULT 0, wk_on BOOLEAN DEFAULT false, wk_hour INT DEFAULT 20, last_wk TEXT, updated_at TIMESTAMPTZ DEFAULT NOW())');
  await run('CREATE TABLE IF NOT EXISTS gsy_att(chat_id BIGINT NOT NULL, user_id BIGINT NOT NULL, last_day TEXT, streak INT DEFAULT 0, best INT DEFAULT 0, total INT DEFAULT 0, name TEXT, PRIMARY KEY(chat_id,user_id))');
  await run('CREATE TABLE IF NOT EXISTS gsy_rep(chat_id BIGINT NOT NULL, user_id BIGINT NOT NULL, rep INT DEFAULT 0, name TEXT, PRIMARY KEY(chat_id,user_id))');
  await run('CREATE TABLE IF NOT EXISTS gsy_wk(chat_id BIGINT NOT NULL, week TEXT NOT NULL, user_id BIGINT NOT NULL, xp BIGINT DEFAULT 0, name TEXT, PRIMARY KEY(chat_id,week,user_id))');
  await run("CREATE TABLE IF NOT EXISTS gsy_drops(id SERIAL PRIMARY KEY, chat_id BIGINT NOT NULL, msg_id BIGINT, prize_xp INT DEFAULT 0, prize_coins INT DEFAULT 0, status TEXT DEFAULT 'open', winner BIGINT, expires_at TIMESTAMPTZ NOT NULL)");
})().catch(e => { _ready = null; throw e; }));
const DEF = { att_on: false, rep_on: false, drop_mode: 0, coins: 0, wk_on: false, wk_hour: 20, last_wk: null };
const cc = new Map();
async function getCfg(chatId, fresh) {
  const k = String(chatId), c = cc.get(k);
  if (!fresh && c && Date.now() - c.t < 30000) return c.v;
  await ensure().catch(() => {});
  const v = (await get('SELECT * FROM gsy_cfg WHERE chat_id=$1', [chatId]).catch(() => null)) || { chat_id: chatId, ...DEF };
  cc.set(k, { t: Date.now(), v });
  return v;
}
async function setCfg(chatId, f) {
  await ensure();
  const ks = Object.keys(f);
  await run(`INSERT INTO gsy_cfg(chat_id,${ks.join(',')}) VALUES($1,${ks.map((_, i) => '$' + (i + 2)).join(',')}) ON CONFLICT(chat_id) DO UPDATE SET ${ks.map((k, i) => k + '=$' + (i + 2)).join(',')}, updated_at=NOW()`, [chatId, ...ks.map(k => f[k])]);
  cc.delete(String(chatId));
}
const xpc = new Map();
async function xpOn(chatId) {
  const c = xpc.get(chatId);
  if (c && Date.now() - c.t < 30000) return c.v;
  const r = await get('SELECT xp_on FROM gsx_cfg WHERE chat_id=$1', [chatId]).catch(() => null);
  xpc.set(chatId, { t: Date.now(), v: !!(r && r.xp_on) });
  return !!(r && r.xp_on);
}
async function allowed(ctx, chatId, perm) {
  if (ctx.isOwner) return true;
  try { const m = await ctx.telegram.getChatMember(chatId, ctx.from.id); if (['administrator', 'creator'].includes(m?.status)) return true; } catch (_) {}
  return roles.hasPerm(ctx, chatId, ctx.from.id, perm);
}
const deny = (ctx, msg) => ctx.answerCbQuery(msg || '🚫 لا تملك هذه الصلاحية', { show_alert: true }).catch(() => {});
const log = (ctx, chatId, d) => { try { gdb().addLog(chatId, 'settings', ctx.from.id, ctx.from.first_name || '', null, '', d).catch(() => {}); } catch (_) {} };
const credit = (uid, n) => (n > 0 ? run('INSERT INTO pro_bank_accounts(user_id, balance) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET balance = pro_bank_accounts.balance + $2', [uid, n]).catch(() => {}) : Promise.resolve());

// ───────────── الخبرة والترقية والمكافآت ─────────────
async function afterXp(T, chatId, u, add, newXp, name, announce) {
  const wk = weekKey(algNow().day);
  await run('INSERT INTO gsy_wk(chat_id,week,user_id,xp,name) VALUES($1,$2,$3,$4,$5) ON CONFLICT(chat_id,week,user_id) DO UPDATE SET xp=gsy_wk.xp+$4, name=$5', [chatId, wk, u.id, add, name]).catch(() => {});
  const l1 = lvlOf(newXp), l0 = lvlOf(newXp - add);
  if (l1 <= l0) return;
  const cfg = await getCfg(chatId), coins = cfg.coins * (l1 - l0);
  if (coins > 0) { await credit(u.id, coins); T.sendMessage(u.id, `💰 حصلتَ على ${coins} عملة لوصولك إلى المستوى ${l1}!`).catch(() => {}); }
  if (announce) {
    const nt = titleOf(l1) !== titleOf(l0) ? `\n🏅 لقب جديد: <b>${titleOf(l1)}</b>` : '';
    const m = await T.sendMessage(chatId, `🎉 مبروك ${mention(u.id, name)}! وصلتَ إلى المستوى <b>${l1}</b> ⭐${nt}${coins > 0 ? `\n💰 +${coins} عملة` : ''}`, { parse_mode: 'HTML' }).catch(() => null);
    if (m) autoDelete(T, chatId, m.message_id, 30000);
  }
}
async function addXp(T, chatId, u, add, announce) {
  const name = nmOf(u);
  const r = await get('INSERT INTO gsx_xp(chat_id,user_id,xp,msgs,name) VALUES($1,$2,$3,0,$4) ON CONFLICT(chat_id,user_id) DO UPDATE SET xp=gsx_xp.xp+$3, name=$4 RETURNING xp', [chatId, u.id, add, name]).catch(() => null);
  if (r) await afterXp(T, chatId, u, add, Number(r.xp), name, announce);
  return r ? Number(r.xp) : null;
}
// يُستدعى من group_super عند كل XP يُمنح بالرسائل
function onXp(ctx, u, add, name, newXp) { return afterXp(ctx.telegram, ctx.chat.id, u, add, newXp, name || nmOf(u), false); }

// ───────────── 📅 الحضور ─────────────
async function attend(ctx) {
  const chatId = ctx.chat.id, u = ctx.message.from, name = nmOf(u), t = algNow().day;
  const r = await get('SELECT * FROM gsy_att WHERE chat_id=$1 AND user_id=$2', [chatId, u.id]).catch(() => null);
  let text;
  if (r && r.last_day === t) text = `✅ ${mention(u.id, name)} سجّلتَ حضورك اليوم مسبقاً — 🔥 سلسلتك: <b>${r.streak}</b> يوم. عُد غداً!`;
  else {
    const streak = r && r.last_day === dayShift(1) ? r.streak + 1 : 1, best = Math.max(streak, r ? r.best : 0);
    await run('INSERT INTO gsy_att(chat_id,user_id,last_day,streak,best,total,name) VALUES($1,$2,$3,$4,$5,1,$6) ON CONFLICT(chat_id,user_id) DO UPDATE SET last_day=$3, streak=$4, best=$5, total=gsy_att.total+1, name=$6', [chatId, u.id, t, streak, best, name]);
    const bonus = streak === 30 ? 500 : streak === 7 ? 100 : 0, xp = 20 + Math.min(streak, 10) * 5 + bonus;
    await addXp(ctx.telegram, chatId, u, xp, true);
    text = `✅ ${mention(u.id, name)} تم تسجيل حضورك!\n🔥 سلسلة: <b>${streak}</b> يوم${best > streak ? ` (أفضل: ${best})` : ''}\n✨ +<b>${xp}</b> XP${bonus ? ` (🎁 مكافأة السلسلة +${bonus})` : ''}`;
  }
  const x = await ctx.reply(text, { parse_mode: 'HTML' }).catch(() => null);
  if (x) autoDelete(ctx.telegram, chatId, x.message_id, 120000);
}
async function attBoard(chatId) {
  const rows = await all('SELECT user_id, name, streak, total FROM gsy_att WHERE chat_id=$1 ORDER BY streak DESC, total DESC LIMIT 10', [chatId]).catch(() => []);
  if (!rows.length) return '📅 <b>لوحة الحضور</b>\nلا بيانات بعد — اكتبوا <code>حضور</code>!';
  return '📅 <b>لوحة الحضور</b>\n━━━━━━━━━━━━━━━━━━\n' + rows.map((r, i) => `${['🥇', '🥈', '🥉'][i] || (i + 1) + '.'} ${mention(r.user_id, r.name)} — 🔥<b>${r.streak}</b> · ${r.total} يوم`).join('\n');
}

// ───────────── 🤝 السمعة ─────────────
const REP_RE = /^(\+|\+1|👍|شكرا|شكراً|مشكور|مشكورة|يعطيك الصحة|جزاك الله خيرا|جزاك الله خيراً)$/;
const repDay = new Map(), repPair = new Map();
async function giveRep(ctx) {
  const m = ctx.message, chatId = ctx.chat.id, g = m.from, t = m.reply_to_message && m.reply_to_message.from;
  if (!t || t.is_bot || t.id === g.id) return false;
  const now = Date.now(), dk = chatId + ':' + g.id + ':' + algNow().day, pk = chatId + ':' + g.id + ':' + t.id;
  if ((repDay.get(dk) || 0) >= 5 || now - (repPair.get(pk) || 0) < 6 * 3600000) return true;
  repDay.set(dk, (repDay.get(dk) || 0) + 1); repPair.set(pk, now);
  const r = await get('INSERT INTO gsy_rep(chat_id,user_id,rep,name) VALUES($1,$2,1,$3) ON CONFLICT(chat_id,user_id) DO UPDATE SET rep=gsy_rep.rep+1, name=$3 RETURNING rep', [chatId, t.id, nmOf(t)]).catch(() => null);
  if (r) { const x = await ctx.reply(`🤝 +1 سمعة لـ ${mention(t.id, nmOf(t))} — المجموع: <b>${r.rep}</b>`, { parse_mode: 'HTML' }).catch(() => null); if (x) autoDelete(ctx.telegram, chatId, x.message_id, 20000); }
  return true;
}
async function repBoard(chatId) {
  const rows = await all('SELECT user_id, name, rep FROM gsy_rep WHERE chat_id=$1 ORDER BY rep DESC LIMIT 10', [chatId]).catch(() => []);
  if (!rows.length) return '🤝 <b>أفضل السمعة</b>\nلا بيانات بعد — ردّوا بـ <code>+</code> أو <code>شكراً</code> على من ساعدكم.';
  return '🤝 <b>أفضل السمعة</b>\n━━━━━━━━━━━━━━━━━━\n' + rows.map((r, i) => `${['🥇', '🥈', '🥉'][i] || (i + 1) + '.'} ${mention(r.user_id, r.name)} — <b>${r.rep}</b>`).join('\n');
}

// ───────────── 🏅 البطاقة الغنية ─────────────
async function richCard(chatId, u) {
  const name = nmOf(u), wk = weekKey(algNow().day);
  const [r, att, rep, w] = await Promise.all([
    get('SELECT xp, msgs FROM gsx_xp WHERE chat_id=$1 AND user_id=$2', [chatId, u.id]).catch(() => null),
    get('SELECT streak, total FROM gsy_att WHERE chat_id=$1 AND user_id=$2', [chatId, u.id]).catch(() => null),
    get('SELECT rep FROM gsy_rep WHERE chat_id=$1 AND user_id=$2', [chatId, u.id]).catch(() => null),
    get('SELECT xp FROM gsy_wk WHERE chat_id=$1 AND week=$2 AND user_id=$3', [chatId, wk, u.id]).catch(() => null),
  ]);
  if (!r) return `🏆 <b>${esc(name)}</b>\nلا نقاط بعد — تفاعل في القروب أو اكتب <code>حضور</code> لتبدأ!`;
  const xp = Number(r.xp), l = lvlOf(xp), a = needFor(l), b = needFor(l + 1);
  const [rk, tot, wr] = await Promise.all([
    get('SELECT COUNT(*)+1 AS c FROM gsx_xp WHERE chat_id=$1 AND xp > $2', [chatId, xp]).catch(() => null),
    get('SELECT COUNT(*) AS c FROM gsx_xp WHERE chat_id=$1', [chatId]).catch(() => null),
    w ? get('SELECT COUNT(*)+1 AS c FROM gsy_wk WHERE chat_id=$1 AND week=$2 AND xp > $3', [chatId, wk, w.xp]).catch(() => null) : Promise.resolve(null),
  ]);
  return `🏆 <b>بطاقة ${esc(name)}</b>\n━━━━━━━━━━━━━━━━━━\n🏅 اللقب: <b>${titleOf(l)}</b>\n⭐ المستوى <b>${l}</b> · ✨ XP <b>${xp}</b> / ${b}\n${bar((xp - a) / (b - a))}\n🥇 الترتيب العام: <b>#${num(rk)}</b> من ${num(tot)}${w ? ` · 📆 هذا الأسبوع: <b>${w.xp}</b> XP (#${num(wr)})` : ''}\n🔥 سلسلة الحضور: <b>${att ? att.streak : 0}</b> يوم · 🤝 السمعة: <b>${rep ? rep.rep : 0}</b>\n💬 رسائل محتسبة: <b>${r.msgs}</b>`;
}

// ───────────── 💰 صناديق الحظ ─────────────
const dst = new Map();
const RANGE = { 1: [150, 300], 2: [60, 150], 3: [30, 70] };
const nextTh = (mode) => { const [a, b] = RANGE[mode] || RANGE[2]; return a + Math.floor(Math.random() * (b - a + 1)); };
async function dropTick(ctx, cfg) {
  const id = ctx.chat.id; let s = dst.get(id);
  if (!s) dst.set(id, (s = { n: 0, next: nextTh(cfg.drop_mode), last: 0 }));
  if (++s.n < s.next || Date.now() - s.last < 600000) return;
  s.n = 0; s.next = nextTh(cfg.drop_mode); s.last = Date.now();
  const xp = 30 + Math.floor(Math.random() * 121), coins = cfg.coins > 0 ? cfg.coins * 2 : 0;
  const d = await get("INSERT INTO gsy_drops(chat_id,prize_xp,prize_coins,expires_at) VALUES($1,$2,$3,NOW() + INTERVAL '2 minutes') RETURNING *", [id, xp, coins]).catch(() => null);
  if (!d) return;
  const msg = await ctx.telegram.sendMessage(id, `🎁 <b>صندوق حظ ظهر!</b>\nأول من يضغط يربح <b>${xp} XP</b>${coins ? ` و<b>${coins} عملة</b> 💰` : ''}\n⏳ يختفي بعد دقيقتين`, { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: '🎁 افتح الصندوق!', callback_data: `gsy_dr_${d.id}_${id}` }]] } }).catch(() => null);
  if (msg) await run('UPDATE gsy_drops SET msg_id=$1 WHERE id=$2', [msg.message_id, d.id]).catch(() => {});
}
async function claimDrop(ctx, id) {
  const u = ctx.from; if (!u || u.is_bot) return ctx.answerCbQuery().catch(() => {});
  const g = await get("UPDATE gsy_drops SET status='claimed', winner=$2 WHERE id=$1 AND status='open' AND expires_at > NOW() RETURNING *", [id, u.id]).catch(() => null);
  if (!g) return ctx.answerCbQuery('💨 سبقك أحدهم أو انتهى الصندوق', { show_alert: true }).catch(() => {});
  await ctx.answerCbQuery(`🎉 ربحتَ ${g.prize_xp} XP!`).catch(() => {});
  await addXp(ctx.telegram, g.chat_id, u, g.prize_xp, true); await credit(u.id, g.prize_coins);
  await ctx.telegram.editMessageText(g.chat_id, g.msg_id, undefined, `🎉 ${mention(u.id, nmOf(u))} فتح الصندوق وربح <b>${g.prize_xp} XP</b>${g.prize_coins ? ` و<b>${g.prize_coins} عملة</b> 💰` : ''}!`, { parse_mode: 'HTML', reply_markup: { inline_keyboard: [] } }).catch(() => {});
  autoDelete(ctx.telegram, g.chat_id, g.msg_id, 90000);
}
async function tickDrops(bot) {
  const rows = await all("SELECT * FROM gsy_drops WHERE status='open' AND expires_at <= NOW()").catch(() => []);
  for (const g of rows) { await run("UPDATE gsy_drops SET status='expired' WHERE id=$1", [g.id]).catch(() => {}); if (g.msg_id) { bot.telegram.editMessageText(g.chat_id, g.msg_id, undefined, '💨 اختفى الصندوق قبل أن يفتحه أحد!', { reply_markup: { inline_keyboard: [] } }).catch(() => {}); autoDelete(bot.telegram, g.chat_id, g.msg_id, 20000); } }
}

// ───────────── 🏆 أبطال الأسبوع ─────────────
async function weekTop(chatId, wk, lim) { return all('SELECT user_id, name, xp FROM gsy_wk WHERE chat_id=$1 AND week=$2 ORDER BY xp DESC LIMIT ' + (lim || 5), [chatId, wk]).catch(() => []); }
const weekText = (rows, final) => '🏆 <b>' + (final ? 'أبطال الأسبوع' : 'لوحة الأسبوع (مباشر)') + '</b>\n━━━━━━━━━━━━━━━━━━\n' + (rows.length ? rows.map((r, i) => `${['🥇', '🥈', '🥉'][i] || (i + 1) + '.'} ${mention(r.user_id, r.name)} — <b>${r.xp}</b> XP`).join('\n') : 'لا نشاط بعد هذا الأسبوع.');
async function postWeekly(T, chatId, wk, coins) {
  const rows = await weekTop(chatId, wk, 5);
  if (!rows.length) return false;
  const rw = [coins * 10, coins * 6, coins * 3];
  let t = weekText(rows, true);
  if (coins > 0) { t += '\n\n💰 مكافآت العملات: ' + rows.slice(0, 3).map((r, i) => `${['🥇', '🥈', '🥉'][i]} ${rw[i]}`).join(' · '); for (let i = 0; i < Math.min(3, rows.length); i++) await credit(rows[i].user_id, rw[i]); }
  await T.sendMessage(chatId, t + '\n\nمبروك للجميع! 🎊', { parse_mode: 'HTML' }).catch(() => {});
  return true;
}
async function tickWeekly(bot, tOverride) {
  const rows = await all('SELECT * FROM gsy_cfg WHERE wk_on=true').catch(() => []);
  const t = tOverride || algNow();
  for (const r of rows) {
    const wk = weekKey(t.day);
    if (t.dow !== 5 || t.hour < r.wk_hour || r.last_wk === wk) continue;
    await setCfg(r.chat_id, { last_wk: wk }).catch(() => {});
    try { await postWeekly(bot.telegram, r.chat_id, wk, r.coins); } catch (e) { logger.error('[GSY] weekly ' + r.chat_id + ': ' + e.message); }
  }
}

// ───────────── الوسيط + المؤقتات ─────────────
function middleware() {
  return async (ctx, next) => {
    try {
      const m = ctx.message, chat = ctx.chat;
      if (!m || !chat || (chat.type !== 'group' && chat.type !== 'supergroup')) return next();
      if (m.new_chat_members || m.left_chat_member || m.new_chat_title || m.new_chat_photo || m.delete_chat_photo || m.pinned_message || !m.from || m.from.is_bot || m.sender_chat) return next();
      const cfg = await getCfg(chat.id), tt = (m.text || '').trim(), T = ctx.telegram;
      const say = async (txt, ms) => { const x = await ctx.reply(txt, { parse_mode: 'HTML' }).catch(() => null); if (x) autoDelete(T, chat.id, x.message_id, ms || 90000); };
      if (m.text) {
        if (cfg.att_on) {
          if (/^(حضور|تسجيل حضور)$/.test(tt)) { await attend(ctx); return; }
          if (/^سلسلتي$/.test(tt)) { const r = await get('SELECT streak, best, total FROM gsy_att WHERE chat_id=$1 AND user_id=$2', [chat.id, m.from.id]).catch(() => null); await say(r ? `🔥 ${mention(m.from.id, nmOf(m.from))}\nسلسلتك: <b>${r.streak}</b> يوم · أفضل سلسلة: <b>${r.best}</b> · مجموع الحضور: <b>${r.total}</b>` : 'لم تسجّل حضوراً بعد — اكتب <code>حضور</code>!'); return; }
          if (/^لوحة الحضور$/.test(tt)) { await say(await attBoard(chat.id)); return; }
        }
        if (cfg.rep_on) {
          if (m.reply_to_message && REP_RE.test(tt)) { if (await giveRep(ctx)) return; }
          else if (/^سمعتي$/.test(tt)) { const r = await get('SELECT rep FROM gsy_rep WHERE chat_id=$1 AND user_id=$2', [chat.id, m.from.id]).catch(() => null); await say(`🤝 ${mention(m.from.id, nmOf(m.from))} — سمعتك: <b>${r ? r.rep : 0}</b>`, 60000); return; }
          else if (/^أفضل السمعة$/.test(tt)) { await say(await repBoard(chat.id)); return; }
        }
        if ((/^(مستواي|رتبتي)$/.test(tt) || (/^مستواه$/.test(tt) && m.reply_to_message && m.reply_to_message.from && !m.reply_to_message.from.is_bot)) && await xpOn(chat.id)) {
          const target = /^مستواه$/.test(tt) ? m.reply_to_message.from : m.from;
          await say(await richCard(chat.id, target), 60000); return;
        }
      }
      if (cfg.drop_mode > 0 && !tt.startsWith('/')) dropTick(ctx, cfg).catch(() => {});
    } catch (e) { logger.error('[GSY] mw: ' + e.message); }
    return next();
  };
}
let _tm = null;
function init(bot) {
  ensure().catch(() => {});
  if (_tm || !bot) return;
  const t1 = setInterval(() => { tickDrops(bot).catch(() => {}); }, 20000);
  const t2 = setInterval(() => { tickWeekly(bot).catch(() => {}); }, 60000);
  const t3 = setInterval(() => { const dk = dayShift(1); for (const k of [...repDay.keys()]) if (!k.endsWith(':' + algNow().day) && !k.endsWith(':' + dk)) repDay.delete(k); const lim = Date.now() - 7 * 3600000; for (const [k, v] of repPair) if (v < lim) repPair.delete(k); }, 600000);
  _tm = [t1, t2, t3]; _tm.forEach(x => x.unref && x.unref());
}

// ───────────── الشاشات ─────────────
const DROP_LBL = ['إيقاف', 'نادر', 'متوسط', 'كثير'], COINS = [0, 10, 25, 50, 100], HOURS = [18, 20, 22];
async function showHome(ctx, chatId) {
  const c = await getCfg(chatId, true), on = (v) => (v ? '✅' : '⬜');
  const t = '⚡ <b>مزايا المستوى التالي</b>\n━━━━━━━━━━━━━━━━━━\n'
    + `📅 الحضور اليومي والسلاسل: ${on(c.att_on)} <i>(أمر: حضور)</i>\n`
    + `🤝 نظام السمعة: ${on(c.rep_on)} <i>(ردّ بـ + أو شكراً)</i>\n`
    + `💰 صناديق الحظ: <b>${DROP_LBL[c.drop_mode] || 'إيقاف'}</b>\n`
    + `💎 مكافأة العملات: <b>${c.coins || 'بلا'}</b> لكل ترقية <i>(وتُضرب في الصناديق والأبطال)</i>\n`
    + `🏆 أبطال الأسبوع: ${on(c.wk_on)} (الجمعة ${c.wk_hour}:00)\n\n<i>بطاقة المستوى تعرض الآن اللقب والحضور والسمعة والترتيب الأسبوعي.</i>`;
  return eos(ctx, t, { ...H, ...kbBuild([
    [B(on(c.att_on) + ' 📅 الحضور', 'gsy_att_' + chatId), B(on(c.rep_on) + ' 🤝 السمعة', 'gsy_rep_' + chatId)],
    [B('💰 الصناديق: ' + (DROP_LBL[c.drop_mode] || 'إيقاف'), 'gsy_drop_' + chatId), B('💎 العملات: ' + (c.coins || 'بلا'), 'gsy_coins_' + chatId)],
    [B(on(c.wk_on) + ' 🏆 أبطال الأسبوع', 'gsy_wk_' + chatId), B('🕗 النشر: ' + c.wk_hour + ':00', 'gsy_wkh_' + chatId)],
    [B('👀 لوحة الأسبوع', 'gsy_wkv_' + chatId), B('📣 انشر الأبطال الآن', 'gsy_wkn_' + chatId)],
    [B('📅 لوحة الحضور', 'gsy_atb_' + chatId), B('🤝 أفضل السمعة', 'gsy_rpb_' + chatId)],
    nav(chatId, 'gsx_home_' + chatId)]) });
}
const view = (ctx, chatId, text) => eos(ctx, text, { ...H, ...kbBuild([nav(chatId, 'gsy_home_' + chatId)]) });

// ───────────── الراوتر ─────────────
async function handleCallback(ctx, data) {
  const m = data.match(/^gsy_([a-z0-9]+)_(.+)$/);
  if (!m) return false;
  const kind = m[1], parts = m[2].split('_'), chatId = parts[parts.length - 1];
  if (kind === 'dr') return claimDrop(ctx, parts[0]);
  if (!/^-?\d+$/.test(chatId)) return false;
  if (!(await allowed(ctx, chatId, 'logs'))) return deny(ctx, '🚫 ليس لديك صلاحية إدارة هذا القروب');
  ctx.answerCbQuery().catch(() => {});
  const needLock = () => allowed(ctx, chatId, 'lock'), nextOf = (arr, cur) => arr[(arr.indexOf(cur) + 1) % arr.length];
  const c = await getCfg(chatId, true);
  switch (kind) {
    case 'home': return showHome(ctx, chatId);
    case 'att': if (!(await needLock())) return deny(ctx); await setCfg(chatId, { att_on: !c.att_on }); log(ctx, chatId, 'الحضور اليومي: ' + (!c.att_on ? 'تفعيل' : 'إيقاف')); return showHome(ctx, chatId);
    case 'rep': if (!(await needLock())) return deny(ctx); await setCfg(chatId, { rep_on: !c.rep_on }); log(ctx, chatId, 'نظام السمعة: ' + (!c.rep_on ? 'تفعيل' : 'إيقاف')); return showHome(ctx, chatId);
    case 'drop': if (!(await needLock())) return deny(ctx); await setCfg(chatId, { drop_mode: (c.drop_mode + 1) % 4 }); dst.delete(Number(chatId)); log(ctx, chatId, 'صناديق الحظ: ' + DROP_LBL[(c.drop_mode + 1) % 4]); return showHome(ctx, chatId);
    case 'coins': if (!(await needLock())) return deny(ctx); await setCfg(chatId, { coins: nextOf(COINS, c.coins) }); return showHome(ctx, chatId);
    case 'wk': if (!(await needLock())) return deny(ctx); await setCfg(chatId, { wk_on: !c.wk_on }); log(ctx, chatId, 'أبطال الأسبوع: ' + (!c.wk_on ? 'تفعيل' : 'إيقاف')); return showHome(ctx, chatId);
    case 'wkh': if (!(await needLock())) return deny(ctx); await setCfg(chatId, { wk_hour: nextOf(HOURS, c.wk_hour) }); return showHome(ctx, chatId);
    case 'wkv': return view(ctx, chatId, weekText(await weekTop(chatId, weekKey(algNow().day), 5), false));
    case 'wkn': { if (!(await allowed(ctx, chatId, 'broadcast'))) return deny(ctx); const ok = await postWeekly(ctx.telegram, chatId, weekKey(algNow().day), c.coins); log(ctx, chatId, 'نشر أبطال الأسبوع يدوياً'); return view(ctx, chatId, ok ? '✅ نُشرت لوحة الأبطال في القروب.' : 'ℹ️ لا يوجد نشاط هذا الأسبوع بعد.'); }
    case 'atb': return view(ctx, chatId, await attBoard(chatId));
    case 'rpb': return view(ctx, chatId, await repBoard(chatId));
    default: return false;
  }
}

module.exports = { middleware, init, handleCallback, onXp, attend, giveRep, dropTick, tickDrops, tickWeekly, postWeekly, richCard, weekKey, titleOf, lvlOf, _dst: dst };
