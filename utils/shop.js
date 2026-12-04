'use strict';
// ══════════════════════════════════════════════════════════════════════
//  🏪 نواة المتجر الاحترافي
//  • الكتالوج في القاعدة (shop_items) يُدار من لوحة الأدمن؛ يُزرَع بالمنتجات الافتراضية عند أول تشغيل فقط
//  • شراء ذري في معاملة واحدة: قفل المنتج + قفل حساب المشتري + خصم مشروط (balance >= السعر) + مخزون مشروط
//    + حدّ لكل مستخدم + تطبيق التأثير + سجل — وأي فشل = تراجع كامل، فلا رصيد سالب ولا خصم بلا تسليم
//  • التأثيرات: shield/vip (مؤقتة بساعات) · million_ticket/flip_x2 (رصيد قابل للاستهلاك) · box (جائزة فورية بتوقّع < السعر) · none
//  • عرض يومي حتمي (خصم 20% على منتج واحد بحسب تاريخ UTC) + خصم دائم لكل منتج
//  • واجهة للألعاب: hasEffect / consume — فشلها لا يكسر اللعبة (المستدعي يلتقط)
//  المخزن (repo) طبقة مجرّدة: pgRepo للإنتاج، وmemRepo في الاختبارات.
// ══════════════════════════════════════════════════════════════════════

const EFFECTS = {
  none: { label: '✨ للجمع', kind: 'none', desc: 'عنصر للجمع والتباهي.' },
  shield: { label: '🛡️ درع', kind: 'timed', unit: 'ساعة', desc: 'يحميك من السرقة طوال المدة.' },
  vip: { label: '⭐ VIP', kind: 'timed', unit: 'ساعة', desc: 'مكافأة يومية +25% طوال المدة.' },
  million_ticket: { label: '🎯 تذكرة', kind: 'stock', unit: 'تذكرة', desc: 'تنقذك من إجابة خاطئة واحدة في «من سيربح المليون».' },
  flip_x2: { label: '🎰 رمز الحظ', kind: 'stock', unit: 'رمز', desc: 'يُضاعف ربح قلب العملة التالي (حتى +300 دج).' },
  box: { label: '📦 صندوق', kind: 'instant', unit: 'صندوق', desc: 'يُفتح فوراً بجائزة عشوائية.' },
};
const CATEGORIES = { bank: '🏦 البنك', games: '🎮 الألعاب', boxes: '📦 الصناديق', other: '✨ أخرى' };
// صندوق المفاجأة: [مضاعف السعر، الوزن] — التوقّع الرياضي = 0.865 من السعر (هامش للمتجر 13.5%)، فلا طباعة للمال
const BOX_TABLE = [[0.25, 38], [0.5, 30], [1, 18], [2, 9], [4, 4], [10, 1]];
const DEAL_PCT = 20, MAX_QTY = 10, MAX_DISCOUNT = 90, FLIP_BONUS_CAP = 300;
const DEFAULT_ITEMS = [
  { code: 'shield', name: 'درع الحماية', emoji: '🛡️', category: 'bank', price: 500, effect: 'shield', effect_value: 24, description: 'يحميك من السرقة 24 ساعة.' },
  { code: 'vip', name: 'نجمة VIP', emoji: '⭐', category: 'bank', price: 1000, effect: 'vip', effect_value: 168, description: 'مكافأة يومية +25% لمدة أسبوع.' },
  { code: 'ticket', name: 'تذكرة مليون', emoji: '🎯', category: 'games', price: 300, effect: 'million_ticket', effect_value: 1, description: 'فرصة ثانية: تنقذك من إجابة خاطئة في «من سيربح المليون».' },
  { code: 'luck', name: 'رمز الحظ ×2', emoji: '🎰', category: 'games', price: 200, effect: 'flip_x2', effect_value: 1, description: 'يُضاعف ربح قلب العملة التالي (حتى +300 دج).' },
  { code: 'box', name: 'صندوق مفاجأة', emoji: '📦', category: 'boxes', price: 150, effect: 'box', effect_value: 1, description: 'جائزة عشوائية من 0.25× إلى 10× من السعر.' },
];

const EDITABLE = ['name', 'emoji', 'description', 'price', 'category', 'effect', 'effect_value', 'stock', 'discount_pct', 'per_user_limit', 'active'];
const int = (v, d = 0) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? n : d; };
const money = n => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const boxExpectation = () => { const w = BOX_TABLE.reduce((a, r) => a + r[1], 0); return BOX_TABLE.reduce((a, r) => a + r[0] * r[1], 0) / w; };
const boxMultiplier = rng => { const w = BOX_TABLE.reduce((a, r) => a + r[1], 0); let x = rng() * w; for (const [m, wt] of BOX_TABLE) { if (x < wt) return m; x -= wt; } return BOX_TABLE[BOX_TABLE.length - 1][0]; };
const dateKey = d => new Date(d).toISOString().slice(0, 10);
const hash = s => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return h; };

// ───────────── الأسعار والعرض اليومي ─────────────
const inStock = it => it.stock == null || it.stock > 0;
function dailyDeal(items, now) {
  const pool = items.filter(i => i.active && inStock(i) && i.effect !== 'none').sort((a, b) => a.id - b.id);
  return pool.length ? pool[hash(dateKey(now)) % pool.length].id : null;
}
function priceInfo(item, dealId) {
  const d = Math.min(MAX_DISCOUNT, Math.max(int(item.discount_pct), item.id === dealId ? DEAL_PCT : 0));
  return { base: int(item.price), pct: d, unit: Math.max(1, Math.round(int(item.price) * (100 - d) / 100)), deal: item.id === dealId };
}

// ───────────── التحقق من حقول المنتج (للأدمن) ─────────────
const num = v => (typeof v === 'string' && v.trim() === '' ? NaN : Number(v));   // '' ليست 0
function validateItem(f, partial) {
  const o = {}, err = m => ({ ok: false, error: m });
  if (!partial || f.name !== undefined) { const n = String(f.name == null ? '' : f.name).replace(/\s+/g, ' ').trim(); if (n.length < 2 || n.length > 40) return err('الاسم 2–40 حرفاً'); o.name = n; }
  if (!partial || f.emoji !== undefined) { const e = Array.from(String(f.emoji == null ? '' : f.emoji).trim()); if (e.length < 1 || e.length > 4) return err('الرمز: إيموجي واحد'); o.emoji = e.join(''); }
  if (!partial || f.description !== undefined) { const d = String(f.description == null ? '' : f.description).replace(/\s+/g, ' ').trim(); if (d.length > 120) return err('الوصف حتى 120 حرفاً'); o.description = d; }
  if (!partial || f.price !== undefined) { const p = num(f.price); if (!Number.isInteger(p) || p < 1 || p > 10000000) return err('السعر عدد صحيح من 1 إلى 10,000,000'); o.price = p; }
  if (!partial || f.category !== undefined) { if (!CATEGORIES[f.category]) return err('قسم غير معروف'); o.category = f.category; }
  if (!partial || f.effect !== undefined) { if (!EFFECTS[f.effect]) return err('تأثير غير معروف'); o.effect = f.effect; }
  if (!partial || f.effect_value !== undefined) { const v = num(f.effect_value); if (!Number.isInteger(v) || v < 1 || v > 8760) return err('قيمة التأثير عدد صحيح من 1 إلى 8760'); o.effect_value = v; }
  if (!partial || f.stock !== undefined) { if (f.stock === null || f.stock === '-') o.stock = null; else { const s = num(f.stock); if (!Number.isInteger(s) || s < 0 || s > 1000000) return err('المخزون عدد صحيح ≥ 0 أو - لغير محدود'); o.stock = s; } }
  if (!partial || f.discount_pct !== undefined) { const d = num(f.discount_pct == null ? 0 : f.discount_pct); if (!Number.isInteger(d) || d < 0 || d > MAX_DISCOUNT) return err('الخصم من 0 إلى ' + MAX_DISCOUNT); o.discount_pct = d; }
  if (!partial || f.per_user_limit !== undefined) { if (f.per_user_limit == null || f.per_user_limit === '-') o.per_user_limit = null; else { const l = num(f.per_user_limit); if (!Number.isInteger(l) || l < 1 || l > 1000) return err('حدّ المستخدم عدد صحيح ≥ 1 أو -'); o.per_user_limit = l; } }
  if (!partial || f.active !== undefined) o.active = f.active ? 1 : 0;
  return { ok: true, value: o };
}

function createShop(deps = {}) {
  const now = () => (deps.now ? deps.now() : Date.now());
  const rng = deps.rng || Math.random;
  const log = deps.log || (() => {});
  let _repo = null, _ready = null;
  const repo = () => deps.repo || _repo || (_repo = pgRepo(deps.getPg || (() => require('../database/db').getPg())));
  const ready = () => _ready || (_ready = (async () => {
    const r = repo(); if (r.ensureSchema) await r.ensureSchema();
    if ((await r.itemCount()) === 0) for (const [i, it] of DEFAULT_ITEMS.entries()) await r.insertItem({ ...it, discount_pct: 0, stock: null, per_user_limit: null, active: 1, sort_order: i });
  })().catch(e => { _ready = null; throw e; }));

  async function catalog(o = {}) {
    await ready(); const items = (await repo().items()).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
    const t = now(), deal = dailyDeal(items, t);
    return { deal, items: items.filter(i => (o.all || i.active) && (!o.category || i.category === o.category)).map(i => ({ ...i, price_info: priceInfo(i, deal) })) };
  }
  async function getItem(id) { const c = await catalog({ all: true }); const it = c.items.find(i => i.id === int(id)); return it ? { item: it, deal: c.deal } : null; }

  // ───────────── الشراء الذري ─────────────
  async function buy({ userId, itemId, qty = 1, expect } = {}) {
    await ready();
    const q = Number(qty), uid = int(userId, 0), iid = int(itemId, 0);
    if (!uid || !iid) return { ok: false, reason: 'not_found' };
    if (!Number.isInteger(q) || q < 1 || q > MAX_QTY) return { ok: false, reason: 'bad_qty' };   // 2.5 أو 'x' = رفض لا تقريب
    const t = now(); let allItems; try { allItems = await repo().items(); } catch (e) { log('[Shop] items: ' + e.message); return { ok: false, reason: 'error' }; }
    const deal = dailyDeal(allItems, t);
    try {
      return await repo().tx(async tx => {
        const it = await tx.itemForUpdate(iid);
        if (!it) return { ok: false, reason: 'not_found' };
        if (!it.active) return { ok: false, reason: 'inactive' };
        const pi = priceInfo(it, deal);
        if (expect != null && int(expect) !== pi.unit) return { ok: false, reason: 'price_changed', unit: pi.unit };
        if (it.stock != null && it.stock < q) return { ok: false, reason: 'out_of_stock', stock: it.stock };
        if (it.per_user_limit != null && (await tx.boughtQty(uid, iid)) + q > it.per_user_limit) return { ok: false, reason: 'limit', limit: it.per_user_limit };
        const acc = await tx.account(uid);
        if (!acc) return { ok: false, reason: 'no_account' };
        if (acc.is_frozen) return { ok: false, reason: 'frozen' };
        const total = pi.unit * q;
        const bal = await tx.debit(uid, total);
        if (bal == null) return { ok: false, reason: 'insufficient', need: total, balance: Number(acc.balance) };
        if (it.stock != null && !(await tx.decStock(iid, q))) { return { ok: false, reason: 'out_of_stock', stock: 0 }; }
        let reward = 0, mults = [], newBal = bal;
        const eff = EFFECTS[it.effect] || EFFECTS.none;
        // الصندوق: الجائزة من السعر المدفوع فعلاً (لا الأصلي) — فمع أي خصم يبقى التوقّع الرياضي أقل من السعر
        if (it.effect === 'box') { for (let i = 0; i < q * Math.max(1, int(it.effect_value, 1)); i++) { const m = boxMultiplier(rng); mults.push(m); reward += Math.floor(pi.unit * m); } if (reward > 0) newBal = await tx.credit(uid, reward); }
        else if (eff.kind === 'timed') await tx.addEffect(uid, it.effect, { hours: it.effect_value * q, now: t });
        else if (eff.kind === 'stock') await tx.addEffect(uid, it.effect, { qty: it.effect_value * q, now: t });
        const pid = await tx.recordPurchase({ user_id: uid, item_id: iid, item_name: it.emoji + ' ' + it.name, qty: q, unit_price: pi.unit, total, discount_pct: pi.pct, reward, at: t });
        await tx.logBank(uid, total, 'shop_purchase', it.name);
        if (reward > 0) await tx.logBank(uid, reward, 'shop_box', it.name);
        return { ok: true, purchaseId: pid, item: it, qty: q, unit: pi.unit, total, pct: pi.pct, balance: Number(newBal), reward, multipliers: mults, effect: it.effect };
      });
    } catch (e) { log('[Shop] buy: ' + e.message); return { ok: false, reason: 'error', message: e.message }; }
  }

  // ───────────── واجهة الألعاب (hasEffect/consume) ─────────────
  const hasEffect = async (userId, effect) => { await ready(); return repo().effectActive(int(userId), effect, now()); };
  const consume = async (userId, effect) => { await ready(); return repo().consumeEffect(int(userId), effect); };
  async function bag(userId) { await ready(); return repo().bag(int(userId), now()); }
  async function history(userId, limit = 10) { await ready(); const n = int(limit, 10); return repo().purchases(int(userId), n >= 1 ? Math.min(50, n) : 10); }
  async function balanceOf(userId) { await ready(); return repo().balance(int(userId)); }

  // ───────────── الإدارة ─────────────
  async function createItem(f) {
    await ready(); const v = validateItem({ discount_pct: 0, stock: null, per_user_limit: null, active: 1, effect_value: 1, description: '', category: 'other', effect: 'none', ...f }, false);
    if (!v.ok) return v;
    const n = await repo().itemCount(); const id = await repo().insertItem({ code: 'c' + now().toString(36), ...v.value, sort_order: n });
    return { ok: true, id };
  }
  async function updateItem(id, patch) {
    await ready(); const v = validateItem(patch, true); if (!v.ok) return v; if (!Object.keys(v.value).length) return { ok: false, error: 'لا تغيير' };
    const n = await repo().updateItem(int(id), v.value); return n ? { ok: true } : { ok: false, error: 'المنتج غير موجود' };
  }
  async function report(days) {
    await ready(); const since = days ? now() - days * 86400000 : 0, r = repo();
    const [sum, items, buyers, low] = await Promise.all([r.salesSummary(since), r.topItems(since, 5), r.topBuyers(since, 5), r.lowStock(3)]);
    return { days: days || 0, revenue: Number(sum.revenue) || 0, purchases: Number(sum.purchases) || 0, buyers: Number(sum.buyers) || 0, units: Number(sum.units) || 0, topItems: items, topBuyers: buyers, lowStock: low };
  }

  return { catalog, getItem, buy, hasEffect, consume, bag, history, balanceOf, createItem, updateItem, report, ready, EFFECTS, CATEGORIES, BOX_TABLE, DEAL_PCT, MAX_QTY, FLIP_BONUS_CAP };
}

// ═════════════ مخزن PostgreSQL ═════════════
function pgRepo(getPg) {
  const pool = () => getPg();
  const q = async (sql, p) => (await pool().query(sql, p || [])).rows;
  const COLS = 'id, code, name, emoji, category, description, price, discount_pct, stock, per_user_limit, effect, effect_value, active, sort_order';
  const norm = r => r && { ...r, id: Number(r.id), price: Number(r.price), discount_pct: Number(r.discount_pct), stock: r.stock == null ? null : Number(r.stock), per_user_limit: r.per_user_limit == null ? null : Number(r.per_user_limit), effect_value: Number(r.effect_value), active: Number(r.active), sort_order: Number(r.sort_order) };
  return {
    async ensureSchema() {
      await q(`CREATE TABLE IF NOT EXISTS shop_items(id SERIAL PRIMARY KEY, code TEXT, name TEXT NOT NULL, emoji TEXT NOT NULL DEFAULT '🛍', category TEXT NOT NULL DEFAULT 'other', description TEXT NOT NULL DEFAULT '', price BIGINT NOT NULL, discount_pct INT NOT NULL DEFAULT 0, stock INT, per_user_limit INT, effect TEXT NOT NULL DEFAULT 'none', effect_value INT NOT NULL DEFAULT 1, active SMALLINT NOT NULL DEFAULT 1, sort_order INT NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
      await q(`CREATE TABLE IF NOT EXISTS shop_effects(user_id BIGINT NOT NULL, effect TEXT NOT NULL, qty INT NOT NULL DEFAULT 0, expires_at TIMESTAMPTZ, PRIMARY KEY(user_id, effect))`);
      await q(`CREATE TABLE IF NOT EXISTS shop_purchases(id SERIAL PRIMARY KEY, user_id BIGINT NOT NULL, item_id INT NOT NULL, item_name TEXT NOT NULL, qty INT NOT NULL, unit_price BIGINT NOT NULL, total BIGINT NOT NULL, discount_pct INT NOT NULL DEFAULT 0, reward BIGINT NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
      await q('CREATE INDEX IF NOT EXISTS shop_purchases_user ON shop_purchases(user_id, created_at DESC)');
    },
    async itemCount() { return Number((await q('SELECT COUNT(*)::int AS c FROM shop_items'))[0].c); },
    async items() { return (await q('SELECT ' + COLS + ' FROM shop_items ORDER BY sort_order, id')).map(norm); },
    async insertItem(f) { return Number((await q('INSERT INTO shop_items(code,name,emoji,category,description,price,discount_pct,stock,per_user_limit,effect,effect_value,active,sort_order) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id', [f.code, f.name, f.emoji, f.category, f.description, f.price, f.discount_pct, f.stock, f.per_user_limit, f.effect, f.effect_value, f.active, f.sort_order]))[0].id); },
    async updateItem(id, patch) {
      const keys = Object.keys(patch); if (!keys.length || keys.some(k => !EDITABLE.includes(k))) throw new Error('حقل غير قابل للتعديل');   // قائمة بيضاء: لا يُدمَج اسم عمود من الخارج
      const sets = keys.map((k, i) => k + '=$' + (i + 2));
      return (await pool().query('UPDATE shop_items SET ' + sets.join(', ') + ' WHERE id=$1', [id, ...keys.map(k => patch[k])])).rowCount;
    },
    async balance(uid) { const r = await q('SELECT balance FROM pro_bank_accounts WHERE user_id=$1', [uid]); return r[0] ? Number(r[0].balance) : null; },
    async effectActive(uid, effect) { const r = await q('SELECT 1 FROM shop_effects WHERE user_id=$1 AND effect=$2 AND (qty>0 OR expires_at>NOW())', [uid, effect]); return r.length > 0; },
    async consumeEffect(uid, effect) { const r = await q('UPDATE shop_effects SET qty=qty-1 WHERE user_id=$1 AND effect=$2 AND qty>0 RETURNING qty', [uid, effect]); return r.length > 0; },
    async bag(uid) { return (await q('SELECT effect, qty, expires_at FROM shop_effects WHERE user_id=$1 AND (qty>0 OR expires_at>NOW()) ORDER BY effect', [uid])).map(r => ({ effect: r.effect, qty: Number(r.qty), expires_at: r.expires_at })); },
    async purchases(uid, n) { return q('SELECT id, item_name, qty, unit_price, total, discount_pct, reward, created_at FROM shop_purchases WHERE user_id=$1 ORDER BY id DESC LIMIT $2', [uid, n]); },
    async salesSummary(sinceMs) { const r = await q('SELECT COALESCE(SUM(total),0)::bigint AS revenue, COUNT(*)::int AS purchases, COUNT(DISTINCT user_id)::int AS buyers, COALESCE(SUM(qty),0)::int AS units FROM shop_purchases WHERE created_at >= to_timestamp($1/1000.0)', [sinceMs]); return r[0]; },
    async topItems(sinceMs, n) { return q('SELECT item_name, SUM(qty)::int AS units, SUM(total)::bigint AS revenue FROM shop_purchases WHERE created_at >= to_timestamp($1/1000.0) GROUP BY item_name ORDER BY revenue DESC LIMIT $2', [sinceMs, n]); },
    async topBuyers(sinceMs, n) { return q('SELECT user_id, SUM(total)::bigint AS spent, COUNT(*)::int AS purchases FROM shop_purchases WHERE created_at >= to_timestamp($1/1000.0) GROUP BY user_id ORDER BY spent DESC LIMIT $2', [sinceMs, n]); },
    async lowStock(n) { return (await q('SELECT ' + COLS + ' FROM shop_items WHERE active=1 AND stock IS NOT NULL AND stock <= $1 ORDER BY stock, id', [n])).map(norm); },
    async tx(fn) {
      const client = await pool().connect(); const c = (s, p) => client.query(s, p || []);
      const t = {
        async itemForUpdate(id) { return norm((await c('SELECT ' + COLS + ' FROM shop_items WHERE id=$1 FOR UPDATE', [id])).rows[0]); },
        async boughtQty(uid, id) { return Number((await c('SELECT COALESCE(SUM(qty),0)::int AS n FROM shop_purchases WHERE user_id=$1 AND item_id=$2', [uid, id])).rows[0].n); },
        async account(uid) { return (await c('SELECT balance, is_frozen FROM pro_bank_accounts WHERE user_id=$1 FOR UPDATE', [uid])).rows[0] || null; },
        async debit(uid, amount) { const r = await c('UPDATE pro_bank_accounts SET balance = balance - $1 WHERE user_id=$2 AND balance >= $1 RETURNING balance', [amount, uid]); return r.rows[0] ? Number(r.rows[0].balance) : null; },
        async credit(uid, amount) { return Number((await c('UPDATE pro_bank_accounts SET balance = balance + $1 WHERE user_id=$2 RETURNING balance', [amount, uid])).rows[0].balance); },
        async decStock(id, n) { return (await c('UPDATE shop_items SET stock = stock - $1 WHERE id=$2 AND stock >= $1', [n, id])).rowCount === 1; },
        async addEffect(uid, effect, o) {
          if (o.hours) await c("INSERT INTO shop_effects(user_id,effect,qty,expires_at) VALUES($1,$2,0, NOW() + ($3 || ' hours')::interval) ON CONFLICT (user_id,effect) DO UPDATE SET expires_at = GREATEST(COALESCE(shop_effects.expires_at, NOW()), NOW()) + ($3 || ' hours')::interval", [uid, effect, String(o.hours)]);
          else await c('INSERT INTO shop_effects(user_id,effect,qty) VALUES($1,$2,$3) ON CONFLICT (user_id,effect) DO UPDATE SET qty = shop_effects.qty + $3', [uid, effect, o.qty]);
        },
        async recordPurchase(p) { return Number((await c('INSERT INTO shop_purchases(user_id,item_id,item_name,qty,unit_price,total,discount_pct,reward) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [p.user_id, p.item_id, p.item_name, p.qty, p.unit_price, p.total, p.discount_pct, p.reward])).rows[0].id); },
        async logBank(uid, amount, type, note) { await c(type === 'shop_box' ? "INSERT INTO pro_bank_transactions(from_id,to_id,amount,fee,type,note) VALUES(0,$1,$2,0,$3,$4)" : "INSERT INTO pro_bank_transactions(from_id,to_id,amount,fee,type,note) VALUES($1,0,$2,0,$3,$4)", [uid, amount, type, note]); },
      };
      try { await c('BEGIN'); const r = await fn(t); if (r && r.ok) await c('COMMIT'); else await c('ROLLBACK'); return r; }
      catch (e) { try { await c('ROLLBACK'); } catch (_) { /* لا يخفي الأصل */ } throw e; }
      finally { client.release(); }
    },
  };
}

// ═════════════ مخزن ذاكرة (للاختبارات): معاملات متسلسلة + تراجع بنسخة لقطة ═════════════
function memRepo(seed = {}) {
  const S = { items: [], effects: [], purchases: [], bank: [], accounts: {}, nextItem: 1, nextPurchase: 1, ...seed };
  let chain = Promise.resolve(); const clone = o => JSON.parse(JSON.stringify(o));
  const byId = id => S.items.find(i => i.id === id) || null;
  const eff = (u, e) => S.effects.find(x => x.user_id === u && x.effect === e);
  const live = (x, now) => !!(x.qty > 0 || (x.expires_at && x.expires_at > now));
  const repo = {
    S,
    async itemCount() { return S.items.length; },
    async items() { return clone(S.items); },
    async insertItem(f) { const id = S.nextItem++; S.items.push({ ...f, id, created_at: 0 }); return id; },
    async updateItem(id, p) { const it = byId(id); if (!it) return 0; Object.assign(it, p); return 1; },
    async balance(u) { return S.accounts[u] ? S.accounts[u].balance : null; },
    async effectActive(u, e, now) { const x = eff(u, e); return !!x && live(x, now); },
    async consumeEffect(u, e) { const x = eff(u, e); if (x && x.qty > 0) { x.qty--; return true; } return false; },
    async bag(u, now) { return S.effects.filter(x => x.user_id === u && live(x, now)).map(x => ({ effect: x.effect, qty: x.qty, expires_at: x.expires_at })); },
    async purchases(u, n) { return clone(S.purchases.filter(p => p.user_id === u).sort((a, b) => b.id - a.id).slice(0, n)); },
    async salesSummary(since) { const p = S.purchases.filter(x => x.at >= since); return { revenue: p.reduce((a, x) => a + x.total, 0), purchases: p.length, buyers: new Set(p.map(x => x.user_id)).size, units: p.reduce((a, x) => a + x.qty, 0) }; },
    async topItems(since, n) { const m = {}; for (const p of S.purchases.filter(x => x.at >= since)) { m[p.item_name] = m[p.item_name] || { item_name: p.item_name, units: 0, revenue: 0 }; m[p.item_name].units += p.qty; m[p.item_name].revenue += p.total; } return Object.values(m).sort((a, b) => b.revenue - a.revenue).slice(0, n); },
    async topBuyers(since, n) { const m = {}; for (const p of S.purchases.filter(x => x.at >= since)) { m[p.user_id] = m[p.user_id] || { user_id: p.user_id, spent: 0, purchases: 0 }; m[p.user_id].spent += p.total; m[p.user_id].purchases++; } return Object.values(m).sort((a, b) => b.spent - a.spent).slice(0, n); },
    async lowStock(n) { return clone(S.items.filter(i => i.active && i.stock != null && i.stock <= n).sort((a, b) => a.stock - b.stock || a.id - b.id)); },
    tx(fn) {
      const run = async () => {
        const snap = clone({ items: S.items, effects: S.effects, purchases: S.purchases, bank: S.bank, accounts: S.accounts, nextPurchase: S.nextPurchase });
        const t = {
          async itemForUpdate(id) { const i = byId(id); return i ? { ...i } : null; },
          async boughtQty(u, id) { return S.purchases.filter(p => p.user_id === u && p.item_id === id).reduce((a, p) => a + p.qty, 0); },
          async account(u) { const a = S.accounts[u]; return a ? { ...a } : null; },
          async debit(u, amt) { const a = S.accounts[u]; if (!a || a.balance < amt) return null; a.balance -= amt; return a.balance; },
          async credit(u, amt) { S.accounts[u].balance += amt; return S.accounts[u].balance; },
          async decStock(id, n) { const i = byId(id); if (!i || i.stock < n) return false; i.stock -= n; return true; },
          async addEffect(u, e, o) { let x = eff(u, e); if (!x) { x = { user_id: u, effect: e, qty: 0, expires_at: null }; S.effects.push(x); } if (o.hours) x.expires_at = Math.max(x.expires_at || 0, o.now) + o.hours * 3600000; else x.qty += o.qty; },
          async recordPurchase(p) { const id = S.nextPurchase++; S.purchases.push({ ...p, id, created_at: p.at }); return id; },
          async logBank(u, amount, type, note) { S.bank.push({ u, amount, type, note }); },
        };
        try { const r = await fn(t); if (!(r && r.ok)) for (const k of Object.keys(snap)) S[k] = snap[k]; return r; }
        catch (e) { for (const k of Object.keys(snap)) S[k] = snap[k]; throw e; }
      };
      const p = chain.then(run, run); chain = p.catch(() => {}); return p;
    },
  };
  return repo;
}

module.exports = { createShop, pgRepo, memRepo, validateItem, priceInfo, dailyDeal, boxExpectation, boxMultiplier, money, EFFECTS, CATEGORIES, BOX_TABLE, DEFAULT_ITEMS, DEAL_PCT, MAX_QTY, MAX_DISCOUNT, FLIP_BONUS_CAP,
  ...createShop({ log: m => { try { require('./logger').error(m); } catch (_) { console.error(m); } } }) };
