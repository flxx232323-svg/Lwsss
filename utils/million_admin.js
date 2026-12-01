'use strict';
// ══════════════════════════════════════════════════════════════════════
//  📚 متصفّح أسئلة «من سيربح المليون» للأدمن
//  • قائمة بصفحات (6 أسئلة) مع تصفية بالصعوبة (الكل/سهل/متوسط/صعب) وعدّاد لكل مستوى
//  • بحث بنص السؤال أو الخيارات (يُحفَظ لكل أدمن 30 دقيقة ويجتمع مع التصفية)
//  • تفاصيل السؤال كاملاً (الإجابة الصحيحة، مرات الاستخدام، تاريخ الإضافة) وتغيير صعوبته بزر
//  • مؤشّر جاهزية: اللعبة تحتاج 5 أسئلة على الأقل لكل مستوى
//  يُستعمل من لوحة الألعاب (origin=g) ومن إدارة المليون في manage.js (origin=m).
//  الأزرار: mq_v_<o>_<diff>_<page> | mq_o_<o>_<id>_<diff>_<page> | mq_sd_<o>_<id>_<new>_<diff>_<page>
//           mq_search_<o> | mq_sc_<o>    (وكلها تمرّ على games_panel.handleCallback؛ للأدمن/المالك فقط)
//  الرسائل بـ HTML (آمن مع نصوص الأسئلة)؛ لا تعديل لأي بيانات إلا تغيير الصعوبة.
// ══════════════════════════════════════════════════════════════════════

const DIFFS = ['easy', 'medium', 'hard'];
const DIFF_LABEL = { easy: '🟢 سهل', medium: '🟡 متوسط', hard: '🔴 صعب' };
const DIFF_DOT = { easy: '🟢', medium: '🟡', hard: '🔴' };
const LETTERS = ['أ', 'ب', 'ج', 'د'];
const PAGE_SIZE = 6;
const MIN_PER_TIER = 5;
const TERM_MAX = 40;
const TERM_TTL_MS = 30 * 60 * 1000;
const ORIGINS = { g: 'gp_million_panel', m: 'mg_million_q' };
const COLS = 'id, text, option_a, option_b, option_c, option_d, correct, difficulty, used_count, created_at';

const h = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const chars = s => Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
const clip = (s, n) => { const a = chars(s); return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join(''); };
const escLike = s => String(s).replace(/[\\%_]/g, '\\$&');
const letterOf = c => LETTERS['abcd'.indexOf(String(c == null ? '' : c).toLowerCase().trim())] || '؟';
const fmtDate = d => { try { const x = new Date(d); return isNaN(x) ? '—' : x.toISOString().slice(0, 10); } catch (_) { return '—'; } };

// ───────────── طبقة SQL (تُستبدل في الاختبار بمخزن في الذاكرة) ─────────────
function sqlRepo(db) {
  const where = f => {
    const w = ['is_active=1'], p = [];
    if (f && DIFFS.includes(f.diff)) { p.push(f.diff); w.push('difficulty=$' + p.length); }
    if (f && f.term) {
      p.push('%' + escLike(f.term) + '%'); const n = '$' + p.length;
      w.push('(' + ['text', 'option_a', 'option_b', 'option_c', 'option_d'].map(c => c + " ILIKE " + n + " ESCAPE '\\'").join(' OR ') + ')');
    }
    return { sql: w.join(' AND '), p };
  };
  return {
    async stats() {
      const rows = await db.all('SELECT difficulty, COUNT(*)::int AS c FROM million_questions WHERE is_active=1 GROUP BY difficulty', []);
      const s = { easy: 0, medium: 0, hard: 0, other: 0, total: 0 };
      for (const r of rows) { const k = DIFFS.includes(r.difficulty) ? r.difficulty : 'other'; const c = Number(r.c) || 0; s[k] += c; s.total += c; }
      return s;
    },
    async count(f) { const w = where(f); const r = await db.get('SELECT COUNT(*)::int AS c FROM million_questions WHERE ' + w.sql, w.p); return Number(r && r.c) || 0; },
    async page(f, offset, limit) {
      const w = where(f), o = Math.max(0, Math.floor(Number(offset)) || 0), n = Math.floor(Number(limit)), l = n >= 1 ? Math.min(n, 100) : PAGE_SIZE;
      return db.all('SELECT ' + COLS + ' FROM million_questions WHERE ' + w.sql + ' ORDER BY id DESC LIMIT $' + (w.p.length + 1) + ' OFFSET $' + (w.p.length + 2), [...w.p, l, o]);
    },
    async byId(id) { return db.get('SELECT ' + COLS + ' FROM million_questions WHERE id=$1 AND is_active=1', [id]); },
    async setDifficulty(id, diff) { await db.run('UPDATE million_questions SET difficulty=$1 WHERE id=$2 AND is_active=1', [diff, id]); },
  };
}

function readiness(st) {
  if (!st.total) return '⚠️ لا توجد أسئلة بعد.';
  const miss = DIFFS.filter(d => st[d] < MIN_PER_TIER);
  return miss.length ? '⚠️ تنقص: ' + miss.map(d => DIFF_LABEL[d] + ' (' + st[d] + '/' + MIN_PER_TIER + ')').join('، ') : '✅ جاهزة للّعب (' + MIN_PER_TIER + '+ في كل مستوى)';
}

function createMillionAdmin(deps = {}) {
  const now = () => (deps.now ? deps.now() : Date.now());
  const log = deps.log || (() => {});
  let _repo = null;
  const repo = () => deps.repo || _repo || (_repo = sqlRepo(deps.db || require('../database/db')));
  const eos = (...a) => (deps.eos || require('../utils/helpers').eos)(...a);
  const state = () => deps.state || require('../utils/stateManager');
  const terms = new Map();   // uid -> { term, t }
  const uidOf = ctx => String(ctx.uid || (ctx.from && ctx.from.id));
  const isStaff = ctx => !!(ctx && (ctx.isOwner || ctx.isAdmin));
  const getTerm = uid => { const x = terms.get(uid); if (!x) return ''; if (now() - x.t > TERM_TTL_MS) { terms.delete(uid); return ''; } return x.term; };
  const answer = (ctx, t, alert) => { try { const r = ctx.answerCbQuery(t, alert ? { show_alert: true } : undefined); return r && r.catch ? r.catch(() => {}) : r; } catch (_) { return undefined; } };
  const deny = ctx => answer(ctx, '🚫', true);
  const btn = (text, data) => ({ text, callback_data: data });
  const send = (ctx, text, rows) => eos(ctx, text, { parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } });

  async function showList(ctx, o = {}) {
    if (!isStaff(ctx)) return deny(ctx);
    const origin = ORIGINS[o.origin] ? o.origin : 'g';
    const diff = o.diff === 'all' || DIFFS.includes(o.diff) ? o.diff : 'all';
    const uid = uidOf(ctx);
    if (o.reset) terms.delete(uid);
    const term = getTerm(uid), f = { diff, term };
    let st, total, rows, page, pages;
    try {
      const r = repo(); [st, total] = await Promise.all([r.stats(), r.count(f)]);
      pages = Math.max(1, Math.ceil(total / PAGE_SIZE)); page = Math.min(Math.max(0, parseInt(o.page, 10) || 0), pages - 1);
      rows = total ? await r.page(f, page * PAGE_SIZE, PAGE_SIZE) : [];
    } catch (e) { log('[MillionAdmin] list: ' + e.message); return answer(ctx, '⚠️ تعذّر قراءة الأسئلة', true); }
    answer(ctx);
    let text = '📚 <b>أسئلة المليون</b>\n' + readiness(st) + '\n';
    text += '🎚 المستوى: ' + (diff === 'all' ? 'الكل' : DIFF_LABEL[diff]) + (term ? '   🔎 «' + h(term) + '»' : '') + '\n📄 صفحة ' + (page + 1) + '/' + pages + ' — ' + total + ' سؤال\n\n';
    text += rows.length ? rows.map(q => '#' + q.id + ' ' + (DIFF_DOT[q.difficulty] || '⚪') + ' ' + h(clip(q.text, 55)) + '  ✅' + letterOf(q.correct)).join('\n') : '<i>لا توجد أسئلة مطابقة.</i>';
    const kb = [];
    for (let i = 0; i < rows.length; i += 3) kb.push(rows.slice(i, i + 3).map(q => btn('#' + q.id, ['mq_o', origin, q.id, diff, page].join('_'))));
    kb.push([['all', 'الكل (' + st.total + ')'], ['easy', '🟢 ' + st.easy], ['medium', '🟡 ' + st.medium], ['hard', '🔴 ' + st.hard]].map(([d, l]) => btn((d === diff ? '● ' : '') + l, ['mq_v', origin, d, 0].join('_'))));
    const nav = [];
    if (page > 0) nav.push(btn('◀️ السابق', ['mq_v', origin, diff, page - 1].join('_')));
    if (page + 1 < pages) nav.push(btn('التالي ▶️', ['mq_v', origin, diff, page + 1].join('_')));
    if (nav.length) kb.push(nav);
    kb.push(term ? [btn('🔎 بحث جديد', 'mq_search_' + origin), btn('✖️ مسح البحث', 'mq_sc_' + origin)] : [btn('🔎 بحث', 'mq_search_' + origin)]);
    kb.push([btn('◀️ رجوع', ORIGINS[origin])]);
    return send(ctx, text, kb);
  }

  async function showOne(ctx, o) {
    if (!isStaff(ctx)) return deny(ctx);
    const origin = ORIGINS[o.origin] ? o.origin : 'g';
    const diff = o.diff === 'all' || DIFFS.includes(o.diff) ? o.diff : 'all', page = Math.max(0, parseInt(o.page, 10) || 0);
    let q;
    try { q = await repo().byId(o.id); } catch (e) { log('[MillionAdmin] one: ' + e.message); return answer(ctx, '⚠️ تعذّر قراءة السؤال', true); }
    const back = btn('◀️ للقائمة', ['mq_v', origin, diff, page].join('_'));
    if (!q) { answer(ctx, '❌ السؤال غير موجود أو حُذف', true); return send(ctx, '❌ السؤال غير موجود أو حُذف.', [[back]]); }
    answer(ctx);
    const c = String(q.correct == null ? '' : q.correct).toLowerCase().trim();
    let text = '❓ <b>سؤال #' + q.id + '</b>\n' + h(q.text) + '\n\n';
    ['a', 'b', 'c', 'd'].forEach((l, i) => { text += LETTERS[i] + ') ' + h(q['option_' + l]) + (l === c ? '  ✅' : '') + '\n'; });
    text += '\n🎚 الصعوبة: ' + (DIFF_LABEL[q.difficulty] || '⚪ ' + h(q.difficulty)) + '\n📊 استُخدم: ' + (Number(q.used_count) || 0) + ' مرة\n🗓 أُضيف: ' + fmtDate(q.created_at);
    const sd = DIFFS.map(d => btn((q.difficulty === d ? '● ' : '') + DIFF_LABEL[d], ['mq_sd', origin, q.id, d, diff, page].join('_')));
    return send(ctx, text, [sd, [back]]);
  }

  // ───────────── موزّع الأزرار: يرجع true إن عالج الزر ─────────────
  const RE = {
    v: /^mq_v_([gm])_(all|easy|medium|hard)_(\d{1,4})$/,
    o: /^mq_o_([gm])_([1-9]\d{0,9})_(all|easy|medium|hard)_(\d{1,4})$/,
    sd: /^mq_sd_([gm])_([1-9]\d{0,9})_(easy|medium|hard)_(all|easy|medium|hard)_(\d{1,4})$/,
    search: /^mq_search_([gm])$/, sc: /^mq_sc_([gm])$/,
  };
  async function handleCallback(ctx, data) {
    let m;
    if ((m = RE.v.exec(data))) { await showList(ctx, { origin: m[1], diff: m[2], page: m[3] }); return true; }
    if ((m = RE.o.exec(data))) { await showOne(ctx, { origin: m[1], id: m[2], diff: m[3], page: m[4] }); return true; }
    if ((m = RE.sd.exec(data))) {
      if (!isStaff(ctx)) { deny(ctx); return true; }
      try { await repo().setDifficulty(m[2], m[3]); } catch (e) { log('[MillionAdmin] setDifficulty: ' + e.message); answer(ctx, '⚠️ تعذّر تغيير الصعوبة', true); return true; }
      await showOne(ctx, { origin: m[1], id: m[2], diff: m[4], page: m[5] }); answer(ctx, '✅ صارت ' + DIFF_LABEL[m[3]]); return true;
    }
    if ((m = RE.search.exec(data))) {
      if (!isStaff(ctx)) { deny(ctx); return true; }
      await state().setState(uidOf(ctx), { type: 'mq_step_search', origin: m[1] }); answer(ctx);
      await ctx.reply('🔎 اكتب كلمة أو جزءاً من السؤال أو الخيارات للبحث.\n(أو /cancel)').catch(() => {}); return true;
    }
    if ((m = RE.sc.exec(data))) {
      if (!isStaff(ctx)) { deny(ctx); return true; }
      terms.delete(uidOf(ctx)); await showList(ctx, { origin: m[1], diff: 'all', page: 0 }); return true;
    }
    return false;
  }
  // نص البحث بعد زر «🔎 بحث» (state: mq_step_search)
  async function handleSearchText(ctx, text, st) {
    if (!isStaff(ctx)) return false;
    const uid = uidOf(ctx);
    try { await state().delState(uid); } catch (_) { /* لا يمنع */ }
    const origin = ORIGINS[st && st.origin] ? st.origin : 'g';
    const raw = String(text == null ? '' : text).trim();
    const term = chars(raw).slice(0, TERM_MAX).join('');
    if (!term || term.startsWith('/')) { await ctx.reply('❌ أُلغي البحث.').catch(() => {}); return true; }
    terms.set(uid, { term, t: now() });
    await showList(ctx, { origin, diff: 'all', page: 0 }); return true;
  }

  return { showList, showOne, handleCallback, handleSearchText, _terms: terms, PAGE_SIZE };
}

module.exports = { createMillionAdmin, sqlRepo, readiness, DIFFS, DIFF_LABEL, PAGE_SIZE, MIN_PER_TIER, TERM_MAX, TERM_TTL_MS, ...createMillionAdmin({ log: m => { try { require('./logger').error(m); } catch (_) { console.error(m); } } }) };
