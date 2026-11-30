'use strict';
// 🎨 يحفظ تنسيق رسائل الترحيب (عريض/مائل/تسطير/اقتباس/سبويلر/روابط/إيموجي مخصص…) كما كتبه الأدمن.
// التخزين: HTML بعلامة بادئة. الرسائل بلا تنسيق تبقى كما هي (المسار القديم Markdown لا يتغير).
const MARK = '<!--rt-->';
const escHtml = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => escHtml(s).replace(/"/g, '&quot;');
const SIMPLE = {
  bold: ['<b>', '</b>'], italic: ['<i>', '</i>'], underline: ['<u>', '</u>'], strikethrough: ['<s>', '</s>'],
  spoiler: ['<tg-spoiler>', '</tg-spoiler>'], code: ['<code>', '</code>'],
  blockquote: ['<blockquote>', '</blockquote>'], expandable_blockquote: ['<blockquote expandable>', '</blockquote>'],
};
function openTag(e) {
  if (SIMPLE[e.type]) return SIMPLE[e.type][0];
  if (e.type === 'pre') return e.language ? '<pre><code class="language-' + escAttr(e.language) + '">' : '<pre>';
  if (e.type === 'text_link' && e.url) return '<a href="' + escAttr(e.url) + '">';
  if (e.type === 'text_mention' && e.user) return '<a href="tg://user?id=' + e.user.id + '">';
  if (e.type === 'custom_emoji' && e.custom_emoji_id) return '<tg-emoji emoji-id="' + escAttr(e.custom_emoji_id) + '">';
  return null;
}
function closeTag(e) {
  if (SIMPLE[e.type]) return SIMPLE[e.type][1];
  if (e.type === 'pre') return e.language ? '</code></pre>' : '</pre>';
  if (e.type === 'text_link' || e.type === 'text_mention') return '</a>';
  if (e.type === 'custom_emoji') return '</tg-emoji>';
  return '';
}
// text + entities (إزاحات UTF-16 كما ترسلها تيليجرام) → HTML بتداخل صحيح
function toHtml(text, entities) {
  text = String(text || '');
  const ents = (entities || []).filter(e => openTag(e) !== null && e.length > 0)
    .sort((a, b) => a.offset - b.offset || b.length - a.length);
  if (!ents.length) return escHtml(text);
  const cuts = new Set([0, text.length]);
  for (const e of ents) { cuts.add(Math.max(0, e.offset)); cuts.add(Math.min(text.length, e.offset + e.length)); }
  const pts = [...cuts].sort((a, b) => a - b);
  let out = '', stack = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (a >= b) continue;
    const want = ents.filter(e => e.offset <= a && e.offset + e.length >= b);
    let k = 0;
    while (k < stack.length && k < want.length && stack[k] === want[k]) k++;
    while (stack.length > k) out += closeTag(stack.pop());
    for (let j = k; j < want.length; j++) { out += openTag(want[j]); stack.push(want[j]); }
    out += escHtml(text.slice(a, b));
  }
  while (stack.length) out += closeTag(stack.pop());
  return out;
}
const isRich = (t) => typeof t === 'string' && t.startsWith(MARK);
const stripMark = (t) => (isRich(t) ? t.slice(MARK.length) : String(t || ''));
// رسالة تيليجرام → قيمة للتخزين: HTML موسوم إن وُجد تنسيق، وإلا fallback (السلوك القديم كما هو)
function fromMessage(m, fallback) {
  const hasText = m && typeof m.text === 'string';
  const raw = hasText ? m.text : (m && typeof m.caption === 'string' ? m.caption : null);
  if (raw == null) return fallback;
  const ents = (hasText ? m.entities : m.caption_entities) || [];
  if (!ents.some(e => openTag(e) !== null)) return fallback;
  const html = toHtml(raw, ents).trim();
  return html ? MARK + html : fallback;
}
// ملء المتغيرات داخل HTML المخزَّن (القيم تُهرَّب؛ {mention} رابط للعضو)
function fillRich(tpl, vars, mention) {
  return stripMark(tpl).replace(/\{(\w+)\}/g, (all, k) => {
    if (k === 'mention' && mention) return '<a href="tg://user?id=' + mention.id + '">' + escHtml(mention.name) + '</a>';
    if (vars && Object.prototype.hasOwnProperty.call(vars, k) && vars[k] != null) return escHtml(vars[k]);
    return all;
  });
}
const plain = (h) => String(h).replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
// معاينة في لوحة الإعدادات: التنسيق كما هو إن كانت قصيرة، وإلا نص عادي مقتطع
function previewHtml(t, max) {
  const s = stripMark(t); max = max || 2500;
  return s.length <= max ? s : escHtml(plain(s).slice(0, 600)) + '…';
}
module.exports = { MARK, isRich, stripMark, toHtml, fromMessage, fillRich, previewHtml, escHtml };
