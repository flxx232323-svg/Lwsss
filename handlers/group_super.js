'use strict';
/**
 * 🚀 handlers/group_super.js — «المزايا الخارقة» للقروب (بادئة gsx_)
 * 🏆 نظام المستويات والـXP (بطاقة مستوى + لوحة متصدرين + تهنئة)   🎁 سحوبات بجوائز (مشاركة بزر، فوز عشوائي عادل، إعادة سحب)
 * 🔎 مراقبة كلمات (تنبيه فوري للمشرفين)   🧼 حذف تلقائي لرسائل الأعضاء/البوت بعد مدة
 */
const crypto = require('crypto');
const { get, all, run } = require('../database/db');
const roles = require('./group_roles');
const logger = require('../utils/logger');
const { build: kbBuild, btn: B } = require('../utils/keyboard');
const { eos } = require('../utils/helpers');
const { setState, delState } = require('../utils/stateManager');
const gdb = () => require('../database/group_pro_db');

const H = { parse_mode: 'HTML', disable_web_page_preview: true };
const esc = (t) => String(t == null ? '' : t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const num = (x) => parseInt(x?.c ?? x ?? 0) || 0;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const bar = (p, n = 10) => { p = Math.max(0, Math.min(1, p || 0)); const f = Math.round(p * n); return '▰'.repeat(f) + '▱'.repeat(n - f); };
const fdt = (d) => { try { return new Date(d).toLocaleString('en-GB', { timeZone: 'Africa/Algiers', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', ''); } catch (_) { return '—'; } };
const mention = (id, name) => `<a href="tg://user?id=${id}">${esc(name || id)}</a>`;
const nav = (chatId, back) => [...(back ? [B('◀️ رجوع', back)] : []), B('🏠 الرئيسية', 'gah_home_' + chatId)];

// ───────────── التخزين ─────────────
let _ready = null;
const ensure = () => _ready || (_ready = (async () => {
  await run('CREATE TABLE IF NOT EXISTS gsx_cfg(chat_id BIGINT PRIMARY KEY, xp_on BOOLEAN DEFAULT false, xp_per INT DEFAULT 10, xp_cd INT DEFAULT 60, xp_announce BOOLEAN DEFAULT true, watch_on BOOLEAN DEFAULT false, autodel_user INT DEFAULT 0, autodel_bot INT DEFAULT 0, updated_at TIMESTAMPTZ DEFAULT NOW())');
  await run('CREATE TABLE IF NOT EXISTS gsx_xp(chat_id BIGINT NOT NULL, user_id BIGINT NOT NULL, xp BIGINT DEFAULT 0, msgs INT DEFAULT 0, name TEXT, PRIMARY KEY(chat_id,user_id))');
  await run('CREATE TABLE IF NOT EXISTS gsx_words(id SERIAL PRIMARY KEY, chat_id BIGINT NOT NULL, word TEXT NOT NULL, UNIQUE(chat_id,word))');
  await run("CREATE TABLE IF NOT EXISTS gsx_gw(id SERIAL PRIMARY KEY, chat_id BIGINT NOT NULL, msg_id BIGINT, prize TEXT NOT NULL, winners INT DEFAULT 1, ends_at TIMESTAMPTZ NOT NULL, status TEXT DEFAULT 'open', win_ids TEXT DEFAULT '', by_id BIGINT, created_at TIMESTAMPTZ DEFAULT NOW())");
  await run('CREATE TABLE IF NOT EXISTS gsx_gw_e(gw_id INT NOT NULL, user_id BIGINT NOT NULL, name TEXT, PRIMARY KEY(gw_id,user_id))');
  await run('CREATE TABLE IF NOT EXISTS gsx_dq(id SERIAL PRIMARY KEY, chat_id BIGINT NOT NULL, msg_id BIGINT NOT NULL, del_at BIGINT NOT NULL)');
})().catch(e => { _ready = null; throw e; }));
const DEF = { xp_on: false, xp_per: 10, xp_cd: 60, xp_announce: true, watch_on: false, autodel_user: 0, autodel_bot: 0 };
const cfgCache = new Map();
async function getCfg(chatId, fresh) {
  const k = String(chatId), c = cfgCache.get(k);
  if (!fresh && c && Date.now() - c.t < 30000) return c.v;
  await ensure().catch(() => {});
  const v = (await get('SELECT * FROM gsx_cfg WHERE chat_id=$1', [chatId]).catch(() => null)) || { chat_id: chatId, ...DEF };
  cfgCache.set(k, { t: Date.now(), v });
  return v;
}
async function setCfg(chatId, f) {
  await ensure();
  const ks = Object.keys(f);
  await run(`INSERT INTO gsx_cfg(chat_id,${ks.join(',')}) VALUES($1,${ks.map((_, i) => '$' + (i + 2)).join(',')}) ON CONFLICT(chat_id) DO UPDATE SET ${ks.map((k, i) => k + '=$' + (i + 2)).join(',')}, updated_at=NOW()`, [chatId, ...ks.map(k => f[k])]);
  cfgCache.delete(String(chatId));
}
async function allowed(ctx, chatId, perm) {
  if (ctx.isOwner) return true;
  try { const m = await ctx.telegram.getChatMember(chatId, ctx.from.id); if (['administrator', 'creator'].includes(m?.status)) return true; } catch (_) {}
  return roles.hasPerm(ctx, chatId, ctx.from.id, perm);
}
const deny = (ctx, msg) => ctx.answerCbQuery(msg || '🚫 لا تملك هذه الصلاحية', { show_alert: true }).catch(() => {});
const log = (ctx, chatId, type, d) => { try { gdb().addLog(chatId, type, ctx.from.id, ctx.from.first_name || '', null, '', d).catch(() => {}); } catch (_) {} };
const admC = new Map(), admList = new Map();
async function isAdminCached(T, chatId, uid) {
  if (String(uid) === String(process.env.OWNER_ID || '')) return true;
  const k = chatId + ':' + uid, c = admC.get(k);
  if (c && Date.now() - c.t < 120000) return c.v;
  let v = false;
  try { const m = await T.getChatMember(chatId, uid); v = ['administrator', 'creator'].includes(m.status); } catch (_) {}
  admC.set(k, { t: Date.now(), v });
  return v;
}
async function adminIds(T, chatId) {
  const c = admList.get(chatId);
  if (c && Date.now() - c.t < 300000) return c.v;
  const v = (await T.getChatAdministrators(chatId).catch(() => [])).filter(a => !a.user.is_bot).map(a => a.user.id);
  admList.set(chatId, { t: Date.now(), v });
  return v;
}

// ───────────── 🏆 المستويات ─────────────
const xpLast = new Map();
const lvlOf = (xp) => Math.floor(Math.sqrt(Math.max(0, Number(xp) || 0) / 40));
const needFor = (l) => 40 * l * l;
function autoDelete(T, chatId, mid, ms) { setTimeout(() => T.deleteMessage(chatId, mid).catch(() => {}), ms); }
async function xpGain(ctx, cfg) {
  const u = ctx.message.from, k = ctx.chat.id + ':' + u.id, now = Date.now();
  if (now - (xpLast.get(k) || 0) < cfg.xp_cd * 1000) return;
  xpLast.set(k, now);
  const add = cfg.xp_per + Math.floor(Math.random() * (cfg.xp_per / 2 + 1));
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || String(u.id);
  const r = await get('INSERT INTO gsx_xp(chat_id,user_id,xp,msgs,name) VALUES($1,$2,$3,1,$4) ON CONFLICT(chat_id,user_id) DO UPDATE SET xp=gsx_xp.xp+$3, msgs=gsx_xp.msgs+1, name=$4 RETURNING xp', [ctx.chat.id, u.id, add, name]).catch(() => null);
  if (r) { try { require('./group_super2').onXp(ctx, u, add, name, Number(r.xp)); } catch (_) {} }
  if (!r || !cfg.xp_announce) return;
  const nx = Number(r.xp), l1 = lvlOf(nx);
  if (l1 > lvlOf(nx - add)) {
    const m = await ctx.telegram.sendMessage(ctx.chat.id, `🎉 مبروك ${mention(u.id, name)}! وصلتَ إلى المستوى <b>${l1}</b> ⭐`, { parse_mode: 'HTML' }).catch(() => null);
    if (m) autoDelete(ctx.telegram, ctx.chat.id, m.message_id, 25000);
  }
}
async function rankCard(chatId, u) {
  const r = await get('SELECT xp, msgs, name FROM gsx_xp WHERE chat_id=$1 AND user_id=$2', [chatId, u.id]).catch(() => null);
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || String(u.id);
  if (!r) return `🏆 <b>${esc(name)}</b>\nلا نقاط بعد — تفاعل في القروب لتبدأ!`;
  const xp = Number(r.xp), l = lvlOf(xp), a = needFor(l), b = needFor(l + 1);
  const [rk, tot] = await Promise.all([get('SELECT COUNT(*)+1 AS c FROM gsx_xp WHERE chat_id=$1 AND xp > $2', [chatId, xp]).catch(() => null), get('SELECT COUNT(*) AS c FROM gsx_xp WHERE chat_id=$1', [chatId]).catch(() => null)]);
  return `🏆 <b>بطاقة المستوى — ${esc(name)}</b>\n━━━━━━━━━━━━━━━━━━\n⭐ المستوى: <b>${l}</b>\n✨ XP: <b>${xp}</b> / ${b}\n${bar((xp - a) / (b - a))}\n🥇 الترتيب: <b>#${num(rk)}</b> من ${num(tot)}   💬 رسائل محتسبة: <b>${r.msgs}</b>`;
}
async function boardText(chatId) {
  const rows = await all('SELECT user_id, name, xp FROM gsx_xp WHERE chat_id=$1 ORDER BY xp DESC LIMIT 10', [chatId]).catch(() => []);
  if (!rows.length) return '🏆 <b>لوحة المستويات</b>\nلا بيانات بعد.';
  return '🏆 <b>لوحة المستويات</b>\n━━━━━━━━━━━━━━━━━━\n' + rows.map((r, i) => `${['🥇', '🥈', '🥉'][i] || (i + 1) + '.'} ${mention(r.user_id, r.name)} — ⭐<b>${lvlOf(r.xp)}</b> · ${r.xp} XP`).join('\n');
}

// ───────────── 🔎 مراقبة الكلمات ─────────────
const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/g, '');
const wcache = new Map(), wcool = new Map();
async function getWords(chatId, fresh) {
  const c = wcache.get(chatId);
  if (!fresh && c && Date.now() - c.t < 30000) return c.v;
  const v = (await all('SELECT id, word FROM gsx_words WHERE chat_id=$1 ORDER BY id', [chatId]).catch(() => [])).map(r => ({ id: r.id, word: r.word, n: norm(r.word) }));
  wcache.set(chatId, { t: Date.now(), v });
  return v;
}
async function watchCheck(ctx, txt) {
  const chat = ctx.chat, m = ctx.message, n = norm(txt);
  const hit = (await getWords(chat.id)).find(w => w.n && n.includes(w.n));
  if (!hit) return;
  const ck = chat.id + '|' + hit.n, now = Date.now();
  if (now - (wcool.get(ck) || 0) < 60000) return;
  wcool.set(ck, now);
  const link = String(chat.id).startsWith('-100') ? `\n🔗 https://t.me/c/${String(chat.id).slice(4)}/${m.message_id}` : '';
  const who = [m.from.first_name, m.from.last_name].filter(Boolean).join(' ') || m.from.username || m.from.id;
  const msg = `🔎 <b>كلمة مراقَبة:</b> «${esc(hit.word)}»\n👤 ${mention(m.from.id, who)} في <b>${esc(chat.title || '')}</b>\n💬 ${esc(String(txt).slice(0, 160))}${link}`;
  for (const id of await adminIds(ctx.telegram, chat.id)) { ctx.telegram.sendMessage(id, msg, { parse_mode: 'HTML', disable_web_page_preview: true }).catch(() => {}); await sleep(40); }
}

// ───────────── 🧼 الحذف التلقائي ─────────────
const qbuf = [];
const qEnq = (chatId, mid, at) => { qbuf.push([chatId, mid, at]); };
async function flushQ() {
  if (!qbuf.length) return;
  const items = qbuf.splice(0, qbuf.length);
  try { await ensure(); await run('INSERT INTO gsx_dq(chat_id,msg_id,del_at) SELECT * FROM UNNEST($1::bigint[],$2::bigint[],$3::bigint[])', [items.map(x => x[0]), items.map(x => x[1]), items.map(x => x[2])]); }
  catch (e) { qbuf.unshift(...items); logger.error('[GSX] flushQ: ' + e.message); }
}
async function sweep(bot) {
  await flushQ();
  const rows = await all('SELECT id, chat_id, msg_id FROM gsx_dq WHERE del_at <= $1 ORDER BY del_at LIMIT 500', [Date.now()]).catch(() => []);
  if (!rows.length) return;
  const by = new Map(); rows.forEach(r => { const a = by.get(r.chat_id) || []; a.push(Number(r.msg_id)); by.set(r.chat_id, a); });
  for (const [chat, ids] of by) for (let i = 0; i < ids.length; i += 100) { try { await bot.telegram.callApi('deleteMessages', { chat_id: chat, message_ids: ids.slice(i, i + 100) }); } catch (_) {} await sleep(40); }
  await run('DELETE FROM gsx_dq WHERE id = ANY($1::int[])', [rows.map(r => r.id)]).catch(() => {});
}
const SENDS = /^(sendMessage|sendPhoto|sendVideo|sendDocument|sendAudio|sendVoice|sendAnimation|sendSticker|sendMediaGroup|sendLocation|sendContact|sendDice)$/;
function track(method, payload, res) {
  if (!SENDS.test(method || '') || !res) return;
  const kb = payload && payload.reply_markup && payload.reply_markup.inline_keyboard;
  if (kb && JSON.stringify(kb).includes('gsx_gj_')) return;
  for (const r of (Array.isArray(res) ? res : [res])) {
    const cid = (r.chat && r.chat.id) || (payload && payload.chat_id);
    if (!(Number(cid) < 0) || !r.message_id) continue;
    const c = cfgCache.get(String(cid));
    if (c && c.v.autodel_bot > 0) qEnq(Number(cid), r.message_id, Date.now() + c.v.autodel_bot * 1000);
  }
}

// ───────────── 🎁 السحوبات ─────────────
const drafts = new Map(); const DURS = [10, 60, 360, 1440], WINS = [1, 2, 3, 5];
const draft = (u) => { let d = drafts.get(String(u)); if (!d) drafts.set(String(u), (d = { dur: 60, win: 1 })); return d; };
const durTxt = (m) => (m >= 1440 ? m / 1440 + ' يوم' : m >= 60 ? m / 60 + ' ساعة' : m + ' دقيقة');
const gwText = (g, n) => `🎁 <b>سحب على جائزة!</b>\n━━━━━━━━━━━━━━━━━━\n🏆 الجائزة: <b>${esc(g.prize)}</b>\n👥 عدد الفائزين: <b>${g.winners}</b>\n⏳ ينتهي: <b>${fdt(g.ends_at)}</b>\n🎟 المشاركون: <b>${n}</b>\n\nاضغط الزر للمشاركة 👇`;
const gwKb = (g, n) => ({ inline_keyboard: [[{ text: `🎟 شارك (${n})`, callback_data: `gsx_gj_${g.id}_${g.chat_id}` }]] });
const gwTimers = new Map();
function refreshGw(T, id) {
  if (gwTimers.has(id)) return;
  gwTimers.set(id, setTimeout(async () => {
    gwTimers.delete(id);
    try { const g = await get('SELECT * FROM gsx_gw WHERE id=$1', [id]); if (!g || g.status !== 'open') return; const n = num(await get('SELECT COUNT(*) AS c FROM gsx_gw_e WHERE gw_id=$1', [id])); await T.editMessageText(g.chat_id, g.msg_id, undefined, gwText(g, n), { parse_mode: 'HTML', reply_markup: gwKb(g, n) }); } catch (_) {}
  }, 3000));
}
async function joinGw(ctx, id) {
  const g = await get('SELECT * FROM gsx_gw WHERE id=$1', [id]).catch(() => null);
  if (!g || g.status !== 'open' || new Date(g.ends_at) <= new Date()) return ctx.answerCbQuery('⛔ انتهى هذا السحب', { show_alert: true }).catch(() => {});
  const u = ctx.from; if (!u || u.is_bot) return ctx.answerCbQuery().catch(() => {});
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || String(u.id);
  const r = await get('INSERT INTO gsx_gw_e(gw_id,user_id,name) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING user_id', [id, u.id, name]).catch(() => null);
  await ctx.answerCbQuery(r ? '🎟 تم تسجيلك في السحب! حظاً موفقاً' : '✅ أنت مسجّل مسبقاً').catch(() => {});
  if (r) refreshGw(ctx.telegram, id);
}
function pickWinners(entries, k, exclude) {
  let pool = entries.filter(e => !exclude.has(String(e.user_id)));
  if (pool.length < k) pool = entries.slice();
  const out = [];
  while (out.length < k && pool.length) out.push(pool.splice(crypto.randomInt(pool.length), 1)[0]);
  return out;
}
async function finishGw(T, g, reroll) {
  const entries = await all('SELECT user_id, name FROM gsx_gw_e WHERE gw_id=$1', [g.id]).catch(() => []);
  const prev = new Set(String(g.win_ids || '').split(',').filter(Boolean));
  const win = pickWinners(entries, Math.min(g.winners, entries.length), reroll ? prev : new Set());
  await run("UPDATE gsx_gw SET status='done', win_ids=$2 WHERE id=$1", [g.id, win.map(w => w.user_id).join(',')]).catch(() => {});
  const list = win.map((w, i) => `${i + 1}. ${mention(w.user_id, w.name)}`).join('\n');
  const t = win.length ? `${reroll ? '🔁 <b>إعادة سحب!</b>' : '🏁 <b>انتهى السحب!</b>'}\n🏆 الجائزة: <b>${esc(g.prize)}</b>\n\n🎉 الفائزون:\n${list}\n\nمبروك! تواصلوا مع الإدارة لاستلام الجائزة.` : `🏁 <b>انتهى السحب</b> — لا يوجد مشاركون في «${esc(g.prize)}».`;
  if (!reroll && g.msg_id) await T.editMessageText(g.chat_id, g.msg_id, undefined, `🏁 <b>انتهى السحب</b>\n🏆 الجائزة: <b>${esc(g.prize)}</b>\n🎟 المشاركون: <b>${entries.length}</b>`, { parse_mode: 'HTML', reply_markup: { inline_keyboard: [] } }).catch(() => {});
  await T.sendMessage(g.chat_id, t, { parse_mode: 'HTML', ...(g.msg_id ? { reply_to_message_id: g.msg_id, allow_sending_without_reply: true } : {}) }).catch(() => {});
  for (const w of win) { T.sendMessage(w.user_id, `🎉 مبروك! فزتَ بالجائزة «${g.prize}»`).catch(() => {}); await sleep(40); }
  return win;
}

// ───────────── الوسيط + المؤقتات ─────────────
function middleware() {
  return async (ctx, next) => {
    try {
      const m = ctx.message, chat = ctx.chat;
      if (!m || !chat || (chat.type !== 'group' && chat.type !== 'supergroup')) return next();
      const cfg = await getCfg(chat.id);
      if (!(cfg.xp_on || cfg.watch_on || cfg.autodel_user > 0)) return next();
      if (m.new_chat_members || m.left_chat_member || m.new_chat_title || m.new_chat_photo || m.delete_chat_photo || m.pinned_message || !m.from || m.from.is_bot || m.sender_chat) return next();
      const txt = m.text || m.caption || '', tt = txt.trim();
      if (cfg.xp_on && m.text) {
        if (/^(مستواي|رتبتي)$/.test(tt)) { const x = await ctx.reply(await rankCard(chat.id, m.from), { parse_mode: 'HTML' }).catch(() => null); if (x) autoDelete(ctx.telegram, chat.id, x.message_id, 60000); return; }
        if (/^مستواه$/.test(tt) && m.reply_to_message && m.reply_to_message.from && !m.reply_to_message.from.is_bot) { const x = await ctx.reply(await rankCard(chat.id, m.reply_to_message.from), { parse_mode: 'HTML' }).catch(() => null); if (x) autoDelete(ctx.telegram, chat.id, x.message_id, 60000); return; }
        if (/^لوحة المستويات$/.test(tt)) { const x = await ctx.reply(await boardText(chat.id), { parse_mode: 'HTML' }).catch(() => null); if (x) autoDelete(ctx.telegram, chat.id, x.message_id, 90000); return; }
      }
      const adm = (cfg.watch_on || cfg.autodel_user > 0) ? await isAdminCached(ctx.telegram, chat.id, m.from.id) : false;
      if (cfg.autodel_user > 0 && !adm) qEnq(chat.id, m.message_id, Date.now() + cfg.autodel_user * 60000);
      if (cfg.watch_on && tt && !adm) watchCheck(ctx, txt).catch(() => {});
      if (cfg.xp_on && tt.length >= 2 && !tt.startsWith('/')) xpGain(ctx, cfg).catch(() => {});
    } catch (e) { logger.error('[GSX] mw: ' + e.message); }
    return next();
  };
}
let _timers = null;
function init(bot) {
  ensure().catch(() => {});
  if (_timers || !bot) return;
  try { const { Telegram } = require('telegraf'); const o = Telegram.prototype.callApi; if (o && !o.__gsx) { const w = async function (method, payload, ...rest) { const res = await o.call(this, method, payload, ...rest); try { track(method, payload, res); } catch (_) {} return res; }; w.__gsx = true; Telegram.prototype.callApi = w; } } catch (e) { logger.error('[GSX] wrap: ' + e.message); }
  const t1 = setInterval(() => { sweep(bot).catch(() => {}); }, 20000);
  const t2 = setInterval(async () => {
    const due = await all("SELECT * FROM gsx_gw WHERE status='open' AND ends_at <= NOW()").catch(() => []);
    for (const g of due) { try { await finishGw(bot.telegram, g, false); } catch (e) { logger.error('[GSX] finish ' + g.id + ': ' + e.message); await run("UPDATE gsx_gw SET status='done' WHERE id=$1", [g.id]).catch(() => {}); } }
  }, 20000);
  const t3 = setInterval(() => { const lim = Date.now() - 600000; for (const [k, v] of xpLast) if (v < lim) xpLast.delete(k); for (const [k, v] of wcool) if (v < lim) wcool.delete(k); }, 300000);
  _timers = [t1, t2, t3]; _timers.forEach(x => x.unref && x.unref());
}

// ───────────── الشاشات ─────────────
async function showHome(ctx, chatId) {
  const [c, gw, wd] = await Promise.all([getCfg(chatId, true), get("SELECT COUNT(*) AS c FROM gsx_gw WHERE chat_id=$1 AND status='open'", [chatId]).catch(() => null), get('SELECT COUNT(*) AS c FROM gsx_words WHERE chat_id=$1', [chatId]).catch(() => null)]);
  const onoff = (v) => (v ? '✅' : '⬜');
  const t = '🚀 <b>مزايا خارقة</b>\n━━━━━━━━━━━━━━━━━━\n'
    + `🏆 المستويات: ${onoff(c.xp_on)}${c.xp_on ? ' (' + c.xp_per + ' XP كل ' + c.xp_cd + 'ث)' : ''}\n`
    + `🎁 سحوبات جارية: <b>${num(gw)}</b>\n`
    + `🔎 مراقبة الكلمات: ${onoff(c.watch_on)} (${num(wd)} كلمة)\n`
    + `🧼 حذف تلقائي: أعضاء ${c.autodel_user ? '✅ ' + c.autodel_user + ' د' : '⬜'} · بوت ${c.autodel_bot ? '✅ ' + c.autodel_bot + ' ث' : '⬜'}\n\nاختر ميزة:`;
  return eos(ctx, t, { ...H, ...kbBuild([[B('🏆 المستويات والـXP', 'gsx_xp_' + chatId), B('🎁 السحوبات', 'gsx_gw_' + chatId)], [B('🔎 مراقبة الكلمات', 'gsx_watch_' + chatId), B('🧼 الحذف التلقائي', 'gsx_ad_' + chatId)], [B('⚡ مزايا المستوى التالي', 'gsy_home_' + chatId)], nav(chatId, 'gpc_home_' + chatId)]) });
}
async function showXp(ctx, chatId) {
  const c = await getCfg(chatId, true), opt = (list, cur, key, fmt) => list.map(v => B((v === cur ? '✅ ' : '') + fmt(v), `gsx_${key}_${v}_${chatId}`));
  return eos(ctx, '🏆 <b>نظام المستويات</b>\n━━━━━━━━━━━━━━━━━━\nكل رسالة تمنح العضو نقاط خبرة (XP) فيرتقي بمستويات ويظهر في لوحة المتصدرين. الأعضاء يكتبون <code>مستواي</code> لبطاقتهم و<code>لوحة المستويات</code> للترتيب.\n\nالحالة: <b>' + (c.xp_on ? '✅ مفعّل' : '⬜ متوقف') + '</b>\nXP لكل رسالة: <b>' + c.xp_per + '</b> · فاصل الاحتساب: <b>' + c.xp_cd + ' ث</b>\nتهنئة الترقية: <b>' + (c.xp_announce ? 'نعم' : 'لا') + '</b>',
    { ...H, ...kbBuild([[B(c.xp_on ? '⏸ إيقاف' : '▶️ تفعيل', 'gsx_xpt_' + chatId)], opt([5, 10, 15, 20], c.xp_per, 'xppr', v => v + ' XP'), opt([30, 60, 120], c.xp_cd, 'xpcd', v => v + ' ث'), [B(c.xp_announce ? '🔔 تهنئة الترقية: نعم' : '🔕 تهنئة الترقية: لا', 'gsx_xpan_' + chatId)], [B('🏆 لوحة المتصدرين', 'gsx_xptop_' + chatId), B('♻️ تصفير', 'gsx_xpr_' + chatId)], nav(chatId, 'gsx_home_' + chatId)]) });
}
async function showWatch(ctx, chatId) {
  const [c, ws] = await Promise.all([getCfg(chatId, true), getWords(chatId, true)]);
  return eos(ctx, '🔎 <b>مراقبة الكلمات</b>\n━━━━━━━━━━━━━━━━━━\nعند ظهور إحدى الكلمات في رسالة عضو، يصل المشرفين تنبيه فوري في الخاص مع رابط الرسالة (بلا حذف).\n\nالحالة: <b>' + (c.watch_on ? '✅ مفعّلة' : '⬜ متوقفة') + '</b>\nالكلمات: ' + (ws.length ? ws.slice(0, 20).map(w => '«' + esc(w.word) + '»').join(' ') : 'لا توجد'),
    { ...H, ...kbBuild([[B(c.watch_on ? '⏸ إيقاف' : '▶️ تفعيل', 'gsx_wton_' + chatId), B('➕ إضافة كلمات', 'gsx_wadd_' + chatId)], ...ws.slice(0, 6).map(w => [B('🗑 ' + String(w.word).slice(0, 24), `gsx_wdel_${w.id}_${chatId}`)]), nav(chatId, 'gsx_home_' + chatId)]) });
}
async function showAd(ctx, chatId) {
  const c = await getCfg(chatId, true), opt = (list, cur, key, fmt) => list.map(v => B((v === cur ? '✅ ' : '') + fmt(v), `gsx_${key}_${v}_${chatId}`));
  return eos(ctx, '🧼 <b>الحذف التلقائي</b>\n━━━━━━━━━━━━━━━━━━\n👤 <b>رسائل الأعضاء العاديين</b> تُحذف بعد المدة (المشرفون مستثنون) — مفيد لقروبات الأخبار والفعاليات المؤقتة.\n🤖 <b>رسائل البوت</b> (الردود والتنبيهات) تُحذف بعد المدة لإبقاء القروب نظيفاً.\n\nيحتاج البوت صلاحية حذف الرسائل.\nالأعضاء: <b>' + (c.autodel_user ? c.autodel_user + ' دقيقة' : 'معطّل') + '</b> · البوت: <b>' + (c.autodel_bot ? c.autodel_bot + ' ثانية' : 'معطّل') + '</b>',
    { ...H, ...kbBuild([opt([0, 10, 60], c.autodel_user, 'adu', v => (v ? (v >= 60 ? v / 60 + 'س' : v + 'د') : 'أعضاء: إيقاف')), opt([180, 360, 1440], c.autodel_user, 'adu', v => (v >= 1440 ? v / 1440 + ' يوم' : v / 60 + 'س')), opt([0, 10, 30, 120], c.autodel_bot, 'adb', v => (v ? (v >= 60 ? v / 60 + ' د' : v + ' ث') : 'بوت: إيقاف')), nav(chatId, 'gsx_home_' + chatId)]) });
}
async function showGw(ctx, chatId) {
  const rows = await all('SELECT g.id, g.prize, g.status, g.ends_at, (SELECT COUNT(*) FROM gsx_gw_e e WHERE e.gw_id=g.id) AS n FROM gsx_gw g WHERE g.chat_id=$1 ORDER BY g.id DESC LIMIT 6', [chatId]).catch(() => []);
  const ic = { open: '🟢', done: '✅', cancel: '❌' };
  return eos(ctx, '🎁 <b>السحوبات</b>\n━━━━━━━━━━━━━━━━━━\n' + (rows.length ? 'آخر السحوبات — اضغط لإدارة أي سحب:' : 'لا توجد سحوبات بعد. أنشئ أول سحب!'),
    { ...H, ...kbBuild([[B('➕ سحب جديد', 'gsx_gwnew_' + chatId)], ...rows.map(r => [B(`${ic[r.status] || '•'} #${r.id} · ${String(r.prize).slice(0, 18)} · 🎟${num(r.n)}`, `gsx_gwv_${r.id}_${chatId}`)]), nav(chatId, 'gsx_home_' + chatId)]) });
}
async function showGwNew(ctx, chatId) {
  const d = draft(ctx.from.id);
  return eos(ctx, '🎁 <b>سحب جديد</b>\n━━━━━━━━━━━━━━━━━━\n⏱ المدة: <b>' + durTxt(d.dur) + '</b>\n🏆 عدد الفائزين: <b>' + d.win + '</b>\n\nاضبط الخيارات ثم اضغط «اكتب الجائزة» وأرسلها؛ سيُنشر السحب في القروب فوراً وتُسحَب النتيجة تلقائياً عند الانتهاء.',
    { ...H, ...kbBuild([[B('⏱ المدة: ' + durTxt(d.dur), 'gsx_gwd_' + chatId), B('🏆 الفائزون: ' + d.win, 'gsx_gww_' + chatId)], [B('✍️ اكتب الجائزة وانشر', 'gsx_gwp_' + chatId)], nav(chatId, 'gsx_gw_' + chatId)]) });
}
async function showGwView(ctx, chatId, id) {
  const [g, n] = await Promise.all([get('SELECT * FROM gsx_gw WHERE id=$1 AND chat_id=$2', [id, chatId]).catch(() => null), get('SELECT COUNT(*) AS c FROM gsx_gw_e WHERE gw_id=$1', [id]).catch(() => null)]);
  if (!g) return eos(ctx, 'ℹ️ السحب غير موجود.', { ...H, ...kbBuild([[B('◀️ رجوع', 'gsx_gw_' + chatId)]]) });
  let t = `🎁 <b>سحب #${g.id}</b>\n🏆 ${esc(g.prize)}\n👥 فائزون: <b>${g.winners}</b> · 🎟 مشاركون: <b>${num(n)}</b>\n⏳ ${g.status === 'open' ? 'ينتهي: ' + fdt(g.ends_at) : g.status === 'done' ? 'انتهى' : 'أُلغي'}`;
  if (g.status === 'done' && g.win_ids) { const ws = await all('SELECT user_id, name FROM gsx_gw_e WHERE gw_id=$1', [g.id]).catch(() => []); const set = new Set(g.win_ids.split(',')); t += '\n🎉 الفائزون: ' + ws.filter(w => set.has(String(w.user_id))).map(w => mention(w.user_id, w.name)).join('، '); }
  const rows = g.status === 'open' ? [[B('⏹ إنهاء الآن وسحب', `gsx_gwe_${g.id}_${chatId}`), B('❌ إلغاء السحب', `gsx_gwc_${g.id}_${chatId}`)]] : g.status === 'done' ? [[B('🔁 إعادة سحب', `gsx_gwr_${g.id}_${chatId}`)]] : [];
  return eos(ctx, t, { ...H, ...kbBuild([...rows, [B('◀️ رجوع', 'gsx_gw_' + chatId)]]) });
}

// ───────────── الراوتر ─────────────
async function handleCallback(ctx, data) {
  const m = data.match(/^gsx_([a-z0-9]+)_(.+)$/);
  if (!m) return false;
  const kind = m[1], parts = m[2].split('_'), chatId = parts[parts.length - 1];
  if (kind === 'gj') return joinGw(ctx, parts[0]);
  if (!/^-?\d+$/.test(chatId)) return false;
  if (!(await allowed(ctx, chatId, 'logs'))) return deny(ctx, '🚫 ليس لديك صلاحية إدارة هذا القروب');
  ctx.answerCbQuery().catch(() => {});
  const needLock = () => allowed(ctx, chatId, 'lock'), needBc = () => allowed(ctx, chatId, 'broadcast');
  const T = ctx.telegram;
  switch (kind) {
    case 'home': return showHome(ctx, chatId);
    case 'xp': return showXp(ctx, chatId);
    case 'xpt': { if (!(await needLock())) return deny(ctx); const c = await getCfg(chatId, true); await setCfg(chatId, { xp_on: !c.xp_on }); log(ctx, chatId, 'settings', 'المستويات: ' + (!c.xp_on ? 'تفعيل' : 'إيقاف')); return showXp(ctx, chatId); }
    case 'xppr': { if (!(await needLock())) return deny(ctx); await setCfg(chatId, { xp_per: [5, 10, 15, 20].includes(+parts[0]) ? +parts[0] : 10 }); return showXp(ctx, chatId); }
    case 'xpcd': { if (!(await needLock())) return deny(ctx); await setCfg(chatId, { xp_cd: [30, 60, 120].includes(+parts[0]) ? +parts[0] : 60 }); return showXp(ctx, chatId); }
    case 'xpan': { if (!(await needLock())) return deny(ctx); const c = await getCfg(chatId, true); await setCfg(chatId, { xp_announce: !c.xp_announce }); return showXp(ctx, chatId); }
    case 'xptop': return eos(ctx, await boardText(chatId), { ...H, ...kbBuild([nav(chatId, 'gsx_xp_' + chatId)]) });
    case 'xpr': if (!(await needLock())) return deny(ctx); return eos(ctx, '♻️ سيُصفَّر XP <b>كل</b> الأعضاء في هذا القروب. تأكيد؟', { ...H, ...kbBuild([[B('✅ نعم، صفّر', 'gsx_xprg_' + chatId)], [B('❌ إلغاء', 'gsx_xp_' + chatId)]]) });
    case 'xprg': if (!(await needLock())) return deny(ctx); await run('DELETE FROM gsx_xp WHERE chat_id=$1', [chatId]).catch(() => {}); log(ctx, chatId, 'settings', 'تصفير المستويات'); return showXp(ctx, chatId);
    case 'watch': return showWatch(ctx, chatId);
    case 'wton': { if (!(await needLock())) return deny(ctx); const c = await getCfg(chatId, true); await setCfg(chatId, { watch_on: !c.watch_on }); log(ctx, chatId, 'settings', 'مراقبة الكلمات: ' + (!c.watch_on ? 'تفعيل' : 'إيقاف')); return showWatch(ctx, chatId); }
    case 'wadd': if (!(await needLock())) return deny(ctx); await setState(ctx.from.id, { type: 'gsx_wadd', chatId }); return eos(ctx, '➕ أرسل الكلمات المراد مراقبتها (كلمة في كل سطر أو مفصولة بفاصلة).\n<i>/cancel للإلغاء</i>', { ...H, ...kbBuild([[B('❌ إلغاء', 'gsx_watch_' + chatId)]]) });
    case 'wdel': if (!(await needLock())) return deny(ctx); await run('DELETE FROM gsx_words WHERE id=$1 AND chat_id=$2', [parts[0], chatId]).catch(() => {}); wcache.delete(chatId); wcache.delete(Number(chatId)); return showWatch(ctx, chatId);
    case 'ad': return showAd(ctx, chatId);
    case 'adu': { if (!(await needLock())) return deny(ctx); await setCfg(chatId, { autodel_user: [0, 10, 60, 180, 360, 1440].includes(+parts[0]) ? +parts[0] : 0 }); log(ctx, chatId, 'settings', 'حذف رسائل الأعضاء: ' + parts[0] + 'د'); return showAd(ctx, chatId); }
    case 'adb': { if (!(await needLock())) return deny(ctx); await setCfg(chatId, { autodel_bot: [0, 10, 30, 120].includes(+parts[0]) ? +parts[0] : 0 }); log(ctx, chatId, 'settings', 'حذف رسائل البوت: ' + parts[0] + 'ث'); return showAd(ctx, chatId); }
    case 'gw': return showGw(ctx, chatId);
    case 'gwnew': return (await needBc()) ? showGwNew(ctx, chatId) : deny(ctx);
    case 'gwd': { const d = draft(ctx.from.id); d.dur = DURS[(DURS.indexOf(d.dur) + 1) % DURS.length]; return showGwNew(ctx, chatId); }
    case 'gww': { const d = draft(ctx.from.id); d.win = WINS[(WINS.indexOf(d.win) + 1) % WINS.length]; return showGwNew(ctx, chatId); }
    case 'gwp': if (!(await needBc())) return deny(ctx); await setState(ctx.from.id, { type: 'gsx_gwn', chatId }); return eos(ctx, '✍️ أرسل الآن <b>الجائزة</b> (نص قصير).\n<i>/cancel للإلغاء</i>', { ...H, ...kbBuild([[B('❌ إلغاء', 'gsx_gwnew_' + chatId)]]) });
    case 'gwv': return showGwView(ctx, chatId, parts[0]);
    case 'gwe': case 'gwr': {
      if (!(await needBc())) return deny(ctx);
      const g = await get('SELECT * FROM gsx_gw WHERE id=$1 AND chat_id=$2', [parts[0], chatId]).catch(() => null);
      if (!g || (kind === 'gwe' && g.status !== 'open') || (kind === 'gwr' && g.status !== 'done')) return deny(ctx, 'غير متاح');
      await finishGw(T, g, kind === 'gwr'); log(ctx, chatId, 'announce', (kind === 'gwr' ? 'إعادة سحب #' : 'إنهاء سحب #') + g.id);
      return showGwView(ctx, chatId, parts[0]);
    }
    case 'gwc': {
      if (!(await needBc())) return deny(ctx);
      const g = await get('SELECT * FROM gsx_gw WHERE id=$1 AND chat_id=$2', [parts[0], chatId]).catch(() => null);
      if (g && g.status === 'open') { await run("UPDATE gsx_gw SET status='cancel' WHERE id=$1", [g.id]).catch(() => {}); if (g.msg_id) T.editMessageText(chatId, g.msg_id, undefined, '❌ <b>أُلغي هذا السحب.</b>', { parse_mode: 'HTML', reply_markup: { inline_keyboard: [] } }).catch(() => {}); log(ctx, chatId, 'announce', 'إلغاء سحب #' + g.id); }
      return showGwView(ctx, chatId, parts[0]);
    }
    default: return false;
  }
}
async function handleText(ctx, txt, state) {
  const t = (txt || '').trim(), chatId = state.chatId;
  if (state.type === 'gsx_gwn') {
    await delState(ctx.from.id);
    if (t === '/cancel') return showGwNew(ctx, chatId);
    if (!(await allowed(ctx, chatId, 'broadcast'))) return ctx.reply('🚫 لا تملك هذه الصلاحية.').catch(() => {});
    if (!t) return ctx.reply('⚠️ أرسل نص الجائزة.').catch(() => {});
    const d = draft(ctx.from.id);
    const g = await get("INSERT INTO gsx_gw(chat_id,prize,winners,ends_at,by_id) VALUES($1,$2,$3,NOW() + ($4 * INTERVAL '1 minute'),$5) RETURNING *", [chatId, t.slice(0, 200), d.win, d.dur, ctx.from.id]).catch(() => null);
    if (!g) return ctx.reply('❌ تعذّر إنشاء السحب.').catch(() => {});
    try {
      const msg = await ctx.telegram.sendMessage(chatId, gwText(g, 0), { parse_mode: 'HTML', reply_markup: gwKb(g, 0) });
      await run('UPDATE gsx_gw SET msg_id=$1 WHERE id=$2', [msg.message_id, g.id]);
      log(ctx, chatId, 'announce', 'سحب جديد #' + g.id + ': ' + t.slice(0, 40));
      return ctx.reply('✅ نُشر السحب في القروب.', { ...H, ...kbBuild([[B('🎁 السحوبات', 'gsx_gw_' + chatId)], nav(chatId)]) }).catch(() => {});
    } catch (e) { await run("UPDATE gsx_gw SET status='cancel' WHERE id=$1", [g.id]).catch(() => {}); return ctx.reply('❌ تعذّر النشر في القروب: ' + String(e.description || e.message).slice(0, 120)).catch(() => {}); }
  }
  if (state.type === 'gsx_wadd') {
    await delState(ctx.from.id);
    if (t === '/cancel') return showWatch(ctx, chatId);
    if (!(await allowed(ctx, chatId, 'lock'))) return ctx.reply('🚫 لا تملك هذه الصلاحية.').catch(() => {});
    const words = [...new Set(t.split(/[\n,،]+/).map(w => w.trim()).filter(w => w && w.length <= 40))].slice(0, 30);
    for (const w of words) await run('INSERT INTO gsx_words(chat_id,word) VALUES($1,$2) ON CONFLICT DO NOTHING', [chatId, w]).catch(() => {});
    wcache.delete(chatId); wcache.delete(Number(chatId));
    return showWatch(ctx, chatId);
  }
  return false;
}

module.exports = { middleware, init, handleCallback, handleText, track, sweep, flushQ, finishGw, lvlOf, _cfg: cfgCache, _q: qbuf };
