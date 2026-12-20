// =====================================================================
//  ATLAS STORE BOT  —  Single-file Cloudflare Worker (Telegram webhook + D1)
//  Bindings needed:  DB (D1)   BOT_TOKEN (secret)   WEBHOOK_SECRET (secret)
//                    ADMIN_ID (var = owner's numeric Telegram ID)
// =====================================================================

const BRAND = { name: 'Atlas', username: '@AtlasStoreAppBot', support: 'Maruf_Support' };
const CUR = 'USDT';
const SEP = '\u2063'; // invisible separator used to join stock items inside one order row
const DIV = '━━━━━━━━━━━━━━━━━━━━';

const DEFAULT_CFG = {
  store_name: 'Atlas',
  bot_username: 'AtlasStoreAppBot',
  support: 'Maruf_Support',
  hours: '10:00 AM - 10:00 PM',
  hello: 'Hello! Welcome to your trusted Premium Subscription Store.',
  community_url: '',
  community_label: '🚀 Join Our Community',
  open: 1,
  min_dep: 1,
  max_dep: 0,
  low_stock: 3,
  tz: 'Asia/Dhaka',
  join_reward: 0.05,
  dep_pct: 0.2,
  ref_on: 1,
  api_on: 1,
  api_orders_on: 1,
  admins: [],
  notify_sales: 1,
  qty_max: 50,
  api_host: '',
  origin: '',
  ap: {},
  join_on: 1,
  join_chats: [],
  post_targets: [],
  post_restock: 1,
  post_users: 0,
  post_label: 'Buy Now',
  report_hour: -1,
  backup_hour: -1,
  lbl: {}
};

// ---------------------------------------------------------------- utils
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const round4 = (n) => Math.round((Number(n) + Number.EPSILON) * 1e4) / 1e4;
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const now = () => Math.floor(Date.now() / 1000);
function fmtAmt(n) {
  n = round4(n || 0);
  let s = n.toFixed(4);
  s = s.replace(/0+$/, '');
  const d = s.split('.')[1] || '';
  if (d.length < 2) s = n.toFixed(2);
  return s;
}
function priceTag(n) { return round4(n) + '$'; }
const money = (n) => `${CUR} ${fmtAmt(n)}`;
function tzOffsetMin(tz, ts) {
  try {
    const d = new Date(ts * 1000);
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]));
    const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    return Math.round((asUtc - d.getTime()) / 60000);
  } catch { return 360; }
}
function dayStart(tz) {
  const t = now(); const off = tzOffsetMin(tz, t) * 60;
  return Math.floor((t + off) / 86400) * 86400 - off;
}
function fmtTime(ts, tz) {
  if (!ts) return '—';
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Asia/Dhaka', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(ts * 1000));
  } catch { return new Date(ts * 1000).toISOString(); }
}
function rnd(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map((x) => x.toString(16).padStart(2, '0')).join(''); }
async function sha256(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const parseNum = (s) => { const n = Number(String(s).trim().replace(/,/g, '.')); return Number.isFinite(n) ? n : NaN; };
const userLink = (u) => (u.username ? `@${esc(u.username)}` : `<a href="tg://user?id=${u.id}">${esc(u.name || u.id)}</a>`);
const colorDot = { green: '🟢', blue: '🔵', red: '🔴', purple: '🟣' };
const colorStyle = { green: 'success', blue: 'primary', red: 'danger', purple: undefined };

// ---------------------------------------------------------------- keyboard builders
const B = (text, data, style) => { const b = { text, callback_data: data }; if (style) b.style = style; return b; };
const U = (text, url, style) => { const b = { text, url }; if (style) b.style = style; return b; };
const CP = (text, value, style) => { const b = { text, copy_text: { text: String(value).slice(0, 256) } }; if (style) b.style = style; return b; };

// ---------------------------------------------------------------- telegram
function stripStyle(m) {
  if (!m || !m.inline_keyboard) return m;
  return { inline_keyboard: m.inline_keyboard.map((r) => r.map((b) => { const { style, ...rest } = b; return rest; })) };
}
function stripCopy(m) {
  if (!m || !m.inline_keyboard) return m;
  return { inline_keyboard: m.inline_keyboard.map((r) => r.map((b) => (b.copy_text ? { text: b.text, callback_data: 'noop' } : b))) };
}
async function tgRaw(env, method, params) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params || {}) });
  try { return await r.json(); } catch { return { ok: false, description: 'bad json' }; }
}
async function tg(env, method, params) {
  let res = await tgRaw(env, method, params);
  if (!res.ok && params && params.reply_markup && !/not modified|chat not found|blocked|deactivated|message to edit not found|can't be edited|message to delete not found/i.test(res.description || '')) {
    // retry with simpler keyboard (older clients/servers may reject style / copy_text)
    let p2 = { ...params, reply_markup: stripStyle(params.reply_markup) };
    res = await tgRaw(env, method, p2);
    if (!res.ok && !/not modified|chat not found|blocked|deactivated/i.test(res.description || '')) {
      p2 = { ...params, reply_markup: stripCopy(stripStyle(params.reply_markup)) };
      res = await tgRaw(env, method, p2);
    }
  }
  return res;
}
const kbm = (kb) => (kb && kb.length ? { inline_keyboard: kb } : undefined);
function sendMsg(env, chat, text, kb, extra) {
  return tg(env, 'sendMessage', { chat_id: chat, text: clip(text, 4096), parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: kbm(kb), ...(extra || {}) });
}
async function sendDoc(env, chat, name, content, caption) {
  const fd = new FormData();
  fd.append('chat_id', String(chat));
  if (caption) { fd.append('caption', caption); fd.append('parse_mode', 'HTML'); }
  fd.append('document', new Blob([content], { type: 'text/plain' }), name);
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, { method: 'POST', body: fd });
  try { return await r.json(); } catch { return { ok: false }; }
}
async function downloadFile(env, file_id) {
  const f = await tgRaw(env, 'getFile', { file_id });
  if (!f.ok) return null;
  const r = await fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${f.result.file_path}`);
  if (!r.ok) return null;
  return await r.text();
}

// ---------------------------------------------------------------- database
let SCHEMA_OK = false;
async function ensureSchema(env) {
  if (SCHEMA_OK) return;
  const S = [
    `CREATE TABLE IF NOT EXISTS atl_seen(id TEXT PRIMARY KEY, ts INTEGER)`,
    `CREATE TABLE IF NOT EXISTS atl_users(id INTEGER PRIMARY KEY, username TEXT, name TEXT, balance REAL NOT NULL DEFAULT 0, banned INTEGER NOT NULL DEFAULT 0, ref_code TEXT, referred_by INTEGER, api_hash TEXT, api_mask TEXT, joined INTEGER, last_seen INTEGER)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS atl_users_ref ON atl_users(ref_code)`,
    `CREATE INDEX IF NOT EXISTS atl_users_api ON atl_users(api_hash)`,
    `CREATE INDEX IF NOT EXISTS atl_users_uname ON atl_users(username)`,
    `CREATE TABLE IF NOT EXISTS atl_products(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, price REAL NOT NULL DEFAULT 0, icon TEXT DEFAULT '📦', color TEXT DEFAULT 'green', description TEXT DEFAULT '', warranty TEXT DEFAULT '', guide TEXT DEFAULT '', hidden INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0, created INTEGER, free_cfg TEXT DEFAULT '', duration INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS atl_stock(id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL, data TEXT NOT NULL, sold INTEGER NOT NULL DEFAULT 0, order_id INTEGER, tag TEXT, added INTEGER)`,
    `CREATE INDEX IF NOT EXISTS atl_stock_p ON atl_stock(product_id, sold)`,
    `CREATE INDEX IF NOT EXISTS atl_stock_tag ON atl_stock(tag)`,
    `CREATE TABLE IF NOT EXISTS atl_orders(id INTEGER PRIMARY KEY AUTOINCREMENT, no TEXT, user_id INTEGER, product_id INTEGER, pname TEXT, qty INTEGER, unit REAL, total REAL, items TEXT, status TEXT DEFAULT 'completed', refunded INTEGER NOT NULL DEFAULT 0, via TEXT DEFAULT 'bot', tag TEXT, created INTEGER)`,
    `CREATE INDEX IF NOT EXISTS atl_orders_u ON atl_orders(user_id, id)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS atl_orders_tag ON atl_orders(tag)`,
    `CREATE TABLE IF NOT EXISTS atl_deposits(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, method TEXT, amount REAL, proof TEXT, file_id TEXT, status TEXT DEFAULT 'created', note TEXT, created INTEGER, decided INTEGER, admin_id INTEGER)`,
    `CREATE INDEX IF NOT EXISTS atl_dep_u ON atl_deposits(user_id, id)`,
    `CREATE INDEX IF NOT EXISTS atl_dep_s ON atl_deposits(status, id)`,
    `CREATE TABLE IF NOT EXISTS atl_ledger(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, kind TEXT, amount REAL, note TEXT, ts INTEGER)`,
    `CREATE INDEX IF NOT EXISTS atl_led_u ON atl_ledger(user_id, id)`,
    `CREATE TABLE IF NOT EXISTS atl_refs(id INTEGER PRIMARY KEY AUTOINCREMENT, referrer INTEGER, referred INTEGER, kind TEXT, ref_id INTEGER DEFAULT 0, amount REAL, ts INTEGER)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS atl_refs_u ON atl_refs(kind, referred, ref_id)`,
    `CREATE INDEX IF NOT EXISTS atl_refs_r ON atl_refs(referrer)`,
    `CREATE TABLE IF NOT EXISTS atl_idem(user_id INTEGER, k TEXT, resp TEXT, ts INTEGER, PRIMARY KEY(user_id, k))`,
    `CREATE TABLE IF NOT EXISTS atl_states(uid INTEGER PRIMARY KEY, state TEXT, data TEXT, ts INTEGER)`,
    `CREATE TABLE IF NOT EXISTS atl_kv(k TEXT PRIMARY KEY, v TEXT)`,
    `CREATE TABLE IF NOT EXISTS atl_ap_req(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, method TEXT NOT NULL, address TEXT NOT NULL, base REAL NOT NULL, expected REAL NOT NULL, native TEXT, rate REAL NOT NULL DEFAULT 0, pid INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'open', created INTEGER NOT NULL, expires INTEGER NOT NULL)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS ux_ap_open ON atl_ap_req(method, expected) WHERE status='open'`,
    `CREATE INDEX IF NOT EXISTS atl_ap_req_u ON atl_ap_req(user_id, status)`,
    `CREATE TABLE IF NOT EXISTS atl_ap_tx(id INTEGER PRIMARY KEY AUTOINCREMENT, chain TEXT NOT NULL, txid TEXT NOT NULL, req_id INTEGER NOT NULL, user_id INTEGER NOT NULL, amount REAL NOT NULL, status TEXT NOT NULL DEFAULT 'credited', tok TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(chain, txid))`,
    `CREATE TABLE IF NOT EXISTS atl_ap_log(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, user_id INTEGER, req_id INTEGER, method TEXT, txid TEXT, result TEXT NOT NULL, detail TEXT)`,
    `CREATE TABLE IF NOT EXISTS atl_ap_rl(user_id INTEGER PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, first_ts INTEGER NOT NULL DEFAULT 0, blocked_until INTEGER NOT NULL DEFAULT 0, strikes INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS atl_gifts(code TEXT PRIMARY KEY, amount REAL NOT NULL, max_uses INTEGER NOT NULL DEFAULT 1, used INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, expires INTEGER NOT NULL DEFAULT 0, note TEXT, created INTEGER)`,
    `CREATE TABLE IF NOT EXISTS atl_gift_uses(code TEXT NOT NULL, user_id INTEGER NOT NULL, ts INTEGER, PRIMARY KEY(code, user_id))`,
    `CREATE TABLE IF NOT EXISTS atl_nfy(user_id INTEGER NOT NULL, product_id INTEGER NOT NULL, PRIMARY KEY(user_id, product_id))`,
    `CREATE TABLE IF NOT EXISTS atl_claims(id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL, user_id INTEGER NOT NULL, period TEXT NOT NULL, ts INTEGER, UNIQUE(product_id, user_id, period))`,
    `CREATE TABLE IF NOT EXISTS atl_gr_sent(kind TEXT NOT NULL, k TEXT NOT NULL, user_id INTEGER, at INTEGER, PRIMARY KEY(kind, k))`
  ];
  await env.DB.batch(S.map((s) => env.DB.prepare(s)));
  for (const a of ["ALTER TABLE atl_products ADD COLUMN free_cfg TEXT DEFAULT ''", 'ALTER TABLE atl_products ADD COLUMN duration INTEGER NOT NULL DEFAULT 0']) { try { await env.DB.prepare(a).run(); } catch {} }
  SCHEMA_OK = true;
}
const q1 = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
const qa = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results || [];
const qr = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
const P = (env, sql, ...a) => env.DB.prepare(sql).bind(...a);

async function kvGet(env, k, def) {
  const r = await q1(env, 'SELECT v FROM atl_kv WHERE k=?', k);
  if (!r) return def;
  try { return JSON.parse(r.v); } catch { return def; }
}
async function kvSet(env, k, v) {
  await qr(env, 'INSERT INTO atl_kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, JSON.stringify(v));
}
async function loadCfg(env) {
  const s = (await kvGet(env, 'cfg', {})) || {};
  return { ...DEFAULT_CFG, ...s, lbl: { ...(s.lbl || {}) } };
}
async function saveCfg(c) {
  const { ...x } = c.cfg;
  await kvSet(c.env, 'cfg', x);
}
async function getPMs(env) { return (await kvGet(env, 'pm', [])) || []; }
async function setPMs(env, arr) { await kvSet(env, 'pm', arr); }

// ---------------------------------------------------------------- states
async function getState(env, uid) {
  const r = await q1(env, 'SELECT state,data FROM atl_states WHERE uid=?', uid);
  if (!r) return null;
  let d = {}; try { d = JSON.parse(r.data || '{}'); } catch {}
  return { state: r.state, data: d };
}
async function setState(env, uid, state, data) {
  await qr(env, 'INSERT INTO atl_states(uid,state,data,ts) VALUES(?,?,?,?) ON CONFLICT(uid) DO UPDATE SET state=excluded.state,data=excluded.data,ts=excluded.ts', uid, state, JSON.stringify(data || {}), now());
}
async function clearState(env, uid) { await qr(env, 'DELETE FROM atl_states WHERE uid=?', uid); }

// ---------------------------------------------------------------- labels / texts (admin-editable)
const LBL_DEFAULT = {
  shop: '👑 SHOP', balance: '💳 My Balance', addfunds: '💸 Add Funds', orders: '📦 My Orders',
  invite: '🌟 Invite & Earn', instr: '📖 Instructions', support: '🛟 Support', api: '🟧 Developer API'
};
const lbl = (c, k) => (c.cfg.lbl && c.cfg.lbl[k]) || LBL_DEFAULT[k];
const isOwner = (c, uid) => String(uid) === String(c.env.ADMIN_ID);
const isAdmin = (c, uid) => isOwner(c, uid) || (c.cfg.admins || []).map(String).includes(String(uid));
function adminIds(c) {
  const s = new Set([...(c.cfg.admins || []).map(String)]);
  if (c.env.ADMIN_ID) s.add(String(c.env.ADMIN_ID));
  return [...s];
}
async function notifyAdmins(c, text, kb, extra) {
  await Promise.all(adminIds(c).map((id) => sendMsg(c.env, id, text, kb, extra)));
}

// ---------------------------------------------------------------- ledger / wallet
async function addLedger(env, uid, kind, amount, note) {
  await qr(env, 'INSERT INTO atl_ledger(user_id,kind,amount,note,ts) VALUES(?,?,?,?,?)', uid, kind, round4(amount), note || '', now());
}
async function credit(env, uid, amount, kind, note) {
  await qr(env, 'UPDATE atl_users SET balance=ROUND(balance+?,4) WHERE id=?', round4(amount), uid);
  await addLedger(env, uid, kind, amount, note);
}
async function getUser(env, uid) { return q1(env, 'SELECT * FROM atl_users WHERE id=?', uid); }

async function ensureUser(c, from, startParam) {
  const env = c.env;
  let u = await getUser(env, from.id);
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ') || String(from.id);
  if (u) {
    if (u.username !== (from.username || null) || u.name !== name) {
      await qr(env, 'UPDATE atl_users SET username=?,name=?,last_seen=? WHERE id=?', from.username || null, name, now(), from.id);
    } else if (now() - (u.last_seen || 0) > 600) {
      await qr(env, 'UPDATE atl_users SET last_seen=? WHERE id=?', now(), from.id);
    }
    return { ...u, username: from.username || null, name, isNew: false };
  }
  let code = 'REF' + rnd(4).toUpperCase();
  let refBy = null;
  if (startParam && /^REF[0-9A-F]{8}$/i.test(startParam)) {
    const r = await q1(env, 'SELECT id FROM atl_users WHERE ref_code=?', startParam.toUpperCase());
    if (r && r.id !== from.id) refBy = r.id;
  }
  for (let i = 0; i < 5; i++) {
    try {
      await qr(env, 'INSERT INTO atl_users(id,username,name,balance,banned,ref_code,referred_by,joined,last_seen) VALUES(?,?,?,0,0,?,?,?,?)', from.id, from.username || null, name, code, refBy, now(), now());
      break;
    } catch (e) {
      if (/ref/i.test(String(e)) || /UNIQUE/i.test(String(e))) {
        const ex = await getUser(env, from.id);
        if (ex) break;
        code = 'REF' + rnd(4).toUpperCase();
      } else throw e;
    }
  }
  u = await getUser(env, from.id);
  if (refBy && c.cfg.ref_on && Number(c.cfg.join_reward) > 0) {
    const amt = round4(c.cfg.join_reward);
    const ins = await qr(env, 'INSERT OR IGNORE INTO atl_refs(referrer,referred,kind,ref_id,amount,ts) VALUES(?,?,?,?,?,?)', refBy, from.id, 'join', 0, amt, now());
    if (ins.meta && ins.meta.changes > 0) {
      await credit(env, refBy, amt, 'ref_join', `Joining reward • ${name}`);
      sendMsg(env, refBy, `🎉 <b>New referral joined!</b>\n\n👤 ${esc(name)} joined with your link.\n💰 You earned <b>${money(amt)}</b>.`).catch(() => {});
    }
  }
  return { ...u, isNew: true };
}

// =====================================================================
//  CUSTOMER SCREENS
// =====================================================================
async function show(c, text, kb) {
  if (c.mid) {
    const r = await tg(c.env, 'editMessageText', { chat_id: c.chat, message_id: c.mid, text: clip(text, 4096), parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: kbm(kb) });
    if (r.ok || /not modified/i.test(r.description || '')) return r;
  }
  return sendMsg(c.env, c.chat, text, kb);
}
const reply = (c, text, kb) => sendMsg(c.env, c.chat, text, kb);
const apiBase = (c) => c.cfg.api_host || c.cfg.origin || '';
const homeBtn = () => B('🏠 Main Menu', 'u:home');

// ---------- home
function homeText(c, u) {
  const S = esc(c.cfg.store_name);
  return `✅ Welcome to ${S} 🚀✨!\n\n👋 Hey <b>${esc(u.name)}</b>!\n\n🎉 WELCOME TO ${esc(c.cfg.store_name.toUpperCase())} 🛍️\n👋 ${esc(c.cfg.hello)}\n\n` +
    `<blockquote>👑 <b>SHOP</b> — Browse &amp; buy products\n💸 <b>Add Funds</b> — Top up your wallet\n💳 <b>My Balance</b> — Check your wallet\n📦 <b>My Orders</b> — View past purchases\n🌟 <b>Invite &amp; Earn</b> — Get rewards\n📖 <b>Instructions</b> — How to order\n🛟 <b>Support</b> — Contact our team\n🟧 <b>Developer API</b> — Docs &amp; integrations\n🚀 <b>Join Our Community</b> — News &amp; offers</blockquote>\n\n` +
    `<blockquote>💳 Your Balance: <b>${money(u.balance)}</b></blockquote>\n\nChoose an option below to continue! ⤵️`;
}
function homeKb(c) {
  const kb = [
    [B(lbl(c, 'shop'), 'u:shop')],
    [B(lbl(c, 'balance'), 'u:bal', 'success'), B(lbl(c, 'addfunds'), 'u:dep', 'primary')],
    [B(lbl(c, 'orders'), 'u:ord:0', 'danger'), B(lbl(c, 'invite'), 'u:ref', 'success')],
    [B(lbl(c, 'instr'), 'u:ins', 'primary'), B(lbl(c, 'support'), 'u:sup', 'danger')],
    [B(lbl(c, 'api'), 'u:api')]
  ];
  if (c.cfg.community_url) kb.push([U(c.cfg.community_label || '🚀 Join Our Community', c.cfg.community_url, 'success')]);
  return kb;
}
async function showHome(c) {
  const u = await getUser(c.env, c.uid);
  await show(c, homeText(c, u), homeKb(c));
}

// ---------- shop
async function productsWithStock(env, includeHidden, kind) {
  const w = [];
  if (!includeHidden) w.push('p.hidden=0');
  if (kind === 'paid') w.push('p.price>0');
  if (kind === 'free') w.push('p.price=0');
  return qa(env, `SELECT p.*, (SELECT COUNT(*) FROM atl_stock s WHERE s.product_id=p.id AND s.sold=0) AS stock FROM atl_products p ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY p.sort, p.id`);
}
async function getProduct(env, id) {
  return q1(env, `SELECT p.*, (SELECT COUNT(*) FROM atl_stock s WHERE s.product_id=p.id AND s.sold=0) AS stock FROM atl_products p WHERE p.id=?`, id);
}
async function showShop(c) {
  const list = await productsWithStock(c.env, false, 'paid');
  const kb = list.map((p) => [B(clip(`${colorDot[p.color] || '🟢'} ${p.icon || '📦'} ${p.name} — ${priceTag(p.price)} (Stock: ${p.stock})`, 60), `u:p:${p.id}`, colorStyle[p.color])]);
  kb.push([B('🔄 Refresh', 'u:shop', 'success'), B('⬅️ Back', 'u:home', 'danger')]);
  let t = '⚡ Available products:\n\nTap any product below to view details and buy now.';
  if (!list.length) t += '\n\n<i>No products available right now.</i>';
  if (!c.cfg.open) t = '🔒 <b>The store is temporarily closed.</b>\nYou can still browse products.\n\n' + t;
  await show(c, t, kb);
}
async function showProduct(c, id) {
  const p = await getProduct(c.env, id);
  if (!p || p.hidden) return show(c, '❌ Product not found.', [[B('⬅️ Back', 'u:shop', 'danger')]]);
  const free = Number(p.price) === 0;
  let t = `${esc(p.icon || '📦')} <b>${esc(p.name)}</b>\n\n<blockquote>💰 Price: <b>${free ? 'FREE 🎁' : money(p.price)}</b>\n📦 Stock: <b>${p.stock}</b>${p.warranty ? `\n🛡 Warranty: <b>${esc(p.warranty)}</b>` : ''}</blockquote>`;
  if (p.description) t += `\n\n📝 <b>Description</b>\n${esc(p.description)}`;
  if (p.guide) t += `\n\n📘 <b>Instructions</b>\n${esc(p.guide)}`;
  const kb = [];
  if (free) {
    const f = parseFreeCfg(p.free_cfg);
    t += `\n\n🎁 <b>Free offer — conditions</b>\n${freeRulesText(f)}`;
    const unmet = await freeUnmet(c, p);
    if (unmet.length) t += `\n\n⛔ <b>Not available yet:</b>\n${unmet.join('\n')}`;
    else kb.push([B('🎁 Claim Now', `u:claim:${p.id}`, 'success')]);
    if (p.stock <= 0) kb.push([B('🔔 Notify me when in stock', `u:nfy:${p.id}`, 'primary')]);
  } else if (p.stock > 0) kb.push([B('🛒 Buy Now', `u:buy:${p.id}`, 'success')]);
  else {
    t += '\n\n❌ <b>Out of stock</b>';
    kb.push([B('🔔 Notify me when in stock', `u:nfy:${p.id}`, 'primary')]);
  }
  kb.push([B('⬅️ Back', free ? 'u:free' : 'u:shop', 'danger')]);
  await show(c, t, kb);
}
async function askQty(c, id) {
  const p = await getProduct(c.env, id);
  if (!p || p.hidden || p.stock < 1) return show(c, '❌ This product is out of stock.', [[B('⬅️ Back', 'u:shop', 'danger')]]);
  if (!c.cfg.open) return show(c, '🔒 The store is temporarily closed. Please try again later.', [[B('⬅️ Back', 'u:shop', 'danger')]]);
  const max = Math.min(p.stock, c.cfg.qty_max || 50);
  await setState(c.env, c.uid, 'buy_qty', { pid: id });
  const quick = [1, 2, 3, 5, 10].filter((n) => n <= max).map((n) => B(String(n), `u:cf:${id}:${n}`, 'primary'));
  await show(c, `🛒 <b>${esc(p.name)}</b>\n\n💰 Price: <b>${money(p.price)}</b>\n📦 Available: <b>${p.stock}</b>\n\n🔢 Choose or type the quantity (1 - ${max}):`, [quick, [B('❌ Cancel', `u:p:${id}`, 'danger')]].filter((r) => r.length));
}
async function confirmBuy(c, id, qty) {
  const p = await getProduct(c.env, id);
  const u = await getUser(c.env, c.uid);
  if (!p || p.hidden) return show(c, '❌ Product not found.', [[B('⬅️ Back', 'u:shop', 'danger')]]);
  const max = Math.min(p.stock, c.cfg.qty_max || 50);
  if (!Number.isInteger(qty) || qty < 1 || qty > max) {
    return reply(c, `⚠️ Please enter a valid quantity between 1 and ${max}.`);
  }
  await clearState(c.env, c.uid);
  const total = round4(p.price * qty);
  const enough = u.balance + 1e-9 >= total;
  const kb = [];
  if (enough) kb.push([B('✅ Confirm Purchase', `u:ok:${id}:${qty}`, 'success')]);
  else kb.push([B('💸 Add Funds', 'u:dep', 'primary')]);
  kb.push([B('❌ Cancel', `u:p:${id}`, 'danger')]);
  const t = `🧾 <b>CONFIRM ORDER</b>\n${DIV}\n<blockquote>📦 Product: <b>${esc(p.name)}</b>\n🔢 Quantity: <b>${qty}</b>\n💰 Unit price: <b>${money(p.price)}</b>\n🧮 Total: <b>${money(total)}</b>\n💳 Your balance: <b>${money(u.balance)}</b></blockquote>` +
    (enough ? '\nTap <b>Confirm Purchase</b> to buy.' : `\n❌ <b>Insufficient balance.</b> You need <b>${money(total - u.balance)}</b> more.`);
  const r = await show(c, t, kb);
  return r;
}

// ---------- purchase core (bot + API)
function newOrderNo() { return 'ORD-' + (Date.now() % 1e9).toString(36).toUpperCase() + rnd(2).toUpperCase(); }
async function purchase(env, uid, pid, qty, via) {
  const p = await q1(env, 'SELECT * FROM atl_products WHERE id=?', pid);
  if (!p) return { err: 'not_found', msg: 'Product not found.' };
  qty = Number(qty);
  if (!Number.isInteger(qty) || qty < 1) return { err: 'bad_qty', msg: 'Invalid quantity.' };
  const total = round4(p.price * qty);
  const tag = rnd(10);
  const no = newOrderNo();
  const ts = now();
  await env.DB.batch([
    P(env, `UPDATE atl_stock SET sold=1, tag=? WHERE id IN (SELECT id FROM atl_stock WHERE product_id=? AND sold=0 ORDER BY id LIMIT ?) AND (SELECT COUNT(*) FROM atl_stock WHERE product_id=? AND sold=0)>=? AND COALESCE((SELECT balance FROM atl_users WHERE id=? AND banned=0),-1)>=?`, tag, pid, qty, pid, qty, uid, total),
    P(env, `UPDATE atl_users SET balance=ROUND(balance-?,4) WHERE id=? AND EXISTS(SELECT 1 FROM atl_stock WHERE tag=?)`, total, uid, tag),
    P(env, `INSERT INTO atl_orders(no,user_id,product_id,pname,qty,unit,total,items,status,via,tag,created) SELECT ?,?,?,?,?,?,?,(SELECT group_concat(data, char(8291)) FROM (SELECT data FROM atl_stock WHERE tag=? ORDER BY id)),'completed',?,?,? WHERE EXISTS(SELECT 1 FROM atl_stock WHERE tag=?)`, no, uid, pid, p.name, qty, p.price, total, tag, via, tag, ts, tag),
    P(env, `UPDATE atl_stock SET order_id=(SELECT id FROM atl_orders WHERE tag=?) WHERE tag=?`, tag, tag),
    P(env, `INSERT INTO atl_ledger(user_id,kind,amount,note,ts) SELECT ?,'purchase',?,?,? WHERE EXISTS(SELECT 1 FROM atl_orders WHERE tag=?)`, uid, -total, `${no} • ${p.name} ×${qty}`, ts, tag)
  ]);
  const order = await q1(env, 'SELECT * FROM atl_orders WHERE tag=?', tag);
  if (order) return { ok: true, order, product: p };
  const u = await getUser(env, uid);
  const st = await q1(env, 'SELECT COUNT(*) n FROM atl_stock WHERE product_id=? AND sold=0', pid);
  if (!u) return { err: 'no_user', msg: 'User not found.' };
  if (u.banned) return { err: 'banned', msg: 'Account is banned.' };
  if (st.n < qty) return { err: 'stock', msg: 'Insufficient stock.' };
  return { err: 'balance', msg: 'Insufficient balance.' };
}
function orderItems(o) { return String(o.items || '').split(SEP).filter((x) => x.length); }
async function deliver(env, uid, order, product) {
  const items = orderItems(order);
  let t = `✅ <b>ORDER COMPLETED</b>\n${DIV}\n<blockquote>🧾 Order: <code>${esc(order.no)}</code>\n📦 Product: <b>${esc(order.pname)}</b>\n🔢 Quantity: <b>${order.qty}</b>\n💰 Total: <b>${money(order.total)}</b></blockquote>\n\n🔑 <b>Your items:</b>\n`;
  const body = items.map((x, i) => `<b>#${i + 1}</b>\n<code>${esc(x)}</code>`).join('\n\n');
  let extra = '';
  if (product && product.guide) extra += `\n\n📘 <b>Instructions</b>\n${esc(product.guide)}`;
  if (product && product.warranty) extra += `\n\n🛡 Warranty: <b>${esc(product.warranty)}</b>`;
  extra += '\n\n⚠️ Save your details. Need help? Open Support.';
  const kb = [[B('📦 My Orders', 'u:ord:0', 'danger'), B('🏠 Main Menu', 'u:home')]];
  if ((t + body + extra).length > 3800) {
    await sendMsg(env, uid, t + '\n<i>Items are attached in the file below.</i>' + extra, kb);
    await sendDoc(env, uid, `${order.no}.txt`, items.join('\n'), `🧾 ${esc(order.no)}`);
  } else {
    await sendMsg(env, uid, t + body + extra, kb);
  }
}
async function afterSale(c, order, product, user) {
  try {
    if (c.cfg.notify_sales) {
      await notifyAdmins(c, `🛒 <b>NEW SALE</b>\n🧾 <code>${esc(order.no)}</code> (${esc(order.via)})\n👤 ${userLink(user)} • <code>${user.id}</code>\n📦 ${esc(order.pname)} ×${order.qty}\n💰 ${money(order.total)}`);
    }
    const left = await q1(c.env, 'SELECT COUNT(*) n FROM atl_stock WHERE product_id=? AND sold=0', order.product_id);
    if (left && left.n <= (c.cfg.low_stock || 0)) {
      await notifyAdmins(c, `⚠️ <b>LOW STOCK</b>\n📦 ${esc(order.pname)} — only <b>${left.n}</b> left.`, [[B('➕ Add Stock', `a:ska:${order.product_id}`, 'success')]]);
    }
  } catch {}
}
async function doBuy(c, id, qty) {
  if (!c.cfg.open) return show(c, '🔒 The store is temporarily closed. Please try again later.', [[B('⬅️ Back', 'u:shop', 'danger')]]);
  const res = await purchase(c.env, c.uid, id, qty, 'bot');
  if (!res.ok) {
    const map = { balance: '❌ <b>Insufficient balance.</b> Please add funds first.', stock: '❌ <b>Not enough stock</b> for that quantity.', banned: '🚫 Your account is banned.', not_found: '❌ Product not found.' };
    return show(c, map[res.err] || `❌ ${esc(res.msg)}`, [[B('💸 Add Funds', 'u:dep', 'primary'), B('🛒 Shop', 'u:shop')]]);
  }
  await show(c, `🎉 <b>Purchase successful!</b>\n🧾 Order <code>${esc(res.order.no)}</code>\nYour details are below ⤵️`, [[B('🏠 Main Menu', 'u:home')]]);
  await deliver(c.env, c.uid, res.order, res.product);
  const u = await getUser(c.env, c.uid);
  c.waitUntil(afterSale(c, res.order, res.product, u));
  c.waitUntil(loyaltyAfter(c, res.order));
}

// ---------- wallet
async function showWallet(c) {
  const u = await getUser(c.env, c.uid);
  const sums = await q1(c.env, `SELECT COALESCE(SUM(CASE WHEN amount>0 THEN amount END),0) cr, COALESCE(SUM(CASE WHEN amount<0 THEN -amount END),0) dr FROM atl_ledger WHERE user_id=?`, c.uid);
  const rec = await qa(c.env, 'SELECT * FROM atl_ledger WHERE user_id=? ORDER BY id DESC LIMIT 5', c.uid);
  const ln = rec.length ? rec.map((r) => `${r.amount >= 0 ? '🟢 +' : '🔴 −'}${fmtAmt(Math.abs(r.amount))} • ${esc(clip(r.note || r.kind, 40))}\n<i>${fmtTime(r.ts, c.cfg.tz)}</i>`).join('\n\n') : 'No wallet transactions yet.';
  const t = `💳 <b>MY WALLET</b>\n${DIV}\n<blockquote>💰 Available Balance\n<b>${money(u.balance)}</b></blockquote>\n🟢 Total Credits: <b>${money(sums.cr)}</b>\n🔴 Total Debits: <b>${money(sums.dr)}</b>\n\n🧾 <b>RECENT ACTIVITY</b>\n${ln}`;
  await show(c, t, [
    [B('💸 Add Funds', 'u:dep', 'primary'), B('📜 Full History', 'u:hist:0')],
    [B('📦 My Orders', 'u:ord:0', 'danger'), B('🧾 My Top-ups', 'u:tops')],
    [homeBtn()]
  ]);
}
async function showHistory(c, page) {
  const per = 10;
  const tot = (await q1(c.env, 'SELECT COUNT(*) n FROM atl_ledger WHERE user_id=?', c.uid)).n;
  const rows = await qa(c.env, 'SELECT * FROM atl_ledger WHERE user_id=? ORDER BY id DESC LIMIT ? OFFSET ?', c.uid, per, page * per);
  const ln = rows.length ? rows.map((r) => `${r.amount >= 0 ? '🟢 +' : '🔴 −'}${fmtAmt(Math.abs(r.amount))} • ${esc(clip(r.note || r.kind, 36))}\n<i>${fmtTime(r.ts, c.cfg.tz)}</i>`).join('\n\n') : 'No transactions yet.';
  const nav = [];
  if (page > 0) nav.push(B('⬅️ Prev', `u:hist:${page - 1}`));
  if ((page + 1) * per < tot) nav.push(B('Next ➡️', `u:hist:${page + 1}`));
  await show(c, `📜 <b>WALLET HISTORY</b>\n${DIV}\n\n${ln}`, [nav, [B('⬅️ Back', 'u:bal', 'danger')]].filter((r) => r.length));
}

// ---------- orders
async function showOrders(c, page) {
  const per = 5;
  const tot = (await q1(c.env, 'SELECT COUNT(*) n FROM atl_orders WHERE user_id=?', c.uid)).n;
  const rows = await qa(c.env, 'SELECT * FROM atl_orders WHERE user_id=? ORDER BY id DESC LIMIT ? OFFSET ?', c.uid, per, page * per);
  let t = `📦 <b>MY ORDERS</b>\n${DIV}\n🧾 Total Orders: <b>${tot}</b>\n\n`;
  const kb = [];
  if (!rows.length) t += 'You have no orders on this page. Open Shop to place your first order.';
  else {
    t += rows.map((o) => `🧾 <code>${esc(o.no)}</code> • ${esc(clip(o.pname, 28))} ×${o.qty} • ${money(o.total)}${o.refunded ? ' • ↩️ refunded' : ''}\n<i>${fmtTime(o.created, c.cfg.tz)}</i>`).join('\n\n');
    rows.forEach((o) => kb.push([B(clip(`🧾 ${o.no} • ${o.pname} ×${o.qty}`, 60), `u:od:${o.id}`)]));
    const nav = [];
    if (page > 0) nav.push(B('⬅️ Prev', `u:ord:${page - 1}`));
    if ((page + 1) * per < tot) nav.push(B('Next ➡️', `u:ord:${page + 1}`));
    if (nav.length) kb.push(nav);
  }
  kb.push([B('🛒 Shop', 'u:shop', 'success'), homeBtn()]);
  await show(c, t, kb);
}
async function showOrder(c, id) {
  const o = await q1(c.env, 'SELECT * FROM atl_orders WHERE id=? AND user_id=?', id, c.uid);
  if (!o) return show(c, '❌ Order not found.', [[B('⬅️ Back', 'u:ord:0', 'danger')]]);
  const items = orderItems(o);
  let t = `🧾 <b>ORDER DETAILS</b>\n${DIV}\n<blockquote>🧾 Order: <code>${esc(o.no)}</code>\n📦 Product: <b>${esc(o.pname)}</b>\n🔢 Quantity: <b>${o.qty}</b>\n💰 Total: <b>${money(o.total)}</b>\n📌 Status: <b>${o.refunded ? 'Refunded' : esc(o.status)}</b>\n🕒 ${fmtTime(o.created, c.cfg.tz)}</blockquote>`;
  const body = '\n\n🔑 <b>Items:</b>\n' + items.map((x, i) => `<b>#${i + 1}</b>\n<code>${esc(x)}</code>`).join('\n\n');
  if ((t + body).length < 3900) await show(c, t + body, [[B('⬅️ Back', 'u:ord:0', 'danger')]]);
  else { await show(c, t + '\n\n<i>Items sent as a file.</i>', [[B('⬅️ Back', 'u:ord:0', 'danger')]]); await sendDoc(c.env, c.chat, `${o.no}.txt`, items.join('\n')); }
}

// ---------- deposits
async function enabledPMs(env) { return (await getPMs(env)).filter((m) => m.on); }
async function showAddFunds(c) {
  const pms = await enabledPMs(c.env);
  await clearState(c.env, c.uid);
  const kb = pms.map((m) => [B(clip(`${m.icon || '💳'} ${m.name}`, 60), `u:dm:${m.id}`, 'primary')]);
  kb.push([B('🧾 My Top-ups', 'u:tops'), B('⬅️ Back', 'u:home', 'danger')]);
  let t = `➕ <b>Add Funds</b>\n\nWallet currency: <b>${CUR}</b>\nChoose a payment method.`;
  if (!pms.length) t += '\n\n<i>No payment method is available right now. Please contact support.</i>';
  await show(c, t, kb);
}
async function askDepAmount(c, mid) {
  const pms = await getPMs(c.env);
  const m = pms.find((x) => x.id === mid && x.on);
  if (!m) return show(c, '❌ This payment method is not available.', [[B('⬅️ Back', 'u:dep', 'danger')]]);
  if (!c.cfg.open) return show(c, '🔒 The store is temporarily closed.', [[B('⬅️ Back', 'u:home', 'danger')]]);
  const mn = Math.max(m.min || 0, c.cfg.min_dep || 0);
  const mx = m.max || c.cfg.max_dep || 0;
  await setState(c.env, c.uid, 'dep_amt', { m: mid });
  await show(c, `💸 <b>${esc(m.name)}</b>\n\nEnter the amount you want to add in <b>${CUR}</b>.\n<blockquote>Minimum: ${money(mn)}${mx ? `\nMaximum: ${money(mx)}` : ''}</blockquote>`, [[B('❌ Cancel', 'u:dep', 'danger')]]);
}
async function onDepAmount(c, st, text) {
  const pms = await getPMs(c.env);
  const m = pms.find((x) => x.id === st.data.m && x.on);
  if (!m) { await clearState(c.env, c.uid); return reply(c, '❌ This payment method is not available.', [[B('⬅️ Back', 'u:dep', 'danger')]]); }
  const amt = round4(parseNum(text));
  const mn = Math.max(m.min || 0, c.cfg.min_dep || 0);
  const mx = m.max || c.cfg.max_dep || 0;
  if (!(amt > 0)) return reply(c, '⚠️ Please send a valid number, for example <code>5</code>.');
  if (amt < mn) return reply(c, `⚠️ Minimum deposit is <b>${money(mn)}</b>.`);
  if (mx && amt > mx) return reply(c, `⚠️ Maximum deposit is <b>${money(mx)}</b>.`);
  if (m.auto && (await apActive(c, m.auto))) { await clearState(c.env, c.uid); return screenAutoPay(c, m, amt); }
  const r = await qr(c.env, 'INSERT INTO atl_deposits(user_id,method,amount,status,created) VALUES(?,?,?,?,?)', c.uid, m.name, amt, 'created', now());
  const id = r.meta.last_row_id;
  await clearState(c.env, c.uid);
  const t = `💸 <b>PAYMENT DETAILS</b>\n${DIV}\n<blockquote>🏦 Method: <b>${esc(m.name)}</b>${m.network ? `\n🌐 Network: <b>${esc(m.network)}</b>` : ''}\n💰 Amount: <b>${money(amt)}</b></blockquote>\n📋 <b>Send to:</b>\n<code>${esc(m.value)}</code>${m.note ? `\n\n📝 ${esc(m.note)}` : ''}\n\n⚠️ Send the <b>exact amount</b>, then tap <b>I have paid</b> and upload your payment screenshot or transaction ID.`;
  await reply(c, t, [[CP('📋 Copy Address', m.value)], [B('✅ I have paid', `u:paid:${id}`, 'success')], [B('❌ Cancel', `u:dc:${id}`, 'danger')]]);
}
async function askProof(c, id) {
  const d = await q1(c.env, 'SELECT * FROM atl_deposits WHERE id=? AND user_id=?', id, c.uid);
  if (!d || d.status !== 'created') return show(c, '❌ This request is no longer active.', [[B('💸 Add Funds', 'u:dep', 'primary')]]);
  await setState(c.env, c.uid, 'dep_proof', { id });
  await show(c, `📸 <b>Send payment proof</b>\n\nUpload a clear <b>screenshot</b> of your payment, or send the <b>Transaction ID / hash</b> as text.\n\n💰 Amount: <b>${money(d.amount)}</b>`, [[B('❌ Cancel', `u:dc:${id}`, 'danger')]]);
}
async function onDepProof(c, st, msg) {
  const id = st.data.id;
  const d = await q1(c.env, 'SELECT * FROM atl_deposits WHERE id=? AND user_id=?', id, c.uid);
  if (!d || d.status !== 'created') { await clearState(c.env, c.uid); return reply(c, '❌ This request is no longer active.'); }
  let fid = null, kind = null;
  if (msg.photo && msg.photo.length) { fid = msg.photo[msg.photo.length - 1].file_id; kind = 'photo'; }
  else if (msg.document) { fid = msg.document.file_id; kind = 'doc'; }
  const txt = (msg.caption || msg.text || '').trim();
  if (!fid && !txt) return reply(c, '⚠️ Please send a screenshot or the transaction ID.');
  await qr(c.env, `UPDATE atl_deposits SET status='pending', proof=?, file_id=?, created=? WHERE id=? AND status='created'`, clip(txt, 500) || null, fid ? `${kind}:${fid}` : null, now(), id);
  await clearState(c.env, c.uid);
  await reply(c, `⏳ <b>Top-up request submitted!</b>\n\n🆔 Request: <b>#${id}</b>\n💰 Amount: <b>${money(d.amount)}</b>\n\nOur team will verify it shortly. You will be notified once it is approved.`, [[B('🧾 My Top-ups', 'u:tops'), homeBtn()]]);
  const u = await getUser(c.env, c.uid);
  const cap = `💸 <b>NEW DEPOSIT REQUEST</b> #${id}\n${DIV}\n👤 ${userLink(u)} • <code>${u.id}</code>\n🏦 ${esc(d.method)}\n💰 <b>${money(d.amount)}</b>${txt ? `\n🔖 Proof: <code>${esc(txt)}</code>` : ''}\n🕒 ${fmtTime(now(), c.cfg.tz)}`;
  const kb = [[B('✅ Approve', `a:dpok:${id}`, 'success'), B('❌ Reject', `a:dpno:${id}`, 'danger')]];
  await Promise.all(adminIds(c).map(async (aid) => {
    if (fid && kind === 'photo') await tg(c.env, 'sendPhoto', { chat_id: aid, photo: fid, caption: cap, parse_mode: 'HTML', reply_markup: kbm(kb) });
    else if (fid) await tg(c.env, 'sendDocument', { chat_id: aid, document: fid, caption: cap, parse_mode: 'HTML', reply_markup: kbm(kb) });
    else await sendMsg(c.env, aid, cap, kb);
  }));
}
async function cancelDeposit(c, id) {
  await qr(c.env, `UPDATE atl_deposits SET status='cancelled', decided=? WHERE id=? AND user_id=? AND status='created'`, now(), id, c.uid);
  await clearState(c.env, c.uid);
  await show(c, '❌ Top-up request cancelled.', [[B('💸 Add Funds', 'u:dep', 'primary'), homeBtn()]]);
}
const depIcon = { created: '🕓', pending: '⏳', approved: '✅', rejected: '❌', cancelled: '🚫' };
async function showTopups(c) {
  const rows = await qa(c.env, `SELECT * FROM atl_deposits WHERE user_id=? AND status!='created' ORDER BY id DESC LIMIT 10`, c.uid);
  const t = `🧾 <b>MY TOP-UPS</b>\n${DIV}\n\n` + (rows.length ? rows.map((d) => `${depIcon[d.status] || '•'} <b>#${d.id}</b> • ${money(d.amount)} • ${esc(d.method)}\n<i>${esc(d.status)} • ${fmtTime(d.created, c.cfg.tz)}</i>${d.status === 'rejected' && d.note ? `\n📝 ${esc(d.note)}` : ''}`).join('\n\n') : 'No top-ups yet.');
  await show(c, t, [[B('💸 Add Funds', 'u:dep', 'primary'), B('⬅️ Back', 'u:bal', 'danger')]]);
}

// shared approve / reject (used by admin)
async function approveDeposit(c, id, adminId) {
  const d = await q1(c.env, 'SELECT * FROM atl_deposits WHERE id=?', id);
  if (!d) return { err: 'Request not found.' };
  const r = await qr(c.env, `UPDATE atl_deposits SET status='approved', decided=?, admin_id=? WHERE id=? AND status='pending'`, now(), adminId, id);
  if (!r.meta || r.meta.changes < 1) return { err: `Already ${d.status}.` };
  await credit(c.env, d.user_id, d.amount, 'deposit', `Deposit #${id} • ${d.method}`);
  sendMsg(c.env, d.user_id, `✅ <b>Top-up approved!</b>\n\n🆔 Request #${id}\n💰 <b>${money(d.amount)}</b> has been added to your wallet.`, [[B('💳 My Balance', 'u:bal', 'success'), B('🛒 Shop', 'u:shop')]]).catch(() => {});
  await refCommission(c, d);
  return { ok: true, d };
}
async function refCommission(c, d) {
  try {
    const u = await getUser(c.env, d.user_id);
    if (u && u.referred_by && c.cfg.ref_on && Number(c.cfg.dep_pct) > 0) {
      const comm = round4((d.amount * c.cfg.dep_pct) / 100);
      if (comm > 0) {
        const ins = await qr(c.env, 'INSERT OR IGNORE INTO atl_refs(referrer,referred,kind,ref_id,amount,ts) VALUES(?,?,?,?,?,?)', u.referred_by, u.id, 'dep', d.id, comm, now());
        if (ins.meta && ins.meta.changes > 0) {
          await credit(c.env, u.referred_by, comm, 'ref_dep', `Deposit commission • ${u.name}`);
          sendMsg(c.env, u.referred_by, `💸 <b>Referral commission!</b>\n\n👤 ${esc(u.name)}'s deposit was approved.\n💰 You earned <b>${money(comm)}</b> (${c.cfg.dep_pct}%).`).catch(() => {});
        }
      }
    }
  } catch (e) { console.error('refCommission', e); }
}
async function rejectDeposit(c, id, adminId, reason) {
  const d = await q1(c.env, 'SELECT * FROM atl_deposits WHERE id=?', id);
  if (!d) return { err: 'Request not found.' };
  const r = await qr(c.env, `UPDATE atl_deposits SET status='rejected', decided=?, admin_id=?, note=? WHERE id=? AND status='pending'`, now(), adminId, reason || null, id);
  if (!r.meta || r.meta.changes < 1) return { err: `Already ${d.status}.` };
  sendMsg(c.env, d.user_id, `❌ <b>Top-up rejected</b>\n\n🆔 Request #${id}\n💰 ${money(d.amount)}${reason ? `\n📝 Reason: ${esc(reason)}` : ''}\n\nIf you think this is a mistake, please contact support.`, [[B('🛟 Support', 'u:sup', 'danger')]]).catch(() => {});
  return { ok: true, d };
}

// ---------- referral
async function showRef(c) {
  const u = await getUser(c.env, c.uid);
  if (!c.cfg.ref_on) return show(c, '🌟 The referral program is currently disabled.', [[homeBtn()]]);
  const inv = (await q1(c.env, 'SELECT COUNT(*) n FROM atl_users WHERE referred_by=?', c.uid)).n;
  const s = await q1(c.env, `SELECT COALESCE(SUM(CASE WHEN kind='join' THEN amount END),0) j, COALESCE(SUM(CASE WHEN kind='dep' THEN amount END),0) d FROM atl_refs WHERE referrer=?`, c.uid);
  const link = `https://t.me/${c.cfg.bot_username}?start=${u.ref_code}`;
  const t = `🌟 <b>REFER &amp; EARN</b>\n${DIV}\n<blockquote>👥 Total Invited: <b>${inv}</b>\n🎁 Joining Rewards: <b>${money(s.j)}</b>\n💸 Deposit Rewards: <b>${money(s.d)}</b>\n💰 Total Earned: <b>${money(s.j + s.d)}</b></blockquote>\n\n🔗 <b>YOUR PERSONAL INVITE LINK</b>\n<code>${link}</code>\n\n${refRules(c)}\n\n📣 Share your referral link. When someone joins with your link you earn rewards.`;
  const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent('Join ' + c.cfg.store_name + ' — premium subscriptions at the best prices!')}`;
  await show(c, t, [[U('📥 Share Referral Link', share, 'success')], [B('❓ How It Works', 'u:refhow', 'primary')], [homeBtn()]]);
}
function refRules(c) {
  return `📘 <b>REFER &amp; EARN INSTRUCTIONS</b>\n<pre>1. Share your personal invite link.\n2. A NEW user opens it and starts the bot.\n3. You earn ${CUR} ${fmtAmt(c.cfg.join_reward)} once per new user.\n4. When they deposit and it is approved, you earn ${c.cfg.dep_pct}% of that deposit.\n5. You keep earning ${c.cfg.dep_pct}% on EVERY future approved deposit they make.\n6. Pending, rejected or duplicate payments earn no commission.\n7. Self-referrals and existing users do not qualify.</pre>`;
}
async function showRefHow(c) { await show(c, `❓ <b>HOW IT WORKS</b>\n${DIV}\n\n${refRules(c)}`, [[B('⬅️ Back', 'u:ref', 'danger')]]); }

// ---------- instructions / support
async function showInstructions(c) {
  const pms = (await enabledPMs(c.env)).map((m) => m.name);
  const pay = pms.length ? pms.join(', ') : 'an available payment method';
  const t = `📖 <b>${esc(c.cfg.store_name.toUpperCase())} • HOW TO ORDER</b>\n${DIV}\n\n👋 Welcome! Follow these steps to place your order:\n\n<blockquote>🛒 <b>STEP 1 — OPEN SHOP</b>\nTap Shop and choose the product you want.\n\n🔍 <b>STEP 2 — CHECK DETAILS</b>\nRead the price, stock, description, warranty and instructions.\n\n💸 <b>STEP 3 — ADD FUNDS</b>\nTap Add Funds, choose ${esc(pay)} and enter the amount.\nSend the exact payment, upload a clear payment screenshot and wait for verification or manual approval.\n\n✅ <b>STEP 4 — BUY NOW</b>\nOpen your product, tap Buy Now, enter the quantity, check the total and confirm.\n\n📦 <b>STEP 5 — DELIVERY</b>\nIf stock is available, delivery is automatic and the details arrive in this bot. Otherwise follow your order status.\n\n🧾 <b>STEP 6 — MY ORDERS</b>\nOpen My Orders any time to see your purchases and details.</blockquote>\n\n🛟 Need help? Tap Support to message @${esc(c.cfg.support)}.\n⚠️ Never share your password or OTP with anyone.`;
  await show(c, t, [[B('🛒 Shop', 'u:shop', 'success')], [B('⬅️ Back', 'u:home', 'danger')]]);
}
async function showSupport(c) {
  const s = esc(c.cfg.support);
  const t = `🛟 <b>STORE SUPPORT</b>\n${DIV}\n👤 Telegram: @${s}\n\n👋 Welcome to ${esc(c.cfg.store_name)} Support!\n\n💬 Need help with your order, payment, wallet top-up, account replacement, or any other issue?\n\n👨‍💻 <b>Contact Our Admin:</b> @${s}\n\n📩 Please send your Order ID, issue details, and screenshot (if needed).\n\n⏳ Our support team will assist you as soon as possible.\n\n🕒 <b>Working Hours:</b> ${esc(c.cfg.hours)}`;
  await show(c, t, [[U(`💬 Open Support • @${c.cfg.support}`, `https://t.me/${c.cfg.support}`, 'primary')], [B('⬅️ Back', 'u:home', 'danger')]]);
}

// ---------- developer API
const maskKey = (k) => k.slice(0, 12) + '*'.repeat(14) + k.slice(-5);
async function showDevApi(c) {
  const u = await getUser(c.env, c.uid);
  if (!c.cfg.api_on) return show(c, '🔗 <b>Reseller API</b>\n\nThe Developer API is currently disabled.', [[B('⬅️ Back', 'u:home', 'danger')]]);
  let t = '🔗 <b>Reseller API</b>\n\nBuild your own Telegram bot, WhatsApp bot, website, or script — browse products, check stock, wallet balance and place orders.\n\n';
  const kb = [];
  if (u.api_hash) {
    t += `🔐 <b>Current key:</b>\n<code>${esc(u.api_mask || '')}</code>\n\n📘 Tap <b>Open Docs</b> for documentation inside Telegram.\n⚡ Tap <b>Quick Start</b> to learn how to integrate.`;
    kb.push([B('🔁 Regenerate My API Key', 'u:apigen', 'success')]);
  } else {
    t += '🔐 You don\'t have a key yet.';
    kb.push([B('✏️ Generate My API Key', 'u:apigen', 'success')]);
  }
  kb.push([B('📘 Open Docs', 'u:apidocs'), B('⚡ Quick Start', 'u:apiqs')]);
  kb.push([B('⬅️ Back', 'u:home')]);
  await show(c, t, kb);
}
async function genApiKey(c) {
  if (!c.cfg.api_on) return showDevApi(c);
  const key = 'atlas_sk_' + rnd(20);
  await qr(c.env, 'UPDATE atl_users SET api_hash=?, api_mask=? WHERE id=?', await sha256(key), maskKey(key), c.uid);
  await show(c, `✅ <b>Your API key is ready</b>\n\n🔑 API Key:\n<code>${key}</code>\n\n⚠️ Keep this key private. Anyone with it could access your reseller account. Use the <b>Open Docs</b> button below for instructions.`, [[B('📘 Open Docs', 'u:apidocs'), B('⚡ Quick Start', 'u:apiqs')], [B('⬅️ Back to Developer API', 'u:api', 'danger')]]);
}
async function showApiDocs(c) {
  const t = `📘 <b>Reseller API Documentation</b>\n\nRead all API documentation directly here in Telegram. No website opens.\n\n<blockquote>🛍 <code>GET /api/products</code> — Products and stock\n💳 <code>GET /api/balance</code> — Wallet balance\n📦 <code>GET /api/orders</code> — Recent orders\n👤 <code>GET /api/me</code> — Your reseller profile\n🛒 <code>POST /api/order</code> — Make a purchase</blockquote>\n\n🔐 The API uses a private Bearer token. Choose a topic below for examples and details.`;
  await show(c, t, [
    [B('📖 Overview', 'u:ad:ov', 'primary'), B('🔐 Authentication', 'u:ad:auth', 'primary')],
    [B('🛍️ Products', 'u:ad:prod', 'success'), B('💳 Balance', 'u:ad:bal', 'success')],
    [B('📦 Orders', 'u:ad:ord', 'primary'), B('🛒 Create Order', 'u:ad:new', 'danger')],
    [B('👤 Profile', 'u:ad:me', 'primary'), B('⚠️ Errors', 'u:ad:err', 'danger')],
    [B('🤖 WhatsApp & Telegram', 'u:ad:bot', 'success')],
    [B('⚡ Quick Start', 'u:apiqs')],
    [B('⬅️ Back to Developer API', 'u:api', 'danger')]
  ]);
}
async function showApiQs(c) {
  const t = `⚡ <b>Reseller API — Quick Start</b>\n\n<b>Step 1.</b> Generate your API key in Developer API.\n<b>Step 2.</b> Store the API key in your Telegram/WhatsApp bot's private configuration.\n<b>Step 3.</b> Configure the API host privately on the integration server.\n<b>Step 4.</b> Send the Bearer header:\n<pre>Authorization: Bearer YOUR_API_KEY</pre>\n<b>Step 5.</b> Use relative endpoints:\n<code>GET /api/products\nGET /api/balance\nGET /api/orders\nPOST /api/order</code>\n\n<b>Example order body:</b>\n<pre><code class="language-json">{"product_id":1,"qty":1,"idempotency_key":"your-unique-ref"}</code></pre>\nFull details are available from Open Docs.`;
  await show(c, t, [[B('📘 Open Docs', 'u:apidocs')], [B('⬅️ Back to Developer API', 'u:api', 'danger')]]);
}
async function showApiTopic(c, k) {
  const base = apiBase(c);
  const T = {
    ov: `📖 <b>Overview</b>\n\nThe Reseller API lets you use your wallet programmatically.\n\n<blockquote>• Browse products and live stock\n• Check wallet balance\n• Place orders (wallet is charged)\n• List your recent orders</blockquote>\n\nAll responses are JSON: <code>{"ok":true,...}</code> on success and <code>{"ok":false,"message":"..."}</code> on failure.${base ? `\n\n🌐 Base URL: <code>${esc(base)}</code>` : ''}`,
    auth: `🔐 <b>Authentication</b>\n\nSend your key as a Bearer token on every request:\n<pre>Authorization: Bearer YOUR_API_KEY</pre>\nFor POST requests also send:\n<pre>Content-Type: application/json</pre>\n⚠️ Never expose your key in public code. The API hostname is configured separately on your integration server.${base ? `\n\n🌐 Base URL: <code>${esc(base)}</code>` : ''}`,
    prod: `🛍️ <b>Products</b>\n\n<code>GET /api/products</code>\nReturns active products with live stock.\n<pre><code class="language-json">{"ok":true,"count":1,"data":[{"id":1,"name":"Demo Product","price":1.5,"stock":3,"currency":"${CUR}"}]}</code></pre>`,
    bal: `💳 <b>Balance</b>\n\n<code>GET /api/balance</code>\n<pre><code class="language-json">{"ok":true,"data":{"balance":12.5,"currency":"${CUR}"}}</code></pre>`,
    ord: `📦 <b>Orders</b>\n\n<code>GET /api/orders</code>\nReturns up to 50 of your recent orders.\n<pre><code class="language-json">{"ok":true,"count":1,"data":[{"order_no":"ORD-123","quantity":1,"order_status":"processing"}]}</code></pre>`,
    new: `🛒 <b>Create Order</b>\n\n<code>POST /api/order</code>\n<pre><code class="language-json">{"product_id":1,"qty":1,"idempotency_key":"unique-order-ref-001"}</code></pre>\n• Your wallet is deducted.\n• Inventory and balance are checked first.\n• Reuse the same <code>idempotency_key</code> when retrying so you are never charged twice.\n• Delivery goes to the Telegram account linked to the API key.`,
    me: `👤 <b>Profile</b>\n\n<code>GET /api/me</code>\n<pre><code class="language-json">{"ok":true,"data":{"id":12,"username":"reseller","balance":5.0,"currency":"${CUR}"}}</code></pre>`,
    err: `⚠️ <b>Errors</b>\n\n<blockquote><b>401</b> — missing, revoked or invalid key\n<b>404</b> — product or endpoint not found\n<b>400</b> — invalid request, orders disabled, insufficient balance or stock</blockquote>\n<pre><code class="language-json">{"ok":false,"message":"Insufficient balance."}</code></pre>\nOn network errors, retry with the <b>same</b> idempotency key.`,
    bot: `🤖 <b>API Documentation — Bot Integrations</b>\n\n1. Generate your API key in Developer API.\n2. Save it in your bot's private config (never in chat).\n3. On /products, call <code>GET /api/products</code> and show the list.\n4. On purchase, call <code>POST /api/order</code> with a unique idempotency key.\n5. Show the result to your customer.\n\n<i>Note: WhatsApp is not hosted here. Delivery always goes to the Telegram account linked to the API key.</i>`
  };
  await show(c, T[k] || T.ov, [[B('⬅️ Back to Docs', 'u:apidocs', 'danger')]]);
}

// ---------- user callback router
async function userCb(c, p) {
  const [a, x, y] = p;
  switch (a) {
    case 'home': await clearState(c.env, c.uid); return showHome(c);
    case 'shop': await clearState(c.env, c.uid); return showShop(c);
    case 'p': await clearState(c.env, c.uid); return showProduct(c, +x);
    case 'buy': return askQty(c, +x);
    case 'cf': return confirmBuy(c, +x, +y);
    case 'ok': return doBuy(c, +x, +y);
    case 'bal': await clearState(c.env, c.uid); return showWallet(c);
    case 'hist': return showHistory(c, +x || 0);
    case 'ord': return showOrders(c, +x || 0);
    case 'od': return showOrder(c, +x);
    case 'dep': return showAddFunds(c);
    case 'dm': return askDepAmount(c, x);
    case 'paid': return askProof(c, +x);
    case 'dc': return cancelDeposit(c, +x);
    case 'tops': return showTopups(c);
    case 'ref': return showRef(c);
    case 'refhow': return showRefHow(c);
    case 'ins': return showInstructions(c);
    case 'sup': return showSupport(c);
    case 'api': return showDevApi(c);
    case 'apigen': return genApiKey(c);
    case 'apidocs': return showApiDocs(c);
    case 'apiqs': return showApiQs(c);
    case 'ad': return showApiTopic(c, x);
    default: return userCb2(c, p);
  }
}
async function userState(c, st, msg) {
  const text = (msg.text || '').trim();
  if (st.state === 'buy_qty') return confirmBuy(c, st.data.pid, parseInt(text, 10));
  if (st.state === 'dep_amt') return onDepAmount(c, st, text);
  if (st.state === 'dep_proof') return onDepProof(c, st, msg);
  if (st.state === 'ap_tx') return onApTx(c, st, text);
  return false;
}

// =====================================================================
//  ADMIN PANEL
// =====================================================================
async function showA(c, text, kb) {
  const params = { chat_id: c.chat, message_id: c.mid, parse_mode: 'HTML', reply_markup: kbm(kb) };
  if (c.mid) {
    let r = await tg(c.env, 'editMessageText', { ...params, text: clip(text, 4096), link_preview_options: { is_disabled: true } });
    if (r.ok || /not modified/i.test(r.description || '')) return r;
    r = await tg(c.env, 'editMessageCaption', { ...params, caption: clip(text, 1024) });
    if (r.ok || /not modified/i.test(r.description || '')) return r;
  }
  return sendMsg(c.env, c.chat, text, kb);
}
const aBack = (to) => [B('⬅️ Back', to || 'a:home', 'danger')];
const onoff = (v) => (v ? '✅ ON' : '⛔ OFF');
function csvCell(v) { v = v == null ? '' : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
function toCsv(rows) {
  if (!rows.length) return 'empty\n';
  const cols = Object.keys(rows[0]);
  return '\ufeff' + [cols.join(','), ...rows.map((r) => cols.map((k) => csvCell(r[k])).join(','))].join('\n') + '\n';
}
async function ask(c, t, k, prompt, back, x) {
  await setState(c.env, c.uid, 'ainp', { t, k, b: back, x });
  await showA(c, `${prompt}\n\n<i>Send the new value now. Use /cancel to abort.</i>`, [[B('❌ Cancel', back, 'danger')]]);
}

// ---------- home / stats
async function adminHome(c) {
  const pend = (await q1(c.env, `SELECT COUNT(*) n FROM atl_deposits WHERE status='pending'`)).n;
  const users = (await q1(c.env, 'SELECT COUNT(*) n FROM atl_users')).n;
  const ds = dayStart(c.cfg.tz);
  const to = await q1(c.env, 'SELECT COUNT(*) n, COALESCE(SUM(total),0) s FROM atl_orders WHERE created>=? AND refunded=0', ds);
  const t = `🛠 <b>ADMIN PANEL</b> — ${esc(c.cfg.store_name)}\n${DIV}\n<blockquote>🏪 Store: <b>${c.cfg.open ? 'OPEN 🟢' : 'CLOSED 🔴'}</b>\n👥 Users: <b>${users}</b>\n🛒 Today's orders: <b>${to.n}</b> (${money(to.s)})\n⏳ Pending deposits: <b>${pend}</b></blockquote>\nChoose a section:`;
  const kb = [
    [B('📊 Stats', 'a:stats', 'primary'), B('👥 Users', 'a:users', 'primary')],
    [B('📦 Products', 'a:prods', 'success'), B('🗃 Stock', 'a:stk', 'success')],
    [B(`💸 Deposits${pend ? ` (${pend})` : ''}`, 'a:dps', pend ? 'danger' : 'success'), B('🧾 Orders', 'a:ords:0', 'success')],
    [B('💳 Payment Methods', 'a:pms', 'primary'), B('⚡ Auto Payments', 'a:ap', 'primary')],
    [B('🌟 Referral', 'a:ref'), B('🔑 API Keys', 'a:api')],
    [B('📣 Broadcast', 'a:bc'), B('📢 Marketing', 'a:mk')],
    [B('🧰 Tools', 'a:tl'), B('✏️ Texts & Links', 'a:txt')],
    [B('⚙️ Settings', 'a:set'), B('💾 Backup / Export', 'a:bk')]
  ];
  if (isOwner(c, c.uid)) kb.push([B('👮 Admins', 'a:adm')]);
  kb.push([B(c.cfg.open ? '🔒 Close Store' : '🔓 Open Store', 'a:open', c.cfg.open ? 'danger' : 'success'), B('🏠 User Menu', 'u:home')]);
  await showA(c, t, kb);
}
async function adminStats(c) {
  const env = c.env, ds = dayStart(c.cfg.tz);
  const [u, un, ub, o, ot, dep, depp, st, pr, bal, rf, ak, top] = await Promise.all([
    q1(env, 'SELECT COUNT(*) n FROM atl_users'),
    q1(env, 'SELECT COUNT(*) n FROM atl_users WHERE joined>=?', ds),
    q1(env, 'SELECT COUNT(*) n FROM atl_users WHERE banned=1'),
    q1(env, 'SELECT COUNT(*) n, COALESCE(SUM(total),0) s FROM atl_orders WHERE refunded=0'),
    q1(env, 'SELECT COUNT(*) n, COALESCE(SUM(total),0) s FROM atl_orders WHERE refunded=0 AND created>=?', ds),
    q1(env, `SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM atl_deposits WHERE status='approved'`),
    q1(env, `SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM atl_deposits WHERE status='pending'`),
    q1(env, 'SELECT COUNT(*) n FROM atl_stock WHERE sold=0'),
    q1(env, 'SELECT COUNT(*) n FROM atl_products'),
    q1(env, 'SELECT COALESCE(SUM(balance),0) s FROM atl_users'),
    q1(env, 'SELECT COALESCE(SUM(amount),0) s FROM atl_refs'),
    q1(env, 'SELECT COUNT(*) n FROM atl_users WHERE api_hash IS NOT NULL'),
    q1(env, `SELECT pname, SUM(qty) q FROM atl_orders WHERE refunded=0 GROUP BY product_id ORDER BY q DESC LIMIT 1`)
  ]);
  const t = `📊 <b>STORE STATS</b>\n${DIV}\n<blockquote>👥 Users: <b>${u.n}</b> (today +${un.n}, banned ${ub.n})\n💳 Wallet total: <b>${money(bal.s)}</b></blockquote>\n<blockquote>🛒 Orders: <b>${o.n}</b> • ${money(o.s)}\n📅 Today: <b>${ot.n}</b> • ${money(ot.s)}\n🏆 Best seller: <b>${top ? esc(top.pname) + ' (' + top.q + ')' : '—'}</b></blockquote>\n<blockquote>💸 Approved deposits: <b>${dep.n}</b> • ${money(dep.s)}\n⏳ Pending: <b>${depp.n}</b> • ${money(depp.s)}</blockquote>\n<blockquote>📦 Products: <b>${pr.n}</b> • Stock left: <b>${st.n}</b>\n🌟 Referral paid: <b>${money(rf.s)}</b>\n🔑 API keys: <b>${ak.n}</b></blockquote>\n🕒 ${fmtTime(now(), c.cfg.tz)}`;
  await showA(c, t, [[B('🔄 Refresh', 'a:stats', 'success')], aBack()]);
}

// ---------- users
async function adminUsers(c) {
  const n = (await q1(c.env, 'SELECT COUNT(*) n FROM atl_users')).n;
  await showA(c, `👥 <b>USERS</b> — ${n} total`, [
    [B('🔍 Find User (ID / @username)', 'a:ufind', 'primary')],
    [B('🆕 Newest', 'a:ul:new:0'), B('🏆 Top Buyers', 'a:ul:buy:0')],
    [B('💰 Top Balances', 'a:ul:bal:0'), B('🚫 Banned', 'a:ul:ban:0')],
    aBack()
  ]);
}
async function adminUserList(c, kind, page) {
  const per = 8;
  let where = '', order = 'id DESC', extra = '';
  if (kind === 'ban') where = 'WHERE banned=1';
  if (kind === 'bal') { where = 'WHERE balance>0'; order = 'balance DESC'; }
  let rows;
  if (kind === 'buy') rows = await qa(c.env, `SELECT u.*, (SELECT COALESCE(SUM(total),0) FROM atl_orders o WHERE o.user_id=u.id AND o.refunded=0) spent FROM atl_users u ORDER BY spent DESC LIMIT ? OFFSET ?`, per + 1, page * per);
  else rows = await qa(c.env, `SELECT * FROM atl_users ${where} ORDER BY ${order} LIMIT ? OFFSET ?`, per + 1, page * per);
  const more = rows.length > per; rows = rows.slice(0, per);
  const title = { new: '🆕 NEWEST USERS', buy: '🏆 TOP BUYERS', bal: '💰 TOP BALANCES', ban: '🚫 BANNED USERS' }[kind];
  const kb = rows.map((u) => [B(clip(`${u.banned ? '🚫 ' : ''}${u.username ? '@' + u.username : u.name} • ${fmtAmt(u.balance)}${kind === 'buy' ? ' • spent ' + fmtAmt(u.spent) : ''}`, 60), `a:u:${u.id}`)]);
  const nav = [];
  if (page > 0) nav.push(B('⬅️ Prev', `a:ul:${kind}:${page - 1}`));
  if (more) nav.push(B('Next ➡️', `a:ul:${kind}:${page + 1}`));
  if (nav.length) kb.push(nav);
  kb.push(aBack('a:users'));
  await showA(c, `${title}\n${DIV}${rows.length ? '' : '\nNo users.'}`, kb);
}
async function adminUser(c, id) {
  const u = await getUser(c.env, id);
  if (!u) return showA(c, '❌ User not found.', [aBack('a:users')]);
  const [o, d, r] = await Promise.all([
    q1(c.env, 'SELECT COUNT(*) n, COALESCE(SUM(total),0) s FROM atl_orders WHERE user_id=? AND refunded=0', id),
    q1(c.env, `SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM atl_deposits WHERE user_id=? AND status='approved'`, id),
    q1(c.env, 'SELECT COUNT(*) n FROM atl_users WHERE referred_by=?', id)
  ]);
  const t = `👤 <b>USER</b> ${u.banned ? '🚫 BANNED' : ''}\n${DIV}\n<blockquote>🆔 <code>${u.id}</code>\n👤 ${esc(u.name)} ${u.username ? '• @' + esc(u.username) : ''}\n💳 Balance: <b>${money(u.balance)}</b>\n🛒 Orders: <b>${o.n}</b> • ${money(o.s)}\n💸 Deposits: <b>${d.n}</b> • ${money(d.s)}\n👥 Invited: <b>${r.n}</b>${u.referred_by ? ` • ref by <code>${u.referred_by}</code>` : ''}\n🔗 Ref code: <code>${esc(u.ref_code)}</code>\n🔑 API key: <b>${u.api_hash ? esc(u.api_mask) : 'none'}</b>\n📅 Joined: ${fmtTime(u.joined, c.cfg.tz)}\n🕒 Last seen: ${fmtTime(u.last_seen, c.cfg.tz)}</blockquote>`;
  await showA(c, t, [
    [B('➕ Add Balance', `a:uadd:${id}`, 'success'), B('➖ Deduct', `a:ucut:${id}`, 'danger')],
    [B('✉️ Message', `a:umsg:${id}`, 'primary'), B(u.banned ? '✅ Unban' : '🚫 Ban', `a:ub:${id}`, u.banned ? 'success' : 'danger')],
    [B('📦 Orders', `a:uord:${id}`), B('🧾 Top-ups', `a:udep:${id}`)],
    [B('🔑 Revoke API Key', `a:ukey:${id}`), B('🔄 Refresh', `a:u:${id}`)],
    aBack('a:users')
  ]);
}
async function adminUserOrders(c, id) {
  const rows = await qa(c.env, 'SELECT * FROM atl_orders WHERE user_id=? ORDER BY id DESC LIMIT 10', id);
  const kb = rows.map((o) => [B(clip(`🧾 ${o.no} • ${o.pname} ×${o.qty} • ${fmtAmt(o.total)}${o.refunded ? ' ↩️' : ''}`, 60), `a:o:${o.id}`)]);
  kb.push(aBack(`a:u:${id}`));
  await showA(c, `📦 <b>Orders</b> of <code>${id}</code>${rows.length ? '' : '\n\nNo orders.'}`, kb);
}
async function adminUserDeps(c, id) {
  const rows = await qa(c.env, `SELECT * FROM atl_deposits WHERE user_id=? AND status!='created' ORDER BY id DESC LIMIT 10`, id);
  const kb = rows.map((d) => [B(clip(`${depIcon[d.status]} #${d.id} • ${fmtAmt(d.amount)} • ${d.method}`, 60), `a:dpv:${d.id}`)]);
  kb.push(aBack(`a:u:${id}`));
  await showA(c, `🧾 <b>Top-ups</b> of <code>${id}</code>${rows.length ? '' : '\n\nNone.'}`, kb);
}

// ---------- products
async function adminProducts(c) {
  const list = await productsWithStock(c.env, true);
  const kb = list.map((p) => [B(clip(`${p.hidden ? '🙈 ' : (colorDot[p.color] || '🟢') + ' '}${p.icon || ''} ${p.name} — ${priceTag(p.price)} (${p.stock})`, 60), `a:p:${p.id}`)]);
  kb.push([B('➕ New Product', 'a:pn', 'success')]);
  kb.push(aBack());
  await showA(c, `📦 <b>PRODUCTS</b> — ${list.length}\n<i>🙈 = hidden from shop • (n) = stock</i>`, kb);
}
async function adminProduct(c, id) {
  const p = await getProduct(c.env, id);
  if (!p) return showA(c, '❌ Product not found.', [aBack('a:prods')]);
  const sold = (await q1(c.env, 'SELECT COUNT(*) n FROM atl_stock WHERE product_id=? AND sold=1', id)).n;
  const t = `📦 <b>${esc(p.icon)} ${esc(p.name)}</b> ${p.hidden ? '🙈 HIDDEN' : ''}\n${DIV}\n<blockquote>🆔 ID: <code>${p.id}</code>\n💰 Price: <b>${money(p.price)}</b>\n🎨 Colour: ${colorDot[p.color] || '🟢'} ${esc(p.color)}\n📦 Stock: <b>${p.stock}</b> • Sold: ${sold}\n🛡 Warranty: ${esc(p.warranty || '—')}\n⏳ Duration: ${p.duration ? p.duration + ' days' : '—'}${Number(p.price) === 0 ? `\n🎁 Free rules: <code>${esc(freeCfgText(parseFreeCfg(p.free_cfg)))}</code>` : ''}</blockquote>\n📝 <b>Description:</b> ${esc(p.description || '—')}\n📘 <b>Instructions:</b> ${esc(p.guide || '—')}`;
  await showA(c, t, [
    [B('✏️ Name', `a:pe:name:${id}`), B('💰 Price', `a:pe:price:${id}`)],
    [B('🎨 Icon', `a:pe:icon:${id}`), B('🌈 Colour', `a:pcs:${id}`)],
    [B('📝 Description', `a:pe:description:${id}`), B('🛡 Warranty', `a:pe:warranty:${id}`)],
    [B('📘 Instructions', `a:pe:guide:${id}`), B('⏳ Duration', `a:pe:duration:${id}`)],
    [B('🎁 Free-offer Rules', `a:pe:free_cfg:${id}`), B('📣 Repost to Channels', `a:prp:${id}`)],
    [B('🗃 Manage Stock', `a:sk:${id}`, 'primary'), B(p.hidden ? '👁 Show' : '🙈 Hide', `a:ph:${id}`)],
    [B('⬆️ Up', `a:pm:u:${id}`), B('⬇️ Down', `a:pm:d:${id}`), B('📋 Copy', `a:pc:${id}`)],
    [B('🗑 Delete Product', `a:px:${id}`, 'danger')],
    aBack('a:prods')
  ]);
}
async function moveSorted(env, table, id, dir) {
  const rows = await qa(env, `SELECT id FROM ${table} ORDER BY sort, id`);
  const i = rows.findIndex((r) => r.id === id);
  const j = dir === 'u' ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= rows.length) return;
  const arr = rows.map((r) => r.id);
  [arr[i], arr[j]] = [arr[j], arr[i]];
  await env.DB.batch(arr.map((rid, k) => P(env, `UPDATE ${table} SET sort=? WHERE id=?`, k + 1, rid)));
}

// ---------- stock
async function adminStockList(c) {
  const list = await productsWithStock(c.env, true);
  const kb = list.map((p) => [B(clip(`${p.icon || ''} ${p.name} — ${p.stock} in stock`, 60), `a:sk:${p.id}`, p.stock <= (c.cfg.low_stock || 0) ? 'danger' : 'success')]);
  kb.push(aBack());
  await showA(c, `🗃 <b>STOCK</b>\nPick a product. 🔴 = low stock (≤ ${c.cfg.low_stock}).`, kb);
}
async function adminStock(c, pid) {
  const p = await getProduct(c.env, pid);
  if (!p) return showA(c, '❌ Product not found.', [aBack('a:stk')]);
  const sold = (await q1(c.env, 'SELECT COUNT(*) n FROM atl_stock WHERE product_id=? AND sold=1', pid)).n;
  await showA(c, `🗃 <b>STOCK — ${esc(p.name)}</b>\n${DIV}\n📦 Available: <b>${p.stock}</b>\n✅ Sold: <b>${sold}</b>`, [
    [B('➕ Add Stock', `a:ska:${pid}`, 'success')],
    [B('👁 View Unsold', `a:skv:${pid}`), B('📄 Export Unsold', `a:skx:${pid}`)],
    [B('🗑 Delete All Unsold', `a:skd:${pid}`, 'danger')],
    aBack(`a:p:${pid}`)
  ]);
}
function splitItems(text, mode) {
  text = String(text || '').replace(/\r/g, '');
  if (mode === 'b') return text.split(/\n\s*-{3,}\s*\n/).map((s) => s.trim()).filter(Boolean);
  return text.split('\n').map((s) => s.trim()).filter(Boolean);
}
async function addStock(c, pid, items) {
  items = items.map((x) => x.slice(0, 3500));
  const ts = now();
  for (let i = 0; i < items.length; i += 80) {
    await c.env.DB.batch(items.slice(i, i + 80).map((x) => P(c.env, 'INSERT INTO atl_stock(product_id,data,sold,added) VALUES(?,?,0,?)', pid, x, ts)));
  }
  return items.length;
}

// ---------- deposits
async function adminDeposits(c) {
  const r = await q1(c.env, `SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM atl_deposits WHERE status='pending'`);
  await showA(c, `💸 <b>DEPOSITS</b>\n${DIV}\n⏳ Pending: <b>${r.n}</b> • ${money(r.s)}`, [
    [B('⏳ Pending', 'a:dpl:pending:0', 'danger')],
    [B('✅ Approved', 'a:dpl:approved:0', 'success'), B('❌ Rejected', 'a:dpl:rejected:0')],
    [B('📜 All', 'a:dpl:all:0')],
    aBack()
  ]);
}
async function adminDepList(c, st, page) {
  const per = 8;
  const rows = st === 'all' ? await qa(c.env, `SELECT * FROM atl_deposits WHERE status!='created' ORDER BY id DESC LIMIT ? OFFSET ?`, per + 1, page * per) : await qa(c.env, 'SELECT * FROM atl_deposits WHERE status=? ORDER BY id DESC LIMIT ? OFFSET ?', st, per + 1, page * per);
  const more = rows.length > per;
  const kb = rows.slice(0, per).map((d) => [B(clip(`${depIcon[d.status]} #${d.id} • ${fmtAmt(d.amount)} • uid ${d.user_id} • ${d.method}`, 60), `a:dpv:${d.id}`)]);
  const nav = [];
  if (page > 0) nav.push(B('⬅️ Prev', `a:dpl:${st}:${page - 1}`));
  if (more) nav.push(B('Next ➡️', `a:dpl:${st}:${page + 1}`));
  if (nav.length) kb.push(nav);
  kb.push(aBack('a:dps'));
  await showA(c, `💸 <b>DEPOSITS — ${st.toUpperCase()}</b>${rows.length ? '' : '\n\nNothing here.'}`, kb);
}
async function adminDepView(c, id) {
  const d = await q1(c.env, 'SELECT * FROM atl_deposits WHERE id=?', id);
  if (!d) return showA(c, '❌ Not found.', [aBack('a:dps')]);
  const u = await getUser(c.env, d.user_id);
  const t = `💸 <b>DEPOSIT #${d.id}</b> ${depIcon[d.status]} ${esc(d.status)}\n${DIV}\n👤 ${u ? userLink(u) : ''} • <code>${d.user_id}</code>\n🏦 ${esc(d.method)}\n💰 <b>${money(d.amount)}</b>\n🔖 Proof: ${d.proof ? `<code>${esc(d.proof)}</code>` : '—'}${d.file_id ? '\n📎 Screenshot attached' : ''}\n🕒 ${fmtTime(d.created, c.cfg.tz)}${d.decided ? `\n⚖️ Decided: ${fmtTime(d.decided, c.cfg.tz)} by <code>${d.admin_id || '-'}</code>` : ''}${d.note ? `\n📝 ${esc(d.note)}` : ''}`;
  const kb = [];
  if (d.status === 'pending') kb.push([B('✅ Approve', `a:dpok:${id}`, 'success'), B('❌ Reject', `a:dpno:${id}`, 'danger')]);
  if (d.file_id) kb.push([B('🖼 Show Screenshot', `a:dpimg:${id}`)]);
  kb.push([B('👤 User', `a:u:${d.user_id}`)], aBack('a:dps'));
  await showA(c, t, kb);
}

// ---------- orders
async function adminOrders(c, page) {
  const per = 8;
  const rows = await qa(c.env, 'SELECT * FROM atl_orders ORDER BY id DESC LIMIT ? OFFSET ?', per + 1, page * per);
  const more = rows.length > per;
  const kb = rows.slice(0, per).map((o) => [B(clip(`🧾 ${o.no} • ${o.pname} ×${o.qty} • ${fmtAmt(o.total)}${o.refunded ? ' ↩️' : ''}`, 60), `a:o:${o.id}`)]);
  const nav = [];
  if (page > 0) nav.push(B('⬅️ Prev', `a:ords:${page - 1}`));
  if (more) nav.push(B('Next ➡️', `a:ords:${page + 1}`));
  if (nav.length) kb.push(nav);
  kb.push([B('🔍 Find Order (No / User ID)', 'a:ofind', 'primary')], aBack());
  await showA(c, `🧾 <b>ORDERS</b>${rows.length ? '' : '\n\nNo orders yet.'}`, kb);
}
async function adminOrder(c, id) {
  const o = await q1(c.env, 'SELECT * FROM atl_orders WHERE id=?', id);
  if (!o) return showA(c, '❌ Order not found.', [aBack('a:ords:0')]);
  const u = await getUser(c.env, o.user_id);
  const items = orderItems(o);
  let t = `🧾 <b>ORDER</b> <code>${esc(o.no)}</code> ${o.refunded ? '↩️ REFUNDED' : '✅'}\n${DIV}\n<blockquote>👤 ${u ? userLink(u) : ''} • <code>${o.user_id}</code>\n📦 ${esc(o.pname)} ×${o.qty}\n💰 Total: <b>${money(o.total)}</b>\n🌐 Via: ${esc(o.via)}\n🕒 ${fmtTime(o.created, c.cfg.tz)}</blockquote>`;
  const body = '\n\n🔑 ' + items.map((x) => `<code>${esc(clip(x, 200))}</code>`).join('\n');
  if ((t + body).length < 3800) t += body;
  const kb = [];
  if (!o.refunded) kb.push([B('↩️ Refund', `a:orf:${id}`, 'danger')]);
  kb.push([B('📩 Resend to User', `a:ors:${id}`), B('👤 User', `a:u:${o.user_id}`)], aBack('a:ords:0'));
  await showA(c, t, kb);
}

// ---------- payment methods
async function adminPMs(c) {
  const pms = await getPMs(c.env);
  const kb = pms.map((m) => [B(clip(`${m.on ? '✅' : '⏸'} ${m.icon || '💳'} ${m.name}`, 60), `a:pmv:${m.id}`)]);
  kb.push([B('➕ Add Payment Method', 'a:pmn', 'success')], aBack());
  await showA(c, `💳 <b>PAYMENT METHODS</b> — ${pms.length}\n<i>Customers can only see ✅ enabled methods.</i>`, kb);
}
async function adminPM(c, id) {
  const m = (await getPMs(c.env)).find((x) => x.id === id);
  if (!m) return showA(c, '❌ Not found.', [aBack('a:pms')]);
  const t = `💳 <b>${esc(m.icon || '💳')} ${esc(m.name)}</b> ${m.on ? '✅ enabled' : '⏸ disabled'}\n${DIV}\n<blockquote>⚡ Auto-verify: <b>${m.auto && AP.METHODS[m.auto] ? esc(AP.METHODS[m.auto].name) : 'off (manual approval)'}</b>\n📋 Address / ID:\n<code>${esc(m.value)}</code>\n🌐 Network: ${esc(m.network || '—')}\n📝 Note: ${esc(m.note || '—')}\n⬇️ Min: ${m.min ? money(m.min) : 'default'}\n⬆️ Max: ${m.max ? money(m.max) : 'default'}</blockquote>`;
  await showA(c, t, [
    [B('✏️ Name', `a:pmf:name:${id}`), B('📋 Address/ID', `a:pmf:value:${id}`)],
    [B('🌐 Network', `a:pmf:network:${id}`), B('📝 Note', `a:pmf:note:${id}`)],
    [B('⬇️ Min', `a:pmf:min:${id}`), B('⬆️ Max', `a:pmf:max:${id}`), B('🎨 Icon', `a:pmf:icon:${id}`)],
    [B(`⚡ Auto-verify: ${m.auto && AP.METHODS[m.auto] ? AP.METHODS[m.auto].name : 'OFF'}`, `a:pma:${id}`, m.auto ? 'success' : 'primary')],
    [B(m.on ? '⏸ Disable' : '✅ Enable', `a:pmt:${id}`, m.on ? 'danger' : 'success')],
    [B('⬆️ Up', `a:pmm:u:${id}`), B('⬇️ Down', `a:pmm:d:${id}`), B('🗑 Delete', `a:pmx:${id}`, 'danger')],
    aBack('a:pms')
  ]);
}

// ---------- referral / api / settings / texts
async function adminRef(c) {
  const s = await q1(c.env, `SELECT COUNT(DISTINCT referred) n, COALESCE(SUM(amount),0) s FROM atl_refs`);
  await showA(c, `🌟 <b>REFERRAL</b>\n${DIV}\n<blockquote>Status: <b>${onoff(c.cfg.ref_on)}</b>\n🎁 Joining reward: <b>${money(c.cfg.join_reward)}</b>\n💸 Deposit commission: <b>${c.cfg.dep_pct}%</b>\n👥 Rewarded referrals: <b>${s.n}</b>\n💰 Total paid: <b>${money(s.s)}</b></blockquote>`, [
    [B(`Referral: ${onoff(c.cfg.ref_on)}`, 'a:tg:ref_on', c.cfg.ref_on ? 'success' : 'danger')],
    [B('🎁 Joining Reward', 'a:cn:join_reward:0:1000:a:ref'), B('💸 Deposit %', 'a:cn:dep_pct:0:100:a:ref')],
    [B('🏆 Top Referrers', 'a:reft')],
    aBack()
  ]);
}
async function adminRefTop(c) {
  const rows = await qa(c.env, `SELECT r.referrer id, COUNT(DISTINCT r.referred) n, SUM(r.amount) s, u.username, u.name FROM atl_refs r LEFT JOIN atl_users u ON u.id=r.referrer GROUP BY r.referrer ORDER BY s DESC LIMIT 10`);
  const t = `🏆 <b>TOP REFERRERS</b>\n${DIV}\n\n` + (rows.length ? rows.map((r, i) => `${i + 1}. ${r.username ? '@' + esc(r.username) : esc(r.name || r.id)} (<code>${r.id}</code>) • ${r.n} refs • ${money(r.s)}`).join('\n') : 'No referrals yet.');
  await showA(c, t, [aBack('a:ref')]);
}
async function adminApi(c) {
  const n = (await q1(c.env, 'SELECT COUNT(*) n FROM atl_users WHERE api_hash IS NOT NULL')).n;
  await showA(c, `🔑 <b>DEVELOPER API</b>\n${DIV}\n<blockquote>API access: <b>${onoff(c.cfg.api_on)}</b>\nOrders via API: <b>${onoff(c.cfg.api_orders_on)}</b>\n🔑 Active keys: <b>${n}</b>\n🌐 API host: <code>${esc(apiBase(c) || 'not set')}</code></blockquote>`, [
    [B(`API: ${onoff(c.cfg.api_on)}`, 'a:tg:api_on', c.cfg.api_on ? 'success' : 'danger'), B(`API Orders: ${onoff(c.cfg.api_orders_on)}`, 'a:tg:api_orders_on', c.cfg.api_orders_on ? 'success' : 'danger')],
    [B('🌐 Set API Host', 'a:cs:api_host:a:api')],
    [B('📋 List Keys', 'a:apil:0')],
    aBack()
  ]);
}
async function adminApiList(c, page) {
  const per = 8;
  const rows = await qa(c.env, 'SELECT id,username,name,api_mask FROM atl_users WHERE api_hash IS NOT NULL ORDER BY id DESC LIMIT ? OFFSET ?', per + 1, page * per);
  const more = rows.length > per;
  const kb = rows.slice(0, per).map((u) => [B(clip(`${u.username ? '@' + u.username : u.name} • ${u.api_mask}`, 60), `a:u:${u.id}`)]);
  const nav = [];
  if (page > 0) nav.push(B('⬅️ Prev', `a:apil:${page - 1}`));
  if (more) nav.push(B('Next ➡️', `a:apil:${page + 1}`));
  if (nav.length) kb.push(nav);
  kb.push(aBack('a:api'));
  await showA(c, `📋 <b>API KEYS</b>\nOpen a user to revoke their key.${rows.length ? '' : '\n\nNo keys.'}`, kb);
}
async function adminSettings(c) {
  const g = c.cfg;
  await showA(c, `⚙️ <b>SETTINGS</b>\n${DIV}\n<blockquote>🏪 Store: <b>${g.open ? 'OPEN' : 'CLOSED'}</b>\n⬇️ Min deposit: <b>${money(g.min_dep)}</b>\n⬆️ Max deposit: <b>${g.max_dep ? money(g.max_dep) : 'no limit'}</b>\n⚠️ Low-stock alert at: <b>${g.low_stock}</b>\n🔢 Max qty / order: <b>${g.qty_max}</b>\n🕒 Timezone: <b>${esc(g.tz)}</b>\n🔔 Sale alerts: <b>${onoff(g.notify_sales)}</b></blockquote>`, [
    [B(g.open ? '🔒 Close Store' : '🔓 Open Store', 'a:open', g.open ? 'danger' : 'success')],
    [B('⬇️ Min Deposit', 'a:cn:min_dep:0:100000:a:set'), B('⬆️ Max Deposit', 'a:cn:max_dep:0:1000000:a:set')],
    [B('⚠️ Low-stock Level', 'a:cn:low_stock:0:1000:a:set'), B('🔢 Max Qty', 'a:cn:qty_max:1:1000:a:set')],
    [B('🕒 Timezone', 'a:cs:tz:a:set'), B(`🔔 Sale Alerts: ${onoff(g.notify_sales)}`, 'a:tg:notify_sales')],
    aBack()
  ]);
}
async function adminTexts(c) {
  const g = c.cfg;
  await showA(c, `✏️ <b>TEXTS &amp; LINKS</b>\n${DIV}\n<blockquote>🏪 Store name: <b>${esc(g.store_name)}</b>\n👋 Hello line: ${esc(g.hello)}\n🤖 Bot username: @${esc(g.bot_username)}\n🛟 Support: @${esc(g.support)}\n🕒 Hours: ${esc(g.hours)}\n🚀 Community: ${esc(g.community_url || 'not set (button hidden)')}\n🏷 Community label: ${esc(g.community_label)}</blockquote>`, [
    [B('🏪 Store Name', 'a:cs:store_name:a:txt'), B('👋 Hello Line', 'a:cs:hello:a:txt')],
    [B('🤖 Bot Username', 'a:cs:bot_username:a:txt'), B('🛟 Support User', 'a:cs:support:a:txt')],
    [B('🕒 Working Hours', 'a:cs:hours:a:txt')],
    [B('🚀 Community Link', 'a:cs:community_url:a:txt'), B('🏷 Link Label', 'a:cs:community_label:a:txt')],
    [B('🔘 Menu Button Labels', 'a:lbls')],
    aBack()
  ]);
}
async function adminLabels(c) {
  const kb = Object.keys(LBL_DEFAULT).map((k) => [B(clip(`${lbl(c, k)}`, 40) + '  ✏️', `a:lb:${k}`)]);
  kb.push([B('♻️ Reset All Labels', 'a:lbr', 'danger')], aBack('a:txt'));
  await showA(c, '🔘 <b>MENU BUTTON LABELS</b>\nTap a button to rename it. Keep the emoji for the best look.', kb);
}
async function adminAdmins(c) {
  if (!isOwner(c, c.uid)) return showA(c, '⛔ Owner only.', [aBack()]);
  const list = c.cfg.admins || [];
  const kb = list.map((id) => [B(`🗑 Remove ${id}`, `a:admr:${id}`, 'danger')]);
  kb.push([B('➕ Add Admin', 'a:adma', 'success')], aBack());
  await showA(c, `👮 <b>ADMINS</b>\n${DIV}\n👑 Owner: <code>${esc(c.env.ADMIN_ID)}</code>\n${list.length ? list.map((x) => '• <code>' + x + '</code>').join('\n') : 'No extra admins.'}`, kb);
}

// ---------- broadcast
async function adminBc(c) {
  const job = await kvGet(c.env, 'bc', null);
  let t = `📣 <b>BROADCAST</b>\n${DIV}\nSend any message (text, photo, video, document…) to your users.`;
  const kb = [[B('📝 New Broadcast', 'a:bcn', 'success')]];
  if (job) {
    t += `\n\n<blockquote>Last job: <b>${esc(job.status)}</b>\n📤 Sent: ${job.sent} • ❌ Failed: ${job.fail} • 🎯 Total: ${job.total}</blockquote>`;
    if (job.status === 'running') kb.push([B('🛑 Stop Broadcast', 'a:bcstop', 'danger'), B('🔄 Refresh', 'a:bc')]);
  }
  kb.push(aBack());
  await showA(c, t, kb);
}
function bcWhere(f) {
  if (f === 'buy') return 'AND EXISTS(SELECT 1 FROM atl_orders o WHERE o.user_id=atl_users.id)';
  if (f === 'act') return `AND last_seen>=${now() - 30 * 86400}`;
  return '';
}
async function bcStep(env, n) {
  const job = await kvGet(env, 'bc', null);
  if (!job || job.status !== 'running') return { more: false };
  const users = await qa(env, `SELECT id FROM atl_users WHERE banned=0 AND id>? ${bcWhere(job.f)} ORDER BY id LIMIT ?`, job.last, n);
  for (let i = 0; i < users.length; i += 20) {
    const grp = users.slice(i, i + 20);
    const res = await Promise.all(grp.map((u) => tgRaw(env, 'copyMessage', { chat_id: u.id, from_chat_id: job.from, message_id: job.mid })));
    res.forEach((r) => (r.ok ? job.sent++ : job.fail++));
    const rl = res.find((r) => r.parameters && r.parameters.retry_after);
    if (rl) await sleep(Math.min(rl.parameters.retry_after, 5) * 1000);
  }
  if (users.length) job.last = users[users.length - 1].id;
  const more = users.length === n;
  if (!more) { job.status = 'done'; job.ended = now(); }
  await kvSet(env, 'bc', job);
  if (!more) sendMsg(env, job.by, `✅ <b>Broadcast finished</b>\n📤 Sent: ${job.sent}\n❌ Failed: ${job.fail}\n🎯 Total: ${job.total}`).catch(() => {});
  return { more };
}
function kickBc(c) {
  const o = c.cfg.origin;
  if (!o || !c.env.WEBHOOK_SECRET) return;
  c.waitUntil(fetch(`${o}/__bc?secret=${encodeURIComponent(c.env.WEBHOOK_SECRET)}`).catch(() => {}));
}

// ---------- backup / export
async function adminBackup(c) {
  await showA(c, `💾 <b>BACKUP / EXPORT</b>\n${DIV}\nChoose what to export as a file.`, [
    [B('👥 Users CSV', 'a:ex:users'), B('🧾 Orders CSV', 'a:ex:orders')],
    [B('💸 Deposits CSV', 'a:ex:deposits'), B('📒 Ledger CSV', 'a:ex:ledger')],
    [B('📦 Products CSV', 'a:ex:products'), B('🗃 Unsold Stock TXT', 'a:ex:stock')],
    [B('🗄 Full JSON Backup', 'a:ex:full', 'primary')],
    aBack()
  ]);
}
async function doExport(c, kind) {
  const env = c.env, d = new Date().toISOString().slice(0, 10);
  const send = (n, s) => sendDoc(env, c.chat, n, s, `💾 ${n}`);
  if (kind === 'users') return send(`atlas-users-${d}.csv`, toCsv(await qa(env, 'SELECT id,username,name,balance,banned,ref_code,referred_by,api_mask,joined,last_seen FROM atl_users')));
  if (kind === 'orders') return send(`atlas-orders-${d}.csv`, toCsv(await qa(env, 'SELECT id,no,user_id,pname,qty,unit,total,status,refunded,via,created FROM atl_orders')));
  if (kind === 'deposits') return send(`atlas-deposits-${d}.csv`, toCsv(await qa(env, 'SELECT id,user_id,method,amount,proof,status,note,created,decided,admin_id FROM atl_deposits')));
  if (kind === 'ledger') return send(`atlas-ledger-${d}.csv`, toCsv(await qa(env, 'SELECT * FROM atl_ledger')));
  if (kind === 'products') return send(`atlas-products-${d}.csv`, toCsv(await qa(env, 'SELECT * FROM atl_products')));
  if (kind === 'stock') {
    const rows = await qa(env, 'SELECT s.data, p.name FROM atl_stock s JOIN atl_products p ON p.id=s.product_id WHERE s.sold=0 ORDER BY s.product_id, s.id');
    return send(`atlas-stock-${d}.txt`, rows.map((r) => `[${r.name}] ${r.data}`).join('\n') || 'empty');
  }
  if (kind === 'full') {
    const out = {};
    for (const t of ['atl_users', 'atl_products', 'atl_stock', 'atl_orders', 'atl_deposits', 'atl_ledger', 'atl_refs', 'atl_kv']) out[t] = await qa(env, `SELECT * FROM ${t}`);
    return send(`atlas-backup-${d}.json`, JSON.stringify(out));
  }
}

// ---------- admin text-input handler (state 'ainp')
async function adminInput(c, st, msg) {
  const d = st.data, text = (msg.text || '').trim();
  const back = async (note) => { await clearState(c.env, c.uid); if (note) await reply(c, note); c.mid = null; return adminCb(c, d.b.split(':').slice(1)); };
  const bad = (m) => reply(c, `⚠️ ${m}`);
  switch (d.t) {
    case 'cn': { // config number
      const n = parseNum(text); const [mn, mx] = d.x;
      if (!(n >= mn && n <= mx)) return bad(`Send a number between ${mn} and ${mx}.`);
      c.cfg[d.k] = d.k === 'low_stock' || d.k === 'qty_max' ? Math.floor(n) : round4(n);
      await saveCfg(c); return back('✅ Saved.');
    }
    case 'cs': { // config string
      let v = text;
      if (!v) return bad('Send text.');
      if (['support', 'bot_username'].includes(d.k)) { v = v.replace(/^@/, '').replace(/^https?:\/\/t\.me\//, ''); if (!/^[A-Za-z0-9_]{3,32}$/.test(v)) return bad('Invalid username.'); }
      if (d.k === 'community_url') { if (v === '-') v = ''; else { if (/^@/.test(v)) v = 'https://t.me/' + v.slice(1); if (!/^https?:\/\//.test(v)) return bad('Send a full link starting with https://  (or - to remove).'); } }
      if (d.k === 'api_host') { if (v === '-') v = ''; else if (!/^https?:\/\//.test(v)) return bad('Send a full URL like https://api.example.com (or - to clear).'); v = v.replace(/\/+$/, ''); }
      if (d.k === 'tz') { try { new Intl.DateTimeFormat('en', { timeZone: v }); } catch { return bad('Invalid timezone. Example: Asia/Dhaka'); } }
      c.cfg[d.k] = clip(v, 200);
      await saveCfg(c); return back('✅ Saved.');
    }
    case 'lbl': {
      if (text === '-') delete c.cfg.lbl[d.k]; else c.cfg.lbl[d.k] = clip(text, 30);
      await saveCfg(c); return back('✅ Saved.');
    }
    case 'pf': { // product field
      const [id, f] = d.x;
      let v = text;
      if (f === 'price') { v = parseNum(text); if (!(v >= 0)) return bad('Send a valid price.'); v = round4(v); }
      else if (f === 'name') { if (!v) return bad('Name cannot be empty.'); v = clip(v, 60); }
      else if (f === 'icon') v = v === '-' ? '📦' : clip(v, 8);
      else if (f === 'duration') { v = parseInt(text, 10); if (!(v >= 0 && v <= 3650)) return bad('Send a number of days (0 = none).'); }
      else if (f === 'free_cfg') { const pr = await q1(c.env, 'SELECT free_cfg FROM atl_products WHERE id=?', id); v = JSON.stringify(freeCfgFromText(text, parseFreeCfg(pr && pr.free_cfg))); }
      else v = v === '-' ? '' : clip(v, 1500);
      await qr(c.env, `UPDATE atl_products SET ${f}=? WHERE id=?`, v, id);
      return back('✅ Saved.');
    }
    case 'pn': { // new product wizard
      const x = d.x || { step: 0 };
      if (x.step === 0) { if (!text) return bad('Send the product name.'); x.name = clip(text, 60); x.step = 1; await setState(c.env, c.uid, 'ainp', { ...d, x }); return reply(c, '💰 Send the <b>price</b> in USDT (example: <code>2.5</code>):'); }
      if (x.step === 1) { const p = parseNum(text); if (!(p >= 0)) return bad('Send a valid price.'); x.price = round4(p); x.step = 2; await setState(c.env, c.uid, 'ainp', { ...d, x }); return reply(c, '🎨 Send an <b>icon emoji</b> (or <code>-</code> for 📦):'); }
      const icon = text === '-' ? '📦' : clip(text, 8);
      const mx = (await q1(c.env, 'SELECT COALESCE(MAX(sort),0) m FROM atl_products')).m;
      const r = await qr(c.env, 'INSERT INTO atl_products(name,price,icon,color,sort,created) VALUES(?,?,?,?,?,?)', x.name, x.price, icon, 'green', mx + 1, now());
      await clearState(c.env, c.uid); c.mid = null;
      await reply(c, '✅ Product created. Now add stock and details.');
      return adminProduct(c, r.meta.last_row_id);
    }
    case 'pmn': { // new payment method wizard
      const x = d.x || { step: 0 };
      if (x.step === 0) { if (!text) return bad('Send the method name.'); x.name = clip(text, 40); x.step = 1; await setState(c.env, c.uid, 'ainp', { ...d, x }); return reply(c, '📋 Send the <b>address / account ID / number</b> customers will pay to:'); }
      if (x.step === 1) { if (!text) return bad('Send the address.'); x.value = clip(text, 250); x.step = 2; await setState(c.env, c.uid, 'ainp', { ...d, x }); return reply(c, '🌐 Send the <b>network</b> (example: <code>TRC20</code>) or <code>-</code> to skip:'); }
      const pms = await getPMs(c.env);
      const id = 'm' + rnd(3);
      pms.push({ id, name: x.name, value: x.value, network: text === '-' ? '' : clip(text, 40), note: '', icon: '💳', min: 0, max: 0, on: 1 });
      await setPMs(c.env, pms);
      await clearState(c.env, c.uid); c.mid = null;
      await reply(c, '✅ Payment method added and enabled.');
      return adminPM(c, id);
    }
    case 'pmf': {
      const [id, f] = d.x;
      const pms = await getPMs(c.env); const m = pms.find((z) => z.id === id);
      if (!m) return back();
      if (f === 'min' || f === 'max') { const n = parseNum(text); if (!(n >= 0)) return bad('Send a number (0 = default).'); m[f] = round4(n); }
      else if (f === 'icon') m.icon = text === '-' ? '💳' : clip(text, 8);
      else if (f === 'note' || f === 'network') m[f] = text === '-' ? '' : clip(text, 300);
      else { if (!text) return bad('Cannot be empty.'); m[f] = clip(text, 250); }
      await setPMs(c.env, pms); return back('✅ Saved.');
    }
    case 'ufind': {
      let u = null;
      if (/^\d+$/.test(text)) u = await getUser(c.env, +text);
      else u = await q1(c.env, 'SELECT * FROM atl_users WHERE LOWER(username)=?', text.replace(/^@/, '').toLowerCase());
      if (!u) return bad('User not found. Try again or /cancel.');
      await clearState(c.env, c.uid); c.mid = null; return adminUser(c, u.id);
    }
    case 'uadd': case 'ucut': {
      const n = round4(parseNum(text)); const id = d.x;
      if (!(n > 0)) return bad('Send a positive amount.');
      const u = await getUser(c.env, id); if (!u) return back('User not found.');
      if (d.t === 'uadd') {
        await credit(c.env, id, n, 'admin_add', 'Added by admin');
        sendMsg(c.env, id, `💰 <b>${money(n)}</b> has been added to your wallet by the admin.`, [[B('💳 My Balance', 'u:bal', 'success')]]).catch(() => {});
      } else {
        const cut = Math.min(n, u.balance);
        await credit(c.env, id, -cut, 'admin_deduct', 'Deducted by admin');
        sendMsg(c.env, id, `➖ <b>${money(cut)}</b> was deducted from your wallet by the admin.`).catch(() => {});
      }
      await clearState(c.env, c.uid); c.mid = null; await reply(c, '✅ Done.'); return adminUser(c, id);
    }
    case 'umsg': {
      const r = await tgRaw(c.env, 'copyMessage', { chat_id: d.x, from_chat_id: msg.chat.id, message_id: msg.message_id });
      await clearState(c.env, c.uid); c.mid = null;
      await reply(c, r.ok ? '✅ Message sent.' : `❌ Could not send: ${esc(r.description || '')}`);
      return adminUser(c, d.x);
    }
    case 'dpno': {
      const r = await rejectDeposit(c, d.x, c.uid, text === '-' ? '' : clip(text, 300));
      await clearState(c.env, c.uid); c.mid = null;
      await reply(c, r.ok ? `❌ Deposit #${d.x} rejected.` : `⚠️ ${r.err}`);
      return adminDepView(c, d.x);
    }
    case 'stk': {
      let raw = text;
      if (msg.document) { raw = await downloadFile(c.env, msg.document.file_id); if (raw == null) return bad('Could not read the file.'); }
      const items = splitItems(raw, d.x.mode);
      if (!items.length) return bad('No items found. Send text or a .txt file.');
      const n = await addStock(c, d.x.pid, items);
      c.waitUntil(restockNotify(c, d.x.pid, n));
      await clearState(c.env, c.uid); c.mid = null;
      await reply(c, `✅ Added <b>${n}</b> items to stock.`);
      return adminStock(c, d.x.pid);
    }
    case 'bcmsg': {
      await clearState(c.env, c.uid);
      const key = rnd(3);
      await kvSet(c.env, 'bcdraft', { from: msg.chat.id, mid: msg.message_id, key, by: c.uid });
      const all = (await q1(c.env, 'SELECT COUNT(*) n FROM atl_users WHERE banned=0')).n;
      const buy = (await q1(c.env, 'SELECT COUNT(*) n FROM atl_users WHERE banned=0 AND EXISTS(SELECT 1 FROM atl_orders o WHERE o.user_id=atl_users.id)')).n;
      const act = (await q1(c.env, `SELECT COUNT(*) n FROM atl_users WHERE banned=0 AND last_seen>=?`, now() - 30 * 86400)).n;
      await reply(c, `👆 <b>Preview above.</b> Who should receive it?`, [
        [B(`👥 All users (${all})`, `a:bcgo:all:${key}`, 'success')],
        [B(`🛒 Buyers only (${buy})`, `a:bcgo:buy:${key}`, 'primary')],
        [B(`🔥 Active 30 days (${act})`, `a:bcgo:act:${key}`, 'primary')],
        [B('❌ Cancel', 'a:bc', 'danger')]
      ]);
      return;
    }
    case 'adma': {
      if (!/^\d{5,15}$/.test(text)) return bad('Send a numeric Telegram ID.');
      if (!c.cfg.admins.map(String).includes(text)) c.cfg.admins.push(text);
      await saveCfg(c); return back('✅ Admin added.');
    }
    case 'ofind': {
      let o = null;
      if (/^\d+$/.test(text)) {
        const rows = await qa(c.env, 'SELECT id FROM atl_orders WHERE user_id=? ORDER BY id DESC LIMIT 1', +text);
        if (rows[0]) { await clearState(c.env, c.uid); c.mid = null; return adminUserOrders(c, +text); }
      }
      o = await q1(c.env, 'SELECT id FROM atl_orders WHERE UPPER(no)=?', text.toUpperCase());
      if (!o) return bad('Order not found. Send an order number (ORD-…) or a user ID.');
      await clearState(c.env, c.uid); c.mid = null; return adminOrder(c, o.id);
    }
    default: return adminInput2(c, st, msg);
  }
}

// ---------- admin callback router
async function adminCb(c, p) {
  if (!isAdmin(c, c.uid)) return;
  const [a, x, y, z, w] = p;
  await clearState(c.env, c.uid);
  const env = c.env;
  switch (a) {
    case 'home': return adminHome(c);
    case 'stats': return adminStats(c);
    case 'open': c.cfg.open = c.cfg.open ? 0 : 1; await saveCfg(c); return adminHome(c);
    case 'tg': { // toggle cfg flag
      c.cfg[x] = c.cfg[x] ? 0 : 1; await saveCfg(c);
      return { ref_on: adminRef, api_on: adminApi, api_orders_on: adminApi, notify_sales: adminSettings }[x](c);
    }
    case 'cn': { // cn:key:min:max:back...  (back = remaining parts joined)
      const back = p.slice(4).join(':');
      return ask(c, 'cn', x, `🔢 Send a number for <b>${esc(x)}</b>\nCurrent: <code>${esc(c.cfg[x])}</code>  (range ${y} – ${z})`, back, [+y, +z]);
    }
    case 'cs': {
      const back = p.slice(2).join(':');
      const extra = { community_url: '\n(send <code>-</code> to remove the button)', api_host: '\n(send <code>-</code> to clear)', tz: '\nExample: <code>Asia/Dhaka</code>' }[x] || '';
      return ask(c, 'cs', x, `✏️ Send new value for <b>${esc(x)}</b>\nCurrent: <code>${esc(c.cfg[x] || '—')}</code>${extra}`, back);
    }
    // users
    case 'users': return adminUsers(c);
    case 'ul': return adminUserList(c, x, +y || 0);
    case 'ufind': return ask(c, 'ufind', '', '🔍 Send the user <b>ID</b> or <b>@username</b>:', 'a:users');
    case 'u': return adminUser(c, +x);
    case 'ub': { const u = await getUser(env, +x); if (u) await qr(env, 'UPDATE atl_users SET banned=? WHERE id=?', u.banned ? 0 : 1, +x); return adminUser(c, +x); }
    case 'uadd': return ask(c, 'uadd', '', `➕ Send the amount (${CUR}) to <b>add</b> to user <code>${x}</code>:`, `a:u:${x}`, +x);
    case 'ucut': return ask(c, 'ucut', '', `➖ Send the amount (${CUR}) to <b>deduct</b> from user <code>${x}</code>:`, `a:u:${x}`, +x);
    case 'umsg': return ask(c, 'umsg', '', `✉️ Send the message (any type) for user <code>${x}</code>:`, `a:u:${x}`, +x);
    case 'uord': return adminUserOrders(c, +x);
    case 'udep': return adminUserDeps(c, +x);
    case 'ukey': await qr(env, 'UPDATE atl_users SET api_hash=NULL, api_mask=NULL WHERE id=?', +x); sendMsg(env, +x, '🔐 Your API key was revoked by the admin.').catch(() => {}); return adminUser(c, +x);
    // products
    case 'prods': return adminProducts(c);
    case 'p': return adminProduct(c, +x);
    case 'pn': return ask(c, 'pn', '', '➕ <b>New product</b>\nSend the product <b>name</b>:', 'a:prods', { step: 0 });
    case 'pe': { const names = { name: 'name', price: 'price (USDT)', icon: 'icon emoji', description: 'description', warranty: 'warranty text', guide: 'instructions', duration: 'duration in days (0 = none; used for renew reminders)', free_cfg: 'free-offer rules (only used when price is 0)' }; return ask(c, 'pf', '', `✏️ Send the new <b>${names[x]}</b>${['description', 'warranty', 'guide'].includes(x) ? '\n(send <code>-</code> to clear)' : ''}${x === 'free_cfg' ? '\n\nFormat: <code>join=1 invite=3 deposit=5 buys=1 new=7 first=100 freq=once</code>\n• join = must be in your channel (1/0)\n• invite = friends invited • deposit = total deposited\n• buys = purchases made • new = account age limit (days)\n• first = first N customers only • freq = once / daily / weekly\nSend only the parts you want to change; <code>0</code> disables a rule.' : ''}`, `a:p:${y}`, [+y, x]); }
    case 'pcs': return showA(c, '🌈 Choose the product colour:', [[B('🟢 Green', `a:pcol:${x}:green`, 'success'), B('🔵 Blue', `a:pcol:${x}:blue`, 'primary')], [B('🔴 Red', `a:pcol:${x}:red`, 'danger'), B('🟣 Purple', `a:pcol:${x}:purple`)], aBack(`a:p:${x}`)]);
    case 'pcol': await qr(env, 'UPDATE atl_products SET color=? WHERE id=?', y, +x); return adminProduct(c, +x);
    case 'ph': await qr(env, 'UPDATE atl_products SET hidden=1-hidden WHERE id=?', +x); return adminProduct(c, +x);
    case 'pm': await moveSorted(env, 'atl_products', +y, x); return adminProduct(c, +y);
    case 'pc': {
      const p = await getProduct(env, +x); if (!p) return adminProducts(c);
      const mx = (await q1(env, 'SELECT COALESCE(MAX(sort),0) m FROM atl_products')).m;
      const r = await qr(env, 'INSERT INTO atl_products(name,price,icon,color,description,warranty,guide,hidden,sort,created) VALUES(?,?,?,?,?,?,?,1,?,?)', p.name + ' (copy)', p.price, p.icon, p.color, p.description, p.warranty, p.guide, mx + 1, now());
      return adminProduct(c, r.meta.last_row_id);
    }
    case 'px': return showA(c, '🗑 <b>Delete this product and its unsold stock?</b>\nPast orders are kept.', [[B('✅ Yes, delete', `a:pxy:${x}`, 'danger'), B('❌ No', `a:p:${x}`, 'success')]]);
    case 'pxy': await env.DB.batch([P(env, 'DELETE FROM atl_stock WHERE product_id=? AND sold=0', +x), P(env, 'DELETE FROM atl_products WHERE id=?', +x)]); return adminProducts(c);
    // stock
    case 'stk': return adminStockList(c);
    case 'sk': return adminStock(c, +x);
    case 'ska': return showA(c, '➕ <b>Add stock</b>\nHow are the items written?\n\n<b>Line by line</b> — each line is one item.\n<b>Blocks</b> — each item can have several lines; separate items with a line containing <code>---</code>.', [[B('📃 Line by line', `a:skm:${x}:l`, 'primary')], [B('🧱 Blocks split by ---', `a:skm:${x}:b`, 'primary')], aBack(`a:sk:${x}`)]);
    case 'skm': { await ask(c, 'stk', '', '📥 Send the stock now — as <b>text</b> or upload a <b>.txt file</b>.', `a:sk:${x}`, { pid: +x, mode: y }); return; }
    case 'skv': {
      const rows = await qa(env, 'SELECT data FROM atl_stock WHERE product_id=? AND sold=0 ORDER BY id LIMIT 15', +x);
      return showA(c, `👁 <b>Next unsold items</b>\n\n${rows.length ? rows.map((r) => `<code>${esc(clip(r.data, 120))}</code>`).join('\n') : 'Empty.'}`, [aBack(`a:sk:${x}`)]);
    }
    case 'skx': {
      const rows = await qa(env, 'SELECT data FROM atl_stock WHERE product_id=? AND sold=0 ORDER BY id', +x);
      await sendDoc(env, c.chat, `stock-${x}.txt`, rows.map((r) => r.data).join('\n') || 'empty');
      return adminStock(c, +x);
    }
    case 'skd': return showA(c, '🗑 <b>Delete ALL unsold stock of this product?</b>', [[B('✅ Yes, delete', `a:skdy:${x}`, 'danger'), B('❌ No', `a:sk:${x}`, 'success')]]);
    case 'skdy': await qr(env, 'DELETE FROM atl_stock WHERE product_id=? AND sold=0', +x); return adminStock(c, +x);
    // deposits
    case 'dps': return adminDeposits(c);
    case 'dpl': return adminDepList(c, x, +y || 0);
    case 'dpv': return adminDepView(c, +x);
    case 'dpimg': {
      const d = await q1(env, 'SELECT file_id FROM atl_deposits WHERE id=?', +x);
      if (d && d.file_id) { const [k, fid] = d.file_id.split(/:(.+)/); await tg(env, k === 'photo' ? 'sendPhoto' : 'sendDocument', { chat_id: c.chat, [k === 'photo' ? 'photo' : 'document']: fid }); }
      return;
    }
    case 'dpok': {
      const r = await approveDeposit(c, +x, c.uid);
      if (!r.ok) return showA(c, `⚠️ ${r.err}`, [aBack('a:dps')]);
      return showA(c, `✅ <b>Deposit #${x} approved</b>\n💰 ${money(r.d.amount)} credited to <code>${r.d.user_id}</code>.`, [[B('💸 Deposits', 'a:dps')]]);
    }
    case 'dpno': return ask(c, 'dpno', '', `❌ Reject deposit #${x}.\nSend a <b>reason</b> for the user (or <code>-</code> for none):`, `a:dpv:${x}`, +x);
    // orders
    case 'ords': return adminOrders(c, +x || 0);
    case 'ofind': return ask(c, 'ofind', '', '🔍 Send an <b>order number</b> (ORD-…) or a <b>user ID</b>:', 'a:ords:0');
    case 'o': return adminOrder(c, +x);
    case 'ors': {
      const o = await q1(env, 'SELECT * FROM atl_orders WHERE id=?', +x);
      if (o) await deliver(env, o.user_id, o, await q1(env, 'SELECT * FROM atl_products WHERE id=?', o.product_id));
      return adminOrder(c, +x);
    }
    case 'orf': return showA(c, '↩️ <b>Refund this order?</b>\nThe total goes back to the user\'s wallet. Stock is not restored.', [[B('✅ Yes, refund', `a:orfy:${x}`, 'danger'), B('❌ No', `a:o:${x}`, 'success')]]);
    case 'orfy': {
      const o = await q1(env, 'SELECT * FROM atl_orders WHERE id=?', +x);
      if (o) {
        const r = await qr(env, 'UPDATE atl_orders SET refunded=1, status=? WHERE id=? AND refunded=0', 'refunded', +x);
        if (r.meta && r.meta.changes > 0) {
          await credit(env, o.user_id, o.total, 'refund', `Refund ${o.no}`);
          sendMsg(env, o.user_id, `↩️ <b>Order refunded</b>\n🧾 <code>${esc(o.no)}</code>\n💰 <b>${money(o.total)}</b> was returned to your wallet.`).catch(() => {});
        }
      }
      return adminOrder(c, +x);
    }
    // payment methods
    case 'pms': return adminPMs(c);
    case 'pmv': return adminPM(c, x);
    case 'pmn': return ask(c, 'pmn', '', '➕ <b>New payment method</b>\nSend the display <b>name</b> (example: <code>Binance (USDT)</code>):', 'a:pms', { step: 0 });
    case 'pmf': { const nm = { name: 'name', value: 'address / account ID', network: 'network', note: 'note shown to users', min: 'minimum amount', max: 'maximum amount', icon: 'icon emoji' }; return ask(c, 'pmf', '', `✏️ Send the new <b>${nm[x]}</b>${['network', 'note'].includes(x) ? '\n(send <code>-</code> to clear)' : ''}`, `a:pmv:${y}`, [y, x]); }
    case 'pmt': { const pms = await getPMs(env); const m = pms.find((q) => q.id === x); if (m) { m.on = m.on ? 0 : 1; await setPMs(env, pms); } return adminPM(c, x);
    }
    case 'pmm': { const pms = await getPMs(env); const i = pms.findIndex((q) => q.id === y); const j = x === 'u' ? i - 1 : i + 1; if (i >= 0 && j >= 0 && j < pms.length) { [pms[i], pms[j]] = [pms[j], pms[i]]; await setPMs(env, pms); } return adminPM(c, y); }
    case 'pmx': return showA(c, '🗑 <b>Delete this payment method?</b>', [[B('✅ Yes, delete', `a:pmxy:${x}`, 'danger'), B('❌ No', `a:pmv:${x}`, 'success')]]);
    case 'pmxy': await setPMs(env, (await getPMs(env)).filter((q) => q.id !== x)); return adminPMs(c);
    // referral / api / settings / texts
    case 'ref': return adminRef(c);
    case 'reft': return adminRefTop(c);
    case 'api': return adminApi(c);
    case 'apil': return adminApiList(c, +x || 0);
    case 'set': return adminSettings(c);
    case 'txt': return adminTexts(c);
    case 'lbls': return adminLabels(c);
    case 'lb': return ask(c, 'lbl', x, `🔘 Send the new label for <b>${esc(LBL_DEFAULT[x])}</b>\nCurrent: ${esc(lbl(c, x))}\n(send <code>-</code> to reset)`, 'a:lbls');
    case 'lbr': c.cfg.lbl = {}; await saveCfg(c); return adminLabels(c);
    // admins
    case 'adm': return adminAdmins(c);
    case 'adma': if (!isOwner(c, c.uid)) return; return ask(c, 'adma', '', '➕ Send the numeric Telegram ID of the new admin:', 'a:adm');
    case 'admr': if (!isOwner(c, c.uid)) return; c.cfg.admins = c.cfg.admins.filter((q) => String(q) !== x); await saveCfg(c); return adminAdmins(c);
    // broadcast
    case 'bc': return adminBc(c);
    case 'bcn': return ask(c, 'bcmsg', '', '📣 Send the message you want to broadcast (text, photo, video, document… anything).', 'a:bc');
    case 'bcgo': {
      const dr = await kvGet(env, 'bcdraft', null);
      if (!dr || dr.key !== y) return showA(c, '⚠️ Draft expired. Start again.', [aBack('a:bc')]);
      const cur = await kvGet(env, 'bc', null);
      if (cur && cur.status === 'running') return showA(c, '⚠️ Another broadcast is still running.', [[B('📣 Broadcast', 'a:bc')]]);
      const total = (await q1(env, `SELECT COUNT(*) n FROM atl_users WHERE banned=0 ${bcWhere(x)}`)).n;
      await kvSet(env, 'bc', { from: dr.from, mid: dr.mid, f: x, last: 0, sent: 0, fail: 0, total, status: 'running', started: now(), by: c.uid });
      await showA(c, `🚀 <b>Broadcast started</b> to ${total} users.\nYou will get a message when it finishes.`, [[B('📣 Status', 'a:bc')]]);
      const n = +(env.BC_BATCH || 40);
      const r = await bcStep(env, n);
      if (r.more) kickBc(c);
      return;
    }
    case 'bcstop': { const j = await kvGet(env, 'bc', null); if (j && j.status === 'running') { j.status = 'stopped'; await kvSet(env, 'bc', j); } return adminBc(c); }
    // backup
    case 'bk': return adminBackup(c);
    case 'ex': await doExport(c, x); return;
    default: return adminCb2(c, p);
  }
}

// =====================================================================
//  AUTOMATIC CRYPTO PAYMENT VERIFICATION
//  USDT on BSC / Polygon / Arbitrum / Optimism / Base / Solana, and BTC.
//  The Worker NEVER holds a private key: it only READS the blockchain
//  (public RPC / mempool.space) and compares what it finds with the
//  customer's own open request (unique amount tail per request).
// =====================================================================
const AP = {
  // Please double-check every contract against https://tether.to/en/supported-protocols/ before going live.
  METHODS: {
    usdt_bsc: { kind: 'evm', chain: 'bsc', name: 'BNB Smart Chain (BEP20)', sym: 'USDT', token: '0x55d398326f99059fF775485246999027B3197955', dec: 18, conf: 15, rpc: ['https://bsc-dataseed.binance.org', 'https://bsc-dataseed1.defibit.io'], env: 'RPC_BSC' },
    usdt_polygon: { kind: 'evm', chain: 'polygon', name: 'Polygon', sym: 'USDT', token: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F', dec: 6, conf: 30, rpc: ['https://polygon-rpc.com', 'https://polygon-bor-rpc.publicnode.com'], env: 'RPC_POLYGON' },
    usdt_arbitrum: { kind: 'evm', chain: 'arbitrum', name: 'Arbitrum One', sym: 'USDT', token: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', dec: 6, conf: 10, rpc: ['https://arb1.arbitrum.io/rpc', 'https://arbitrum-one-rpc.publicnode.com'], env: 'RPC_ARBITRUM' },
    usdt_optimism: { kind: 'evm', chain: 'optimism', name: 'Optimism', sym: 'USDT', token: '0x94b008aA00579c1307B0EF2c499aD98a8ce58e58', dec: 6, conf: 10, rpc: ['https://mainnet.optimism.io', 'https://optimism-rpc.publicnode.com'], env: 'RPC_OPTIMISM' },
    usdt_base: { kind: 'evm', chain: 'base', name: 'Base', sym: 'USDT', token: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', dec: 6, conf: 10, rpc: ['https://mainnet.base.org', 'https://base-rpc.publicnode.com'], env: 'RPC_BASE' },
    usdt_solana: { kind: 'sol', chain: 'solana', name: 'Solana', sym: 'USDT', token: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', dec: 6, conf: 0, rpc: ['https://api.mainnet-beta.solana.com'], env: 'RPC_SOLANA' },
    btc: { kind: 'btc', chain: 'bitcoin', name: 'Bitcoin', sym: 'BTC', token: '', dec: 8, conf: 2, rpc: ['https://mempool.space/api'], env: 'RPC_BTC' }
  },
  TRANSFER_TOPIC: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
  BTC_LOCK_MIN: 30,
  MAX_AGE_SEC: 86400,
  TOL_USDT: 0.00005
};
const AP_THROTTLE = new Map();
let BTC_PRICE = { v: 0, at: 0 };
const apDef = (k) => AP.METHODS[k] || null;
const apCfg = (c) => ({ on: 1, dry: 0, min: 1, tx: 20, fresh: 5, user_day: 50, shop_day: 300, ttl: 15, conf: {}, ...(c.cfg.ap || {}) });
const apConfNeeded = (c, key) => { const v = Number(apCfg(c).conf[key]); return Number.isFinite(v) && v >= 0 ? v : AP.METHODS[key].conf; };
async function apPM(c, key) { return (await getPMs(c.env)).find((m) => m.auto === key && m.on && m.value) || null; }
async function apActive(c, key) { return !!(apDef(key) && apCfg(c).on && (await apPM(c, key))); }
async function apLog(env, uid, rid, method, txid, result, detail) {
  try {
    await qr(env, 'INSERT INTO atl_ap_log(ts,user_id,req_id,method,txid,result,detail) VALUES(?,?,?,?,?,?,?)', now(), uid || null, rid || null, method || null, clip(String(txid || ''), 140), result, clip(String(detail || ''), 300));
    if (Math.random() < 0.02) await qr(env, 'DELETE FROM atl_ap_log WHERE ts<?', now() - 60 * 86400);
  } catch (e) { console.error('apLog', e); }
}
async function apAlert(c, text, key) {
  try {
    if (key) { const last = AP_THROTTLE.get(key) || 0; if (Date.now() - last < 600000) return; AP_THROTTLE.set(key, Date.now()); }
    await notifyAdmins(c, text);
  } catch (e) { console.error('apAlert', e); }
}
// ---- rate limit: 5 failures / 10 min -> 10 min block, then 1 hour
async function apBlockedFor(env, uid) {
  const r = await q1(env, 'SELECT blocked_until FROM atl_ap_rl WHERE user_id=?', uid);
  const left = r ? Number(r.blocked_until) - now() : 0;
  return left > 0 ? left : 0;
}
async function apFailed(c, uid) {
  const t = now();
  const r = await q1(c.env, 'SELECT fails,first_ts,strikes FROM atl_ap_rl WHERE user_id=?', uid);
  let fails = r ? Number(r.fails) : 0, first = r ? Number(r.first_ts) : 0, strikes = r ? Number(r.strikes) : 0;
  if (!first || t - first > 600) { fails = 0; first = t; }
  fails += 1;
  let until = 0;
  if (fails >= 5) { strikes += 1; until = t + (strikes >= 2 ? 3600 : 600); fails = 0; first = 0; }
  await qr(c.env, `INSERT INTO atl_ap_rl(user_id,fails,first_ts,blocked_until,strikes) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET fails=excluded.fails, first_ts=excluded.first_ts, blocked_until=CASE WHEN excluded.blocked_until>0 THEN excluded.blocked_until ELSE atl_ap_rl.blocked_until END, strikes=excluded.strikes`, uid, fails, first, until, strikes);
  if (until) await apAlert(c, `⛔ <b>Auto payment: user blocked</b>\nUser <code>${uid}</code> failed 5 verifications. Blocked for ${strikes >= 2 ? '1 hour' : '10 minutes'} (strike ${strikes}).`, 'block:' + uid);
}
const apSucceeded = (env, uid) => qr(env, 'UPDATE atl_ap_rl SET fails=0, first_ts=0 WHERE user_id=?', uid);

// ---- chain readers (read only)
const apRpcUrls = (env, m) => { const own = env && env[m.env] ? String(env[m.env]).trim() : ''; return own ? [own].concat(m.rpc) : m.rpc; };
async function apJson(url, init) {
  const res = await fetch(url, Object.assign({ signal: AbortSignal.timeout(9000) }, init || {}));
  if (res && typeof res.ok === 'boolean' && !res.ok && res.status !== 404) throw new Error('http ' + res.status);
  return res;
}
async function apRpc(env, m, method, params) {
  let last = null;
  for (const url of apRpcUrls(env, m)) {
    try {
      const res = await apJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      const d = await res.json();
      if (d && d.error) throw new Error('rpc error ' + (d.error.code || ''));
      if (d && 'result' in d) return d.result;
      throw new Error('bad rpc reply');
    } catch (e) { last = e; }
  }
  throw last || new Error('rpc failed');
}
function apHexToUsd(hex, dec) {
  let raw; try { raw = BigInt(hex); } catch { return 0; }
  const micro = dec > 6 ? raw / (10n ** BigInt(dec - 6)) : raw * (10n ** BigInt(6 - dec));
  return Number(micro) / 1e6;
}
async function apEvm(env, m, txid, address) {
  const rc = await apRpc(env, m, 'eth_getTransactionReceipt', [txid]);
  if (!rc) { const t0 = await apRpc(env, m, 'eth_getTransactionByHash', [txid]); return t0 ? { code: 'wait', conf: 0 } : { code: 'not_found' }; }
  if (rc.status !== '0x1') return { code: 'failed_tx' };
  const toTopic = '0x' + '0'.repeat(24) + String(address).toLowerCase().replace(/^0x/, '');
  let total = 0;
  for (const l of rc.logs || []) {
    if (String(l.address).toLowerCase() !== m.token.toLowerCase()) continue;
    if (!l.topics || l.topics.length !== 3 || String(l.topics[0]).toLowerCase() !== AP.TRANSFER_TOPIC) continue;
    if (String(l.topics[2]).toLowerCase() !== toTopic) continue;
    total += apHexToUsd(l.data, m.dec);
  }
  total = Math.round(total * 1e6) / 1e6;
  if (!(total > 0)) return { code: 'wrong_target' };
  const head = BigInt(await apRpc(env, m, 'eth_blockNumber', []));
  const conf = Number(head - BigInt(rc.blockNumber) + 1n);
  const blk = await apRpc(env, m, 'eth_getBlockByNumber', [rc.blockNumber, false]);
  const ts = blk && blk.timestamp ? parseInt(blk.timestamp, 16) : 0;
  return { code: 'found', amount: total, conf, ts };
}
async function apSol(env, m, txid, address) {
  const opts = { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'finalized' };
  const tr = await apRpc(env, m, 'getTransaction', [txid, opts]);
  if (!tr) { const t2 = await apRpc(env, m, 'getTransaction', [txid, Object.assign({}, opts, { commitment: 'confirmed' })]); return t2 ? { code: 'wait', conf: 0 } : { code: 'not_found' }; }
  if (!tr.meta || tr.meta.err) return { code: 'failed_tx' };
  const pre = tr.meta.preTokenBalances || [], post = tr.meta.postTokenBalances || [];
  let delta = 0n;
  for (const p of post) {
    if (p.mint !== m.token || p.owner !== address) continue;
    const before = pre.find((x) => x.accountIndex === p.accountIndex);
    const a = BigInt((p.uiTokenAmount && p.uiTokenAmount.amount) || '0');
    const b = before ? BigInt((before.uiTokenAmount && before.uiTokenAmount.amount) || '0') : 0n;
    if (a > b) delta += a - b;
  }
  if (!(delta > 0n)) return { code: 'wrong_target' };
  return { code: 'found', amount: Number(delta) / 1e6, conf: 9999, ts: Number(tr.blockTime) || 0 };
}
async function apBtc(env, m, txid, address) {
  const base = apRpcUrls(env, m)[0].replace(/\/$/, '');
  const res = await apJson(base + '/tx/' + txid);
  if (res.status === 404) return { code: 'not_found' };
  const d = await res.json();
  if (!d || !Array.isArray(d.vout)) return { code: 'not_found' };
  const lower = String(address).toLowerCase().startsWith('bc1');
  const want = lower ? String(address).toLowerCase() : String(address);
  let sats = 0;
  for (const o of d.vout) { const a = o.scriptpubkey_address; if (!a) continue; if ((lower ? String(a).toLowerCase() : a) === want) sats += Number(o.value) || 0; }
  if (!(sats > 0)) return { code: 'wrong_target' };
  if (!d.status || !d.status.confirmed) return { code: 'wait', conf: 0 };
  const tip = parseInt(await (await apJson(base + '/blocks/tip/height')).text(), 10);
  const conf = Number.isFinite(tip) ? tip - Number(d.status.block_height) + 1 : 0;
  return { code: 'found', sats, amount: sats / 1e8, conf, ts: Number(d.status.block_time) || 0 };
}
async function apBtcPrice() {
  if (BTC_PRICE.v > 0 && Date.now() - BTC_PRICE.at < 60000) return BTC_PRICE.v;
  let v = 0;
  try { v = Number((await (await apJson('https://mempool.space/api/v1/prices')).json()).USD); } catch {}
  if (!(v > 1000)) { try { v = Number((await (await apJson('https://api.coinbase.com/v2/prices/BTC-USD/spot')).json()).data.amount); } catch {} }
  if (!(v > 1000 && v < 10000000)) throw new Error('no btc price');
  BTC_PRICE = { v, at: Date.now() };
  return v;
}
function apTxFormat(m, raw) {
  const s = String(raw || '').trim();
  if (m.kind === 'evm') { const x = s.match(/0x[a-fA-F0-9]{64}/); return x ? x[0].toLowerCase() : ''; }
  if (m.kind === 'btc') { const x = s.match(/\b[a-fA-F0-9]{64}\b/); return x ? x[0].toLowerCase() : ''; }
  const x = s.match(/[1-9A-HJ-NP-Za-km-z]{80,90}/); return x ? x[0] : '';
}

// ---- requests (unique tail per open request)
async function apCreateRequest(c, pm, key, baseUsd) {
  const env = c.env, m = apDef(key);
  if (!m || !pm || !pm.value) throw new Error('method unavailable');
  const t = now();
  await qr(env, `UPDATE atl_ap_req SET status='expired' WHERE status='open' AND expires<?`, t);
  const base = round2(baseUsd);
  const same = await q1(env, `SELECT * FROM atl_ap_req WHERE user_id=? AND method=? AND status='open' AND base=? AND address=? ORDER BY id DESC LIMIT 1`, c.uid, key, base, pm.value);
  if (same) return same;
  const open = await qa(env, `SELECT id FROM atl_ap_req WHERE user_id=? AND status='open' ORDER BY id`, c.uid);
  while (open.length >= 3) { const o = open.shift(); await qr(env, `UPDATE atl_ap_req SET status='expired' WHERE id=? AND status='open'`, o.id); }
  let rate = 0;
  if (m.kind === 'btc') rate = await apBtcPrice();
  const ttl = apCfg(c).ttl * 60;
  for (let i = 0; i < 25; i++) {
    const k = 1 + Math.floor(Math.random() * 99);
    let expected, native;
    if (m.kind === 'btc') { const sats = Math.ceil((base / rate) * 1e8) + k; native = (sats / 1e8).toFixed(8); expected = round4((sats * rate) / 1e8); }
    else { expected = round4(base + k / 10000); native = expected.toFixed(4); }
    try {
      const rows = await qa(env, `INSERT INTO atl_ap_req(user_id,method,address,base,expected,native,rate,pid,status,created,expires) VALUES(?,?,?,?,?,?,?,0,'open',?,?) RETURNING *`, c.uid, key, pm.value, base, expected, native, rate, t, t + ttl);
      if (rows.length) return rows[0];
    } catch (e) { if (!/UNIQUE/i.test(String((e && e.message) || e))) throw e; }
  }
  throw new Error('no free amount');
}

// ---- the one place that decides and credits
// returns { code: ok | wait | fail | blocked | review | expired | off | dry, ... }
async function apVerify(c, uid, reqId, txRaw, opts) {
  opts = opts || {};
  const env = c.env, cfg = apCfg(c);
  const req = await q1(env, 'SELECT * FROM atl_ap_req WHERE id=? AND user_id=?', Number(reqId) || 0, uid);
  if (!req) return { code: 'fail', why: 'none' };
  const m = apDef(req.method);
  if (!m || !(await apActive(c, req.method))) return { code: 'off' };
  const left = opts.force ? 0 : await apBlockedFor(env, uid);
  if (left > 0) return { code: 'blocked', min: Math.max(1, Math.ceil(left / 60)) };
  if (req.status === 'done') return { code: 'fail', why: 'dup' };
  if (req.status !== 'open' || Number(req.expires) < now()) { await qr(env, `UPDATE atl_ap_req SET status='expired' WHERE id=? AND status='open'`, req.id); return { code: 'expired' }; }
  const txid = apTxFormat(m, txRaw);
  const fail = async (why, detail) => { await apLog(env, uid, req.id, req.method, txid || txRaw, 'fail:' + why, detail); await apFailed(c, uid); return { code: 'fail', why }; };
  if (!txid) return fail('format', 'bad txid format');
  if (await q1(env, 'SELECT 1 x FROM atl_ap_tx WHERE chain=? AND txid=?', m.chain, txid)) return fail('dup', 'txid already used');
  let r;
  try {
    r = m.kind === 'evm' ? await apEvm(env, m, txid, req.address) : m.kind === 'sol' ? await apSol(env, m, txid, req.address) : await apBtc(env, m, txid, req.address);
  } catch (e) {
    await apLog(env, uid, req.id, req.method, txid, 'api_error', String((e && e.message) || e));
    await apAlert(c, `⚠️ <b>Auto payment: chain API error</b>\n${esc(m.name)}: could not read the blockchain. Nothing was credited.`, 'api:' + req.method);
    return { code: 'wait', why: 'api' };
  }
  const need = apConfNeeded(c, req.method);
  if (r.code === 'wait') { await apLog(env, uid, req.id, req.method, txid, 'wait', 'conf ' + (r.conf || 0)); return { code: 'wait', conf: r.conf || 0, need }; }
  if (r.code !== 'found') return fail(r.code, r.code);
  if (r.conf < need) { await apLog(env, uid, req.id, req.method, txid, 'wait', `conf ${r.conf}/${need}`); return { code: 'wait', conf: r.conf, need }; }
  const t = now();
  if (!r.ts || t - r.ts > AP.MAX_AGE_SEC) return fail('old', 'tx older than 24h');
  if (r.ts < Number(req.created) - (m.kind === 'btc' ? 3600 : 15)) return fail('before_request', 'tx predates request');
  let usd;
  const baseUsd = round2(req.base);
  if (m.kind === 'btc') {
    let rate = Number(req.rate);
    if (t > Number(req.created) + (AP.BTC_LOCK_MIN + 60) * 60) { try { rate = Math.min(rate, await apBtcPrice()); } catch { return { code: 'wait', why: 'api' }; } }
    if (Math.abs(r.amount - Number(req.native)) > 0.5e-8) return fail('mismatch', `btc ${r.amount} expected ${req.native}`);
    usd = Math.min(baseUsd, Math.floor(r.amount * rate * 100 + 1e-6) / 100);
  } else {
    if (Math.abs(r.amount - Number(req.expected)) > AP.TOL_USDT) return fail('mismatch', `got ${r.amount} expected ${req.expected}`);
    usd = baseUsd;
  }
  if (!(usd >= 0.01)) return fail('small', 'amount too small');
  if (usd < cfg.min) return fail('below_min', 'below minimum');
  const u = await getUser(env, uid);
  const isNew = !u || !u.joined || t - u.joined < 7 * 86400;
  const day = await q1(env, `SELECT COALESCE(SUM(CASE WHEN user_id=? THEN amount ELSE 0 END),0) u, COALESCE(SUM(amount),0) s FROM atl_ap_tx WHERE status='credited' AND created>=?`, uid, t - 86400);
  let reason = '';
  if (usd > cfg.tx) reason = `above the per-payment limit (${money(cfg.tx)})`;
  else if (isNew && usd > cfg.fresh) reason = `new account limit (${money(cfg.fresh)})`;
  else if (Number(day.u) + usd > cfg.user_day) reason = `daily user limit (${money(cfg.user_day)})`;
  else if (Number(day.s) + usd > cfg.shop_day) reason = `daily shop limit (${money(cfg.shop_day)})`;
  const tok = rnd(12);
  if (cfg.dry) {
    await apLog(env, uid, req.id, req.method, txid, 'dry', `would credit ${usd}${reason ? ' (review: ' + reason + ')' : ''}`);
    await apAlert(c, `🧪 <b>DRY RUN</b> (nothing credited)\nUser <code>${uid}</code> — ${esc(m.name)} — ${money(usd)}${reason ? `\nWould go to manual review: ${esc(reason)}` : ''}\nTX: <code>${esc(txid)}</code>`);
    return { code: 'dry', amount: usd };
  }
  const proof = `AUTO ${m.chain}:${txid}`;
  if (reason) {
    try {
      await env.DB.batch([
        P(env, `INSERT INTO atl_ap_tx(chain,txid,req_id,user_id,amount,status,tok,created) SELECT ?,?,?,?,?,'review',?,? WHERE EXISTS(SELECT 1 FROM atl_ap_req WHERE id=? AND status='open')`, m.chain, txid, req.id, uid, usd, tok, t, req.id),
        P(env, `UPDATE atl_ap_req SET status='review' WHERE id=? AND status='open' AND EXISTS(SELECT 1 FROM atl_ap_tx WHERE tok=?)`, req.id, tok),
        P(env, `INSERT INTO atl_deposits(user_id,method,amount,proof,status,created) SELECT ?,?,?,?,'pending',? WHERE EXISTS(SELECT 1 FROM atl_ap_tx WHERE tok=?)`, uid, m.name, usd, `AUTO-CHECKED ON-CHAIN, manual review: ${reason} • ${proof}`, t, tok)
      ]);
    } catch (e) { if (/UNIQUE/i.test(String((e && e.message) || e))) return fail('dup', 'txid already used'); throw e; }
    const dep = await q1(env, 'SELECT * FROM atl_deposits WHERE user_id=? AND proof LIKE ? ORDER BY id DESC LIMIT 1', uid, '%' + proof);
    await apLog(env, uid, req.id, req.method, txid, 'review', reason);
    if (dep) await notifyAdmins(c, `💸 <b>DEPOSIT #${dep.id} — REVIEW</b>\n${DIV}\n👤 <code>${uid}</code>\n🏦 ${esc(m.name)}\n💰 <b>${money(usd)}</b>\n🔎 Verified on-chain, but held for review: ${esc(reason)}\nTX: <code>${esc(txid)}</code>`, [[B('✅ Approve', `a:dpok:${dep.id}`, 'success'), B('❌ Reject', `a:dpno:${dep.id}`, 'danger')]]);
    return { code: 'review', amount: usd };
  }
  try {
    await env.DB.batch([
      P(env, `INSERT INTO atl_ap_tx(chain,txid,req_id,user_id,amount,status,tok,created) SELECT ?,?,?,?,?,'credited',?,? WHERE EXISTS(SELECT 1 FROM atl_ap_req WHERE id=? AND status='open')`, m.chain, txid, req.id, uid, usd, tok, t, req.id),
      P(env, `UPDATE atl_ap_req SET status='done' WHERE id=? AND status='open' AND EXISTS(SELECT 1 FROM atl_ap_tx WHERE tok=?)`, req.id, tok),
      P(env, `INSERT INTO atl_deposits(user_id,method,amount,proof,status,created,decided,admin_id) SELECT ?,?,?,?,'approved',?,?,0 WHERE EXISTS(SELECT 1 FROM atl_ap_tx WHERE tok=?)`, uid, m.name, usd, proof, t, t, tok),
      P(env, `UPDATE atl_users SET balance=ROUND(balance+?,4) WHERE id=? AND EXISTS(SELECT 1 FROM atl_ap_tx WHERE tok=?)`, usd, uid, tok),
      P(env, `INSERT INTO atl_ledger(user_id,kind,amount,note,ts) SELECT ?,'deposit',?,?,? WHERE EXISTS(SELECT 1 FROM atl_ap_tx WHERE tok=?)`, uid, usd, `Auto deposit • ${m.name}`, t, tok)
    ]);
  } catch (e) { if (/UNIQUE/i.test(String((e && e.message) || e))) return fail('dup', 'txid already used'); throw e; }
  if (!(await q1(env, 'SELECT 1 x FROM atl_ap_tx WHERE tok=?', tok))) return fail('raced', 'request no longer open');
  await apSucceeded(env, uid);
  await apLog(env, uid, req.id, req.method, txid, 'credited', String(usd));
  const dep = await q1(env, 'SELECT * FROM atl_deposits WHERE user_id=? AND proof=? ORDER BY id DESC LIMIT 1', uid, proof);
  if (dep) await refCommission(c, dep);
  const bal = (await getUser(env, uid)).balance;
  await apAlert(c, `⚡ <b>Auto deposit credited</b>\nUser <code>${uid}</code>\n${esc(m.name)} — <b>${money(usd)}</b>\nTX: <code>${esc(txid)}</code>`);
  return { code: 'ok', amount: usd, balance: bal, method: m.name, txid };
}

// ---- customer screens
function apReplyText(res) {
  switch (res.code) {
    case 'ok': return `✅ <b>Payment verified!</b>\n\n💰 <b>${money(res.amount)}</b> was added to your wallet.\n💳 New balance: <b>${money(res.balance)}</b>`;
    case 'wait': return res.why === 'api' ? '⏳ Could not read the blockchain right now. Nothing was charged. Please tap <b>Verify again</b> in a minute.' : `⏳ <b>Waiting for network confirmations</b> (${res.conf || 0}/${res.need ?? '-'}).\nTap <b>Verify again</b> in a minute — no need to resend anything.`;
    case 'blocked': return `⛔ Too many failed attempts. Please try again in <b>${res.min}</b> minute(s).`;
    case 'review': return '🔎 <b>Payment found on-chain.</b>\nBecause of safety limits it was sent to the admin for approval. You will be notified as soon as it is approved.';
    case 'expired': return '⌛ This payment request has expired. Please create a new one from Add Funds.';
    case 'off': return '⚠️ Automatic verification is not available right now. Please contact support.';
    case 'dry': return '⏳ Your payment is being checked. Please wait for confirmation.';
    default: return ({
      format: 'That does not look like a valid transaction hash for this network.',
      dup: 'That transaction has already been used.',
      not_found: 'Transaction not found on this network. Check the TXID and the network you used.',
      failed_tx: 'That transaction failed on the blockchain.',
      wrong_target: 'That transaction did not pay our address.',
      mismatch: 'The paid amount does not match the exact amount requested.',
      old: 'That transaction is too old.', before_request: 'That transaction was made before this request.',
      small: 'The amount is too small.', below_min: 'The amount is below the minimum.', raced: 'This request is no longer open.'
    }[res.why] || 'Could not verify this payment. Check the TXID, network and exact amount.').replace(/^/, '❌ ');
  }
}
async function screenAutoPay(c, pm, amt) {
  const key = pm.auto, d = apDef(key);
  let req;
  try { req = await apCreateRequest(c, pm, key, amt); } catch (e) {
    console.error('apCreate', e);
    return reply(c, '❌ This payment method is temporarily unavailable. Please try again later.', [[B('⬅️ Back', 'u:dep', 'danger')]]);
  }
  const exactNum = d.kind === 'btc' ? req.native : Number(req.expected).toFixed(4);
  const mins = Math.round((Number(req.expires) - Number(req.created)) / 60);
  const t = `💸 <b>PAYMENT DETAILS</b>\n${DIV}\n<blockquote>🏦 Method: <b>${esc(pm.name)}</b>\n🌐 Network: <b>${esc(d.name)}</b>\n💰 Amount: <b>${d.kind === 'btc' ? exactNum + ' BTC' : money(req.expected)}</b>${d.kind === 'btc' ? `\n≈ ${money(req.base)} (1 BTC = $${fmtAmt(req.rate)}, locked ${AP.BTC_LOCK_MIN} min)` : ''}</blockquote>\n📋 <b>Send to:</b>\n<code>${esc(req.address)}</code>\n\n⚠️ Send <b>exactly</b> <code>${exactNum}</code> ${d.sym} on <b>${esc(d.name)}</b> in <b>one</b> transaction. The small extra digits identify your payment.\n⏱ This request is valid for <b>${mins}</b> minutes.\n\nAfter sending, tap <b>I have paid</b> and send the transaction hash (TXID). Your balance is added automatically.`;
  await reply(c, t, [[CP('📋 Copy Address', req.address)], [CP('📋 Copy Amount', exactNum)], [B('✅ I have paid', `u:apay:${req.id}`, 'success')], [B('❌ Cancel', `u:apc:${req.id}`, 'danger')]]);
}
async function askApTx(c, id) {
  const req = await q1(c.env, 'SELECT id,method,status FROM atl_ap_req WHERE id=? AND user_id=?', +id, c.uid);
  if (!req || req.status !== 'open') return show(c, apReplyText({ code: 'expired' }), [[B('💸 Add Funds', 'u:dep', 'primary'), homeBtn()]]);
  await setState(c.env, c.uid, 'ap_tx', { rid: req.id });
  await show(c, `🔗 <b>Send your transaction hash (TXID)</b>\n\nPaste the TXID of your payment (the long code from your wallet or explorer). I will verify it on the blockchain.`, [[B('❌ Cancel', `u:apc:${req.id}`, 'danger')]]);
}
async function cancelApReq(c, id) {
  await qr(c.env, `UPDATE atl_ap_req SET status='cancelled' WHERE id=? AND user_id=? AND status='open'`, +id, c.uid);
  await clearState(c.env, c.uid);
  await show(c, '❌ Payment request cancelled.', [[B('💸 Add Funds', 'u:dep', 'primary'), homeBtn()]]);
}
async function onApTx(c, st, text) {
  const rid = st.data.rid;
  const res = await apVerify(c, c.uid, rid, text);
  let kb = [[B('💸 Add Funds', 'u:dep', 'primary'), homeBtn()]];
  if (res.code === 'ok') { await clearState(c.env, c.uid); kb = [[B('🛒 Shop', 'u:shop'), B('💳 My Balance', 'u:bal', 'success')]]; }
  else if (res.code === 'wait') kb = [[B('🔄 Verify again', `u:apv:${rid}`, 'success')], [homeBtn()]];
  else if (res.code === 'review' || res.code === 'expired' || res.code === 'off' || res.code === 'dry') await clearState(c.env, c.uid);
  else if (res.code === 'fail') kb = [[B('🔁 Send TXID again', `u:apay:${rid}`, 'primary')], [homeBtn()]];
  await reply(c, apReplyText(res), kb);
}
async function reVerifyAp(c, id) {
  const req = await q1(c.env, 'SELECT id FROM atl_ap_req WHERE id=? AND user_id=?', +id, c.uid);
  const last = req && (await q1(c.env, `SELECT txid FROM atl_ap_log WHERE req_id=? AND txid IS NOT NULL AND txid!='' ORDER BY id DESC LIMIT 1`, req.id));
  if (!last) return askApTx(c, id);
  const res = await apVerify(c, c.uid, id, last.txid);
  const kb = res.code === 'wait' ? [[B('🔄 Verify again', `u:apv:${id}`, 'success')], [homeBtn()]] : [[B('🛒 Shop', 'u:shop'), homeBtn()]];
  if (res.code !== 'wait') await clearState(c.env, c.uid);
  await show(c, apReplyText(res), kb);
}

// ---- admin: Auto Payments
async function adminAp(c) {
  const g = apCfg(c);
  const lines = [`⚡ <b>AUTO PAYMENTS</b>\n${DIV}`, `Master switch: <b>${g.on ? '✅ ON' : '⛔ OFF (emergency stop)'}</b>`, `Dry-run: <b>${g.dry ? 'ON (nothing is credited, you only get a report)' : 'OFF (live)'}</b>`, '',
    `Limits: min <b>${money(g.min)}</b> • per payment <b>${money(g.tx)}</b> • new account (7 days) <b>${money(g.fresh)}</b>`, `Per user / day <b>${money(g.user_day)}</b> • shop / day <b>${money(g.shop_day)}</b> • request lifetime <b>${g.ttl} min</b>`, '<i>Above a limit the payment is still checked on-chain, then sent to you to approve.</i>', '', '<b>Chains</b> (link a chain to a payment method in Payment Methods → ⚡ Auto-verify):'];
  const pms = await getPMs(c.env);
  for (const key of Object.keys(AP.METHODS)) {
    const m = AP.METHODS[key], pm = pms.find((x) => x.auto === key);
    lines.push(`${pm && pm.on && pm.value ? '✅' : '⬜'} ${m.sym} ${esc(m.name)}${pm ? ` → <b>${esc(pm.name)}</b>` : ' — not linked'} • conf ${apConfNeeded(c, key)}`);
  }
  await showA(c, lines.join('\n'), [
    [B(g.on ? '⛔ EMERGENCY STOP' : '▶️ Turn ON', 'a:apt', g.on ? 'danger' : 'success'), B(g.dry ? '🧪 Dry-run: ON' : '🧪 Dry-run: OFF', 'a:apd')],
    [B('📉 Limits', 'a:apl'), B('🔢 Confirmations', 'a:apq')],
    [B('🧾 Recent Auto Deposits', 'a:apr'), B('🔁 Retry a Request', 'a:apy')],
    [B('💳 Payment Methods', 'a:pms')],
    aBack()
  ]);
}
async function adminApRecent(c) {
  const rows = await qa(c.env, 'SELECT * FROM atl_ap_tx ORDER BY id DESC LIMIT 15');
  const lines = [`🧾 <b>RECENT AUTO DEPOSITS</b>\n${DIV}`];
  if (!rows.length) lines.push('None yet.');
  for (const r of rows) lines.push(`${r.status === 'credited' ? '✅' : '🔎'} #${r.id} • ${money(r.amount)} • ${esc(r.chain)} • <code>${r.user_id}</code> • ${fmtTime(r.created, c.cfg.tz)}\n   <code>${esc(clip(r.txid, 20))}…</code>`);
  const bad = await qa(c.env, `SELECT result, COUNT(*) n FROM atl_ap_log WHERE ts>? AND result LIKE 'fail:%' GROUP BY result`, now() - 86400);
  if (bad.length) lines.push('', 'Rejected in the last 24h: ' + bad.map((b) => b.result.slice(5) + ' ' + b.n).join(', '));
  await showA(c, lines.join('\n'), [aBack('a:ap')]);
}
async function adminApCb(c, a, x, y) {
  switch (a) {
    case 'ap': return adminAp(c);
    case 'apt': c.cfg.ap = { ...apCfg(c), on: apCfg(c).on ? 0 : 1 }; await saveCfg(c); return adminAp(c);
    case 'apd': c.cfg.ap = { ...apCfg(c), dry: apCfg(c).dry ? 0 : 1 }; await saveCfg(c); return adminAp(c);
    case 'apl': { const g = apCfg(c); return ask(c, 'apl', '', `📉 <b>Auto payment limits</b>\nNow: <code>${[g.min, g.tx, g.fresh, g.user_day, g.shop_day, g.ttl].join(' ')}</code>\n\nSend 6 numbers:\n<code>MIN PER_PAYMENT NEW_ACCOUNT USER_DAY SHOP_DAY LIFETIME_MIN</code>\nExample: <code>1 20 5 50 300 15</code>`, 'a:ap'); }
    case 'apq': return ask(c, 'apq', '', `🔢 <b>Confirmations</b>\n\n${Object.keys(AP.METHODS).map((k) => `<code>${k}</code> = ${apConfNeeded(c, k)}`).join('\n')}\n\nSend: <code>METHOD NUMBER</code> (example <code>usdt_bsc 15</code>)`, 'a:ap');
    case 'apr': return adminApRecent(c);
    case 'apy': return ask(c, 'apy', '', '🔁 <b>Retry a request</b>\nSend the request number, or <code>NUMBER TXID</code> to check a specific transaction.\nThe request must still be open. The same safety checks apply.', 'a:ap');
    case 'pma': { // pick auto chain for a payment method
      const kb = Object.keys(AP.METHODS).map((k) => [B(`${AP.METHODS[k].sym} ${AP.METHODS[k].name}`, `a:pmas:${x}:${k}`)]);
      kb.push([B('🚫 Manual only (no auto-verify)', `a:pmas:${x}:none`, 'danger')], aBack(`a:pmv:${x}`));
      return showA(c, '⚡ <b>Auto-verify chain</b>\nChoose which blockchain this payment method is checked on. The address you set for this method must belong to that chain.', kb);
    }
    case 'pmas': { const pms = await getPMs(c.env); const m = pms.find((q) => q.id === x); if (m) { if (y === 'none') delete m.auto; else if (apDef(y)) { m.auto = y; if (!m.network) m.network = AP.METHODS[y].name; } await setPMs(c.env, pms); } return adminPM(c, x); }
  }
}
async function adminApInput(c, d, text) {
  const bad = (m) => reply(c, `⚠️ ${m}`);
  if (d.t === 'apl') {
    const n = text.replace(/\$/g, '').split(/[\s,]+/).filter(Boolean).map(Number);
    if (n.length !== 6 || n.some((x) => !(x >= 0)) || !(n[1] > 0) || !(n[5] >= 5)) return bad('Send 6 numbers, example <code>1 20 5 50 300 15</code>.');
    c.cfg.ap = { ...apCfg(c), min: n[0], tx: n[1], fresh: n[2], user_day: n[3], shop_day: n[4], ttl: Math.round(n[5]) };
    await saveCfg(c); await clearState(c.env, c.uid); c.mid = null; return adminAp(c);
  }
  if (d.t === 'apq') {
    const p = text.split(/\s+/), v = parseInt(p[1], 10);
    if (!apDef(p[0]) || !(v >= 0 && v <= 500)) return bad('Send: <code>METHOD NUMBER</code> (example <code>usdt_bsc 15</code>).');
    const g = apCfg(c); g.conf = { ...g.conf, [p[0]]: v }; c.cfg.ap = g;
    await saveCfg(c); await clearState(c.env, c.uid); c.mid = null; return adminAp(c);
  }
  if (d.t === 'apy') {
    const p = text.split(/\s+/), rid = parseInt(p[0], 10);
    const req = rid > 0 ? await q1(c.env, 'SELECT * FROM atl_ap_req WHERE id=?', rid) : null;
    if (!req || req.status !== 'open') return bad('No open request with that number.');
    let txid = p[1] || '';
    if (!txid) { const l = await q1(c.env, `SELECT txid FROM atl_ap_log WHERE req_id=? AND txid IS NOT NULL AND txid!='' ORDER BY id DESC LIMIT 1`, rid); txid = l ? l.txid : ''; }
    await clearState(c.env, c.uid); c.mid = null;
    if (!txid) return reply(c, 'That request has no transaction yet. Ask the customer to send the TXID.', [aBack('a:ap')]);
    const res = await apVerify(c, Number(req.user_id), rid, txid, { force: true });
    await reply(c, `🔁 Result: <b>${esc(res.code)}</b>${res.amount ? ' • ' + money(res.amount) : ''}${res.why ? ' (' + esc(res.why) + ')' : ''}`, [aBack('a:ap')]);
    if (res.code === 'ok') sendMsg(c.env, Number(req.user_id), apReplyText(res)).catch(() => {});
    return;
  }
}

// =====================================================================
//  CHANNEL TOOLS: force-join, auto posts, restock alerts, gift codes, free offers
// =====================================================================
// ---------- force join
const MEMBER_CACHE = new Map();
let JOIN_ALERT_AT = 0;
const joinChats = (c) => (c.cfg.join_on === 0 ? [] : c.cfg.join_chats || []);
const chatIdOf = (x) => (/^-?\d+$/.test(String(x)) ? Number(x) : x);
async function isMember(c, uid, force) {
  const chats = joinChats(c);
  if (!chats.length) return true;
  const sig = chats.map((x) => x.id).join(',');
  const hit = MEMBER_CACHE.get(uid);
  if (!force && hit && hit.exp > Date.now() && hit.sig === sig) return true;
  const res = await Promise.all(chats.map(async (ch) => {
    let r = await tgRaw(c.env, 'getChatMember', { chat_id: chatIdOf(ch.id), user_id: uid });
    if (!r.ok || !r.result) r = await tgRaw(c.env, 'getChatMember', { chat_id: chatIdOf(ch.id), user_id: uid });
    if (!r.ok || !r.result) {
      // fail CLOSED: if Telegram cannot confirm membership, the customer is not let in — but warn the admin
      if (Date.now() - JOIN_ALERT_AT > 30 * 60 * 1000) {
        JOIN_ALERT_AT = Date.now();
        notifyAdmins(c, `⚠️ <b>Force-join cannot check ${esc(ch.name)}</b> (<code>${esc(ch.id)}</code>).\n${esc(r.description || 'no answer from Telegram')}\nCustomers are blocked until this is fixed. Make the bot an <b>administrator</b> in that chat.`).catch(() => {});
      }
      return false;
    }
    const s = r.result.status;
    return !(s === 'left' || s === 'kicked' || (s === 'restricted' && r.result.is_member === false));
  }));
  const ok = res.every(Boolean);
  if (ok) MEMBER_CACHE.set(uid, { exp: Date.now() + 60000, sig });
  return ok;
}
async function showJoin(c) {
  const chats = joinChats(c);
  const kb = chats.map((ch) => [U(`➕ Join${chats.length > 1 ? ' ' + ch.name : ''}`, ch.url, 'primary')]);
  kb.push([B('✅ I have joined', 'u:joined', 'success')]);
  await show(c, `🔒 <b>Please join our ${chats.length > 1 ? 'channels' : 'channel'} to use ${esc(c.cfg.store_name)}</b>\n\nTap the button${chats.length > 1 ? 's' : ''} below, join, then press <b>I have joined</b>.`, kb);
}

// ---------- posts to channels / groups
const botLink = (c, pid) => `https://t.me/${c.cfg.bot_username}${pid ? `?start=p_${pid}` : ''}`;
function stockPostText(c, p, added, stock) {
  const l = [`📦 <b>${esc(p.name)}</b>`];
  if (added > 0) l.push(`➕ Added: <b>${added}</b>`);
  l.push(`📊 Current stock: <b>${stock}</b>${stock <= 0 ? ' — Out of stock' : ''}`);
  l.push(`💲 Price: <b>${money(p.price)}</b>`);
  return l.join('\n');
}
async function postToTargets(c, text, pid) {
  const targets = (c.cfg.post_targets || []).map(String);
  const markup = [[U(c.cfg.post_label || 'Buy Now', botLink(c, pid), 'success')]];
  let map = {}, old = [];
  if (pid > 0) { map = (await kvGet(c.env, 'post_msgs', {})) || {}; old = Array.isArray(map[String(pid)]) ? map[String(pid)] : []; }
  const fresh = [], bad = [];
  let okN = 0;
  for (const t of targets) {
    const r = await sendMsg(c.env, chatIdOf(t), text, markup);
    if (r && r.ok) { okN++; if (r.result && r.result.message_id) fresh.push([t, r.result.message_id]); } else bad.push(t);
  }
  if (pid > 0) {
    // one post per product: the OLD post is deleted only where the new one went out
    for (const o of old) {
      if (!fresh.some((f) => f[0] === o[0])) { fresh.push(o); continue; }
      await tgRaw(c.env, 'deleteMessage', { chat_id: chatIdOf(o[0]), message_id: o[1] });
    }
    map[String(pid)] = fresh;
    const keys = Object.keys(map);
    if (keys.length > 400) keys.slice(0, keys.length - 400).forEach((k) => delete map[k]);
    await kvSet(c.env, 'post_msgs', map);
  }
  return { okN, bad, total: targets.length };
}
async function repostProduct(c, pid) {
  const p = await getProduct(c.env, pid);
  if (!p) return { ok: false, msg: '❌ Product not found.' };
  if (!(c.cfg.post_targets || []).length) return { ok: false, msg: '⚠️ No post targets yet. Add a channel in Marketing → Post Targets.' };
  const r = await postToTargets(c, stockPostText(c, p, 0, p.stock), pid);
  let msg = `✅ Posted to ${r.okN} of ${r.total} chat(s): ${esc(p.name)}`;
  if (r.bad.length) msg += `\n❌ Failed: ${esc(r.bad.join(', '))} (make the bot an administrator there)`;
  return { ok: r.okN > 0, msg };
}
async function restockNotify(c, pid, added) {
  if (added <= 0) return;
  const p = await getProduct(c.env, pid);
  if (!p || p.hidden) return;
  if (c.cfg.post_restock !== 0 && (c.cfg.post_targets || []).length) await postToTargets(c, stockPostText(c, p, added, p.stock), pid);
  // "Notify me" subscribers
  if (p.stock > 0) {
    const subs = await qa(c.env, 'SELECT user_id FROM atl_nfy WHERE product_id=? LIMIT 400', pid);
    for (let i = 0; i < subs.length; i += 20) {
      await Promise.all(subs.slice(i, i + 20).map((s) => sendMsg(c.env, s.user_id, `🔔 <b>Back in stock!</b>\n📦 ${esc(p.name)} — ${money(p.price)}\n📊 Stock: <b>${p.stock}</b>`, [[B('🛒 Buy Now', `u:p:${pid}`, 'success')]])));
    }
    if (subs.length) await qr(c.env, 'DELETE FROM atl_nfy WHERE product_id=?', pid);
  }
  if (c.cfg.post_users) {
    const users = await qa(c.env, 'SELECT id FROM atl_users WHERE banned=0 ORDER BY last_seen DESC LIMIT 150');
    for (let i = 0; i < users.length; i += 20) await Promise.all(users.slice(i, i + 20).map((u) => sendMsg(c.env, u.id, stockPostText(c, p, added, p.stock), [[B('🛒 Buy Now', `u:p:${pid}`, 'success')]])));
  }
}
async function toggleNotify(c, pid) {
  const p = await getProduct(c.env, pid);
  if (!p) return showShop(c);
  await qr(c.env, 'INSERT OR IGNORE INTO atl_nfy(user_id,product_id) VALUES(?,?)', c.uid, pid);
  await show(c, `🔔 <b>Done!</b>\nWe will message you as soon as <b>${esc(p.name)}</b> is back in stock.`, [[B('⬅️ Back', `u:p:${pid}`, 'danger')]]);
}

// ---------- gift codes
const GIFT_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function randomCode(n) { const b = crypto.getRandomValues(new Uint8Array(n || 8)); return [...b].map((x) => GIFT_CHARS[x % GIFT_CHARS.length]).join(''); }
async function redeemGift(c, code) {
  code = String(code || '').trim().toUpperCase();
  const g = await q1(c.env, 'SELECT * FROM atl_gifts WHERE code=?', code);
  if (!g) return { err: 'none' };
  const ins = await qr(c.env, 'INSERT OR IGNORE INTO atl_gift_uses(code,user_id,ts) VALUES(?,?,?)', code, c.uid, now());
  if (!ins.meta || ins.meta.changes < 1) return { err: 'used' };
  const up = await qr(c.env, 'UPDATE atl_gifts SET used=used+1 WHERE code=? AND active=1 AND used<max_uses AND (expires=0 OR expires>?)', code, now());
  if (!up.meta || up.meta.changes < 1) { await qr(c.env, 'DELETE FROM atl_gift_uses WHERE code=? AND user_id=?', code, c.uid); return { err: g.active ? (g.used >= g.max_uses ? 'full' : 'expired') : 'off' }; }
  await credit(c.env, c.uid, g.amount, 'gift', `Gift code ${code}`);
  return { ok: true, amount: g.amount };
}
async function userRedeem(c, code) {
  const r = await redeemGift(c, code);
  const msg = {
    none: '❌ Invalid gift code.', used: '⚠️ You have already used this gift code.', full: '⚠️ This gift code has reached its usage limit.',
    expired: '⌛ This gift code has expired.', off: '⛔ This gift code is not active.'
  };
  if (!r.ok) return reply(c, msg[r.err] || '❌ Invalid gift code.', [[homeBtn()]]);
  const u = await getUser(c.env, c.uid);
  return reply(c, `🎁 <b>Gift code redeemed!</b>\n\n💰 <b>${money(r.amount)}</b> was added to your wallet.\n💳 New balance: <b>${money(u.balance)}</b>`, [[B('🛒 Shop', 'u:shop'), B('💳 My Balance', 'u:bal', 'success')]]);
}
async function adminGifts(c) {
  const rows = await qa(c.env, 'SELECT * FROM atl_gifts ORDER BY created DESC LIMIT 20');
  const kb = [[B('➕ Create Gift Code', 'a:gfn', 'success')]];
  for (const g of rows) kb.push([B(clip(`${g.active ? '✅' : '⛔'} ${g.code} • ${fmtAmt(g.amount)} • ${g.used}/${g.max_uses}`, 60), `a:gfv:${g.code}`)]);
  kb.push(aBack('a:mk'));
  await showA(c, `🎁 <b>GIFT CODES</b>\n${DIV}\nA gift code adds money to a customer's wallet. Customers redeem it by sending the code to the bot (or <code>/redeem CODE</code>). Each customer can use a code once.${rows.length ? '' : '\n\nNo codes yet.'}`, kb);
}
async function adminGift(c, code) {
  const g = await q1(c.env, 'SELECT * FROM atl_gifts WHERE code=?', code);
  if (!g) return adminGifts(c);
  const uses = await qa(c.env, 'SELECT user_id, ts FROM atl_gift_uses WHERE code=? ORDER BY ts DESC LIMIT 10', code);
  await showA(c, `🎁 <b>${esc(g.code)}</b> ${g.active ? '✅ active' : '⛔ off'}\n${DIV}\n<blockquote>💰 Amount: <b>${money(g.amount)}</b>\n👥 Used: <b>${g.used}/${g.max_uses}</b>\n⌛ Expires: ${g.expires ? fmtTime(g.expires, c.cfg.tz) : 'never'}${g.note ? `\n📝 ${esc(g.note)}` : ''}</blockquote>${uses.length ? '\n\n<b>Recent uses</b>\n' + uses.map((u) => `• <code>${u.user_id}</code> • ${fmtTime(u.ts, c.cfg.tz)}`).join('\n') : ''}`, [
    [B(g.active ? '⛔ Turn OFF' : '✅ Turn ON', `a:gft:${code}`, g.active ? 'danger' : 'success'), B('🗑 Delete', `a:gfd:${code}`, 'danger')],
    aBack('a:gf')
  ]);
}

// ---------- free offers
function parseFreeCfg(raw) {
  let o = {}; try { o = JSON.parse(raw || '{}') || {}; } catch { o = {}; }
  const n = (v, max) => Math.max(0, Math.min(max, Math.floor(Number(v)) || 0));
  return { join: !!o.join, invite: n(o.invite, 1000), deposit: Math.max(0, round2(Number(o.deposit) || 0)), buys: n(o.buys, 1000), newdays: n(o.newdays, 3650), first: n(o.first, 1000000), freq: ['once', 'daily', 'weekly'].includes(o.freq) ? o.freq : 'once' };
}
const freeCfgText = (f) => `join=${f.join ? 1 : 0} invite=${f.invite} deposit=${f.deposit} buys=${f.buys} new=${f.newdays} first=${f.first} freq=${f.freq}`;
function freeCfgFromText(text, base) {
  const f = Object.assign({}, base);
  for (const part of String(text).trim().split(/\s+/)) {
    const m = /^(\w+)=(.*)$/.exec(part); if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2];
    if (k === 'join') f.join = v === '1' || v.toLowerCase() === 'yes';
    else if (k === 'invite') f.invite = Number(v) || 0;
    else if (k === 'deposit') f.deposit = Number(v) || 0;
    else if (k === 'buys') f.buys = Number(v) || 0;
    else if (k === 'new' || k === 'newdays') f.newdays = Number(v) || 0;
    else if (k === 'first') f.first = Number(v) || 0;
    else if (k === 'freq') f.freq = v.toLowerCase();
  }
  return parseFreeCfg(JSON.stringify(f));
}
function periodKey(freq) {
  const d = new Date();
  if (freq === 'daily') return d.toISOString().slice(0, 10);
  if (freq === 'weekly') return 'w' + Math.floor(d.getTime() / (7 * 86400000));
  return 'once';
}
async function freeUnmet(c, p) {
  const f = parseFreeCfg(p.free_cfg), env = c.env, out = [];
  if (Number(p.stock) <= 0) out.push('📦 Currently out of stock');
  if (f.join && !(await isMember(c, c.uid, true))) out.push('📢 Join our channel first');
  if (f.invite > 0) { const have = (await q1(env, 'SELECT COUNT(*) n FROM atl_users WHERE referred_by=?', c.uid)).n; if (have < f.invite) out.push(`👥 Invite ${f.invite} friends (you have ${have})`); }
  if (f.deposit > 0) { const have = round2((await q1(env, `SELECT COALESCE(SUM(amount),0) s FROM atl_deposits WHERE user_id=? AND status='approved'`, c.uid)).s); if (have + 0.0001 < f.deposit) out.push(`💸 Deposit ${money(f.deposit)} in total (you have ${money(have)})`); }
  if (f.buys > 0) { const have = (await q1(env, `SELECT COUNT(*) n FROM atl_orders WHERE user_id=? AND total>0 AND refunded=0`, c.uid)).n; if (have < f.buys) out.push(`🛒 Make ${f.buys} purchase(s) (you have ${have})`); }
  if (f.newdays > 0) { const u = await getUser(env, c.uid); if (!u || now() - (u.joined || 0) > f.newdays * 86400) out.push(`🆕 Only for accounts newer than ${f.newdays} day(s)`); }
  if (await q1(env, 'SELECT 1 x FROM atl_claims WHERE product_id=? AND user_id=? AND period=?', p.id, c.uid, periodKey(f.freq))) out.push(f.freq === 'daily' ? '✅ Already claimed today' : f.freq === 'weekly' ? '✅ Already claimed this week' : '✅ Already claimed');
  if (f.first > 0) { const n = (await q1(env, 'SELECT COUNT(*) n FROM atl_claims WHERE product_id=?', p.id)).n; if (n >= f.first) out.push(`⏱ All ${f.first} free spots are taken`); }
  return out;
}
function freeRulesText(f) {
  const r = [];
  if (f.join) r.push('📢 Be a member of our channel');
  if (f.invite) r.push(`👥 Invite ${f.invite} friend(s)`);
  if (f.deposit) r.push(`💸 Deposit ${money(f.deposit)} in total`);
  if (f.buys) r.push(`🛒 Make ${f.buys} purchase(s)`);
  if (f.newdays) r.push(`🆕 New accounts only (${f.newdays} days)`);
  if (f.first) r.push(`⏱ First ${f.first} customers only`);
  r.push(f.freq === 'daily' ? '🔁 Once per day' : f.freq === 'weekly' ? '🔁 Once per week' : '1️⃣ One per customer');
  return r.join('\n');
}
async function doClaim(c, pid) {
  const p = await getProduct(c.env, pid);
  if (!p || p.hidden || Number(p.price) > 0) return showShop(c);
  const unmet = await freeUnmet(c, p);
  if (unmet.length) return showProduct(c, pid);
  const f = parseFreeCfg(p.free_cfg), per = periodKey(f.freq);
  const ins = await qr(c.env, 'INSERT OR IGNORE INTO atl_claims(product_id,user_id,period,ts) VALUES(?,?,?,?)', pid, c.uid, per, now());
  if (!ins.meta || ins.meta.changes < 1) return showProduct(c, pid);
  if (f.first > 0) { const n = (await q1(c.env, 'SELECT COUNT(*) n FROM atl_claims WHERE product_id=?', pid)).n; if (n > f.first) { await qr(c.env, 'DELETE FROM atl_claims WHERE product_id=? AND user_id=? AND period=?', pid, c.uid, per); return showProduct(c, pid); } }
  const r = await purchase(c.env, c.uid, pid, 1, 'free');
  if (!r.ok) { await qr(c.env, 'DELETE FROM atl_claims WHERE product_id=? AND user_id=? AND period=?', pid, c.uid, per); return showProduct(c, pid); }
  await show(c, `🎁 <b>Free offer claimed!</b>\n🧾 Order <code>${esc(r.order.no)}</code>\nYour details are below ⤵️`, [[B('🎁 Free Offers', 'u:free'), homeBtn()]]);
  await deliver(c.env, c.uid, r.order, r.product);
  const u = await getUser(c.env, c.uid);
  c.waitUntil(afterSale(c, r.order, r.product, u));
}
async function showFreeList(c) {
  const rows = await productsWithStock(c.env, false, 'free');
  const kb = rows.map((p) => [B(clip(`🎁 ${p.icon || ''} ${p.name} (Stock: ${p.stock})`, 60), `u:p:${p.id}`, 'success')]);
  kb.push([B('🔄 Refresh', 'u:free', 'success'), B('⬅️ Back', 'u:home', 'danger')]);
  await show(c, `🎁 <b>FREE OFFERS</b>\n${DIV}\n${rows.length ? 'Tap an offer to see the conditions and claim it.' : 'No free offers right now. Check back soon!'}`, kb);
}

// ---------- admin: marketing hub, join chats, post targets
async function adminMarketing(c) {
  await showA(c, `📢 <b>MARKETING</b>\n${DIV}\nChannel tools, rewards and growth.`, [
    [B('📢 Force-Join Channels', 'a:jn', 'primary'), B('📣 Post Targets', 'a:pt', 'primary')],
    [B('🎁 Gift Codes', 'a:gf', 'success'), B('🚀 Growth', 'a:gr', 'success')],
    aBack()
  ]);
}
async function adminJoin(c) {
  const list = c.cfg.join_chats || [];
  const kb = list.map((x, i) => [B(clip(`🗑 ${x.name} • ${x.id}`, 60), `a:jnr:${i}`, 'danger')]);
  kb.push([B('➕ Add Channel / Group', 'a:jna', 'success')], [B(`Force-join: ${onoff(c.cfg.join_on !== 0)}`, 'a:jnt', c.cfg.join_on !== 0 ? 'success' : 'danger')], aBack('a:mk'));
  await showA(c, `📢 <b>FORCE-JOIN</b>\n${DIV}\nCustomers must be a member of every chat below before they can use the bot (admins are exempt).\n\n${list.length ? list.map((x) => `• <b>${esc(x.name)}</b> — <code>${esc(x.id)}</code>\n  ${esc(x.url)}`).join('\n') : '<i>None. Force-join is effectively off.</i>'}\n\n⚠️ The bot must be an <b>administrator</b> in each chat.`, kb);
}
async function adminPosts(c) {
  const list = c.cfg.post_targets || [];
  const kb = list.map((x, i) => [B(`🗑 ${x}`, `a:ptr:${i}`, 'danger')]);
  kb.push([B('➕ Add Channel / Group', 'a:pta', 'success')]);
  kb.push([B(`Post on restock: ${onoff(c.cfg.post_restock !== 0)}`, 'a:ptt:post_restock'), B(`DM active users: ${onoff(c.cfg.post_users)}`, 'a:ptt:post_users')]);
  kb.push([B('🏷 Button Label', 'a:cs:post_label:a:pt'), B('🧪 Test Post', 'a:ptx')]);
  kb.push(aBack('a:mk'));
  await showA(c, `📣 <b>POST TARGETS</b>\n${DIV}\nWhen you add stock, a short stock post (name, added, current stock, price and a <b>${esc(c.cfg.post_label || 'Buy Now')}</b> button) goes to these chats. Each product keeps only its latest post.\n\n${list.length ? list.map((x) => `• <code>${esc(x)}</code>`).join('\n') : '<i>No targets yet.</i>'}\n\n"DM active users" also sends the stock post to your 150 most recently active customers.`, kb);
}
async function adminMarketingCb(c, a, x, y) {
  switch (a) {
    case 'mk': return adminMarketing(c);
    case 'jn': return adminJoin(c);
    case 'jnt': c.cfg.join_on = c.cfg.join_on === 0 ? 1 : 0; await saveCfg(c); return adminJoin(c);
    case 'jna': return ask(c, 'jna', '', '➕ <b>Add force-join chat</b>\nSend the channel/group <b>@username</b> or numeric <b>ID</b> (example <code>@MyChannel</code> or <code>-1001234567890</code>).\nThe bot must already be an administrator there.', 'a:jn', { step: 0 });
    case 'jnr': c.cfg.join_chats = (c.cfg.join_chats || []).filter((_, i) => i !== +x); await saveCfg(c); return adminJoin(c);
    case 'pt': return adminPosts(c);
    case 'pta': return ask(c, 'pta', '', '➕ <b>Add post target</b>\nSend the channel/group <b>@username</b> or numeric <b>ID</b>. The bot must be an administrator there.', 'a:pt');
    case 'ptr': c.cfg.post_targets = (c.cfg.post_targets || []).filter((_, i) => i !== +x); await saveCfg(c); return adminPosts(c);
    case 'ptt': c.cfg[x] = x === 'post_restock' ? (c.cfg.post_restock === 0 ? 1 : 0) : (c.cfg[x] ? 0 : 1); await saveCfg(c); return adminPosts(c);
    case 'ptx': { const r = await postToTargets(c, `🧪 <b>${esc(c.cfg.store_name)}</b> — test post`, 0); await reply(c, `Posted to ${r.okN} of ${r.total}.${r.bad.length ? '\n❌ Failed: ' + esc(r.bad.join(', ')) : ''}`); return; }
    case 'prp': { const r = await repostProduct(c, +x); await reply(c, r.msg); return; }
    case 'gf': return adminGifts(c);
    case 'gfn': return ask(c, 'gfn', '', '➕ <b>New gift code</b>\nSend the <b>amount</b> in USDT (example <code>2</code>):', 'a:gf', { step: 0 });
    case 'gfv': return adminGift(c, x);
    case 'gft': await qr(c.env, 'UPDATE atl_gifts SET active=1-active WHERE code=?', x); return adminGift(c, x);
    case 'gfd': return showA(c, `🗑 <b>Delete gift code ${esc(x)}?</b>`, [[B('✅ Yes, delete', `a:gfdy:${x}`, 'danger'), B('❌ No', `a:gfv:${x}`, 'success')]]);
    case 'gfdy': await env_del_gift(c, x); return adminGifts(c);
  }
}
async function env_del_gift(c, code) { await c.env.DB.batch([P(c.env, 'DELETE FROM atl_gifts WHERE code=?', code), P(c.env, 'DELETE FROM atl_gift_uses WHERE code=?', code)]); }
async function adminMarketingInput(c, d, text, msg) {
  const bad = (m) => reply(c, `⚠️ ${m}`);
  const done = async (note, to) => { await clearState(c.env, c.uid); c.mid = null; if (note) await reply(c, note); return adminCb(c, to.split(':').slice(1)); };
  if (d.t === 'jna') {
    const x = d.x || { step: 0 };
    if (x.step === 0) {
      const id = text.trim();
      const r = await tgRaw(c.env, 'getChat', { chat_id: chatIdOf(id) });
      if (!r.ok) return bad(`Telegram cannot see that chat (${esc(r.description || '')}). Check the username/ID and add the bot as admin.`);
      x.id = String(r.result.id); x.name = r.result.title || id; x.uname = r.result.username || ''; x.step = 1;
      await setState(c.env, c.uid, 'ainp', { ...d, x });
      return reply(c, `✅ Found <b>${esc(x.name)}</b>.\n\n🔗 Send the <b>invite / join link</b> customers will tap${x.uname ? ' (or <code>-</code> to use https://t.me/' + esc(x.uname) + ')' : ''}:`);
    }
    let url = text.trim();
    if (url === '-' && x.uname) url = 'https://t.me/' + x.uname;
    if (!/^https?:\/\//.test(url)) return bad('Send a full link starting with https://');
    c.cfg.join_chats = [...(c.cfg.join_chats || []), { id: x.id, name: clip(x.name, 30), url }];
    await saveCfg(c); return done('✅ Added.', 'a:jn');
  }
  if (d.t === 'pta') {
    const r = await tgRaw(c.env, 'getChat', { chat_id: chatIdOf(text.trim()) });
    if (!r.ok) return bad(`Telegram cannot see that chat (${esc(r.description || '')}). Add the bot as admin first.`);
    const id = String(r.result.id);
    if (!(c.cfg.post_targets || []).includes(id)) c.cfg.post_targets = [...(c.cfg.post_targets || []), id];
    await saveCfg(c); return done(`✅ Added <b>${esc(r.result.title || id)}</b>.`, 'a:pt');
  }
  if (d.t === 'gfn') {
    const x = d.x || { step: 0 };
    const next = async (q) => { await setState(c.env, c.uid, 'ainp', { ...d, x }); return reply(c, q); };
    if (x.step === 0) { const n = round4(parseNum(text)); if (!(n > 0)) return bad('Send a positive amount.'); x.amount = n; x.step = 1; return next('👥 How many customers can use it in total? (example <code>50</code>)'); }
    if (x.step === 1) { const n = parseInt(text, 10); if (!(n >= 1 && n <= 100000)) return bad('Send a whole number.'); x.max = n; x.step = 2; return next('🔤 Send a custom <b>code</b> (letters/numbers, 4-20) or <code>-</code> to generate one:'); }
    if (x.step === 2) {
      let code = text.trim().toUpperCase();
      if (code === '-') code = randomCode(8); else if (!/^[A-Z0-9]{4,20}$/.test(code)) return bad('Use only letters and numbers (4-20).');
      if (await q1(c.env, 'SELECT 1 x FROM atl_gifts WHERE code=?', code)) return bad('That code already exists.');
      x.code = code; x.step = 3; return next('⌛ Valid for how many <b>days</b>? (send <code>0</code> for no expiry)');
    }
    const days = parseInt(text, 10);
    if (!(days >= 0 && days <= 3650)) return bad('Send a number of days (0 = never).');
    await qr(c.env, 'INSERT INTO atl_gifts(code,amount,max_uses,used,active,expires,created) VALUES(?,?,?,?,1,?,?)', x.code, x.amount, x.max, 0, days ? now() + days * 86400 : 0, now());
    await clearState(c.env, c.uid); c.mid = null;
    await reply(c, `✅ Gift code created:\n<code>${x.code}</code>\n💰 ${money(x.amount)} • ${x.max} use(s)`);
    return adminGift(c, x.code);
  }
}

// =====================================================================
//  ADMIN TOOLS: growth, analytics, reports, quick price, health, cron
// =====================================================================
const GR_DEFAULT = {
  arp: { on: 0, gap: 10, from: 8, to: 23, last: 0, cursor: 0 },
  rnw: { on: 0, days: 3 },
  wb: { on: 0, days: 30, amt: 1, cool: 30 },
  loy: { on: 0, tiers: [{ name: 'Bronze', orders: 5, pct: 2 }, { name: 'Silver', orders: 15, pct: 3 }, { name: 'Gold', orders: 40, pct: 5 }] }
};
async function getGr(env) {
  const s = (await kvGet(env, 'gr', {})) || {};
  const out = {};
  for (const k of Object.keys(GR_DEFAULT)) out[k] = { ...GR_DEFAULT[k], ...(s[k] || {}) };
  return out;
}
const setGr = (env, gr) => kvSet(env, 'gr', gr);
function localParts(tz, ts) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' }).formatToParts(new Date((ts || now()) * 1000)).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour };
  } catch { const d = new Date(); return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours() }; }
}

// ---------- loyalty cashback (called after every paid purchase)
async function loyaltyAfter(c, order) {
  try {
    const gr = await getGr(c.env);
    if (!gr.loy.on || !(order.total > 0)) return;
    const n = (await q1(c.env, 'SELECT COUNT(*) n FROM atl_orders WHERE user_id=? AND refunded=0 AND total>0', order.user_id)).n;
    const tier = [...gr.loy.tiers].sort((a, b) => b.orders - a.orders).find((t) => n >= t.orders);
    if (!tier || !(tier.pct > 0)) return;
    const cash = round4((order.total * tier.pct) / 100);
    if (!(cash > 0)) return;
    await credit(c.env, order.user_id, cash, 'cashback', `${tier.name} cashback • ${order.no}`);
    await sendMsg(c.env, order.user_id, `🎖 <b>${esc(tier.name)} cashback!</b>\n+<b>${money(cash)}</b> (${tier.pct}%) was added to your wallet.`);
  } catch (e) { console.error('loyalty', e); }
}

// ---------- scheduled growth jobs
async function autoRepost(c, gr) {
  const a = gr.arp;
  if (!a.on || !(c.cfg.post_targets || []).length) return;
  const h = localParts(c.cfg.tz).hour;
  const inWin = a.from <= a.to ? h >= a.from && h <= a.to : h >= a.from || h <= a.to;
  if (!inWin || now() - a.last < a.gap * 3600) return;
  const list = (await productsWithStock(c.env, false, 'paid')).filter((p) => p.stock > 0);
  if (!list.length) return;
  const p = list[a.cursor % list.length];
  await repostProduct(c, p.id);
  a.last = now(); a.cursor = (a.cursor + 1) % list.length;
  await setGr(c.env, gr);
}
async function renewReminders(c, gr) {
  if (!gr.rnw.on) return;
  const t = now();
  const rows = await qa(c.env, `SELECT o.id id, o.user_id uid, o.product_id pid, o.pname name, p.duration dur, o.created at FROM atl_orders o JOIN atl_products p ON p.id=o.product_id WHERE o.refunded=0 AND p.duration>0 AND o.created+(p.duration-?)*86400<=? AND o.created+(p.duration+7)*86400>=? AND NOT EXISTS(SELECT 1 FROM atl_gr_sent s WHERE s.kind='rnw' AND s.k=CAST(o.id AS TEXT)) AND NOT EXISTS(SELECT 1 FROM atl_orders o2 WHERE o2.user_id=o.user_id AND o2.product_id=o.product_id AND o2.id>o.id AND o2.refunded=0) ORDER BY o.id LIMIT 30`, gr.rnw.days, t, t);
  for (const r of rows) {
    await qr(c.env, `INSERT OR IGNORE INTO atl_gr_sent(kind,k,user_id,at) VALUES('rnw',?,?,?)`, String(r.id), r.uid, t);
    const left = Math.ceil((r.at + r.dur * 86400 - t) / 86400);
    await sendMsg(c.env, r.uid, `⏰ Your <b>${esc(r.name)}</b> ends ${left > 0 ? `in about ${left} day(s)` : 'now'}.\nRenew it before it stops:`, [[B('🔁 Renew', `u:p:${r.pid}`, 'success')]]);
  }
}
async function winBack(c, gr) {
  if (!gr.wb.on) return;
  const t = now();
  const rows = await qa(c.env, `SELECT u.id id FROM atl_users u WHERE u.banned=0 AND (SELECT MAX(created) FROM atl_orders o WHERE o.user_id=u.id AND o.refunded=0)<=? AND NOT EXISTS(SELECT 1 FROM atl_gr_sent s WHERE s.kind='wb' AND s.user_id=u.id AND s.at>=?) ORDER BY u.id LIMIT 20`, t - gr.wb.days * 86400, t - gr.wb.cool * 86400);
  for (const u of rows) {
    const code = 'BACK' + randomCode(4);
    await qr(c.env, 'INSERT OR IGNORE INTO atl_gifts(code,amount,max_uses,used,active,expires,note,created) VALUES(?,?,1,0,1,?,?,?)', code, gr.wb.amt, t + 7 * 86400, 'win-back', t);
    await qr(c.env, `INSERT OR REPLACE INTO atl_gr_sent(kind,k,user_id,at) VALUES('wb',?,?,?)`, code, u.id, t);
    await sendMsg(c.env, u.id, `👋 <b>We miss you!</b>\nHere is a gift of <b>${money(gr.wb.amt)}</b> for your next order.\nSend this code to the bot to redeem it:\n<code>${code}</code>\n<i>Valid for 7 days, one use.</i>`, [[B('🛒 Open Shop', 'u:shop', 'success')]]);
  }
}

// ---------- reports / backup
async function buildReport(c, since, label) {
  const env = c.env, one = async (sql, ...a) => (await q1(env, sql, ...a)) || {};
  const sales = await one('SELECT COUNT(*) n, COALESCE(SUM(total),0) s FROM atl_orders WHERE created>=? AND refunded=0 AND total>0', since);
  const dep = await one(`SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM atl_deposits WHERE status='approved' AND COALESCE(decided,created)>=?`, since);
  const pend = await one(`SELECT COUNT(*) n FROM atl_deposits WHERE status='pending'`);
  const nu = await one('SELECT COUNT(*) n FROM atl_users WHERE joined>=?', since);
  const all = await one('SELECT COUNT(*) n, COALESCE(SUM(balance),0) b FROM atl_users');
  const rf = await one('SELECT COUNT(*) n, COALESCE(SUM(total),0) s FROM atl_orders WHERE refunded=1 AND created>=?', since);
  const low = await qa(env, `SELECT p.name, (SELECT COUNT(*) FROM atl_stock s WHERE s.product_id=p.id AND s.sold=0) stock FROM atl_products p WHERE p.hidden=0 AND p.price>0 AND stock<=? ORDER BY stock LIMIT 8`, c.cfg.low_stock || 0);
  const top = await qa(env, 'SELECT pname n, SUM(qty) q FROM atl_orders WHERE created>=? AND refunded=0 AND total>0 GROUP BY product_id ORDER BY q DESC LIMIT 3', since);
  const l = [`📊 <b>${esc(label)}</b>\n${DIV}`, `🛒 Sales: <b>${sales.n}</b> orders — <b>${money(sales.s)}</b>`, `💸 Deposits: <b>${dep.n}</b> — <b>${money(dep.s)}</b>`, `🆕 New users: <b>${nu.n}</b> (total ${all.n})`, `↩️ Refunds: ${rf.n} (${money(rf.s)})`, `⏳ Pending deposits: ${pend.n}`, `💰 Customers' wallet total: ${money(all.b)}`];
  if (top.length) l.push('', '🏆 Top: ' + top.map((x) => `${esc(clip(x.n, 24))} ×${x.q}`).join(', '));
  if (low.length) l.push('', '🟠 Low stock: ' + low.map((x) => `${esc(clip(x.name, 24))} (${x.stock})`).join(', '));
  return l.join('\n');
}
async function sendBackupTo(c, to, label) {
  const out = { made_at: new Date().toISOString(), tables: {} };
  for (const t of ['atl_users', 'atl_products', 'atl_stock', 'atl_orders', 'atl_deposits', 'atl_ledger', 'atl_refs', 'atl_gifts', 'atl_gift_uses', 'atl_claims', 'atl_ap_req', 'atl_ap_tx', 'atl_kv']) {
    try { out.tables[t] = await qa(c.env, `SELECT * FROM ${t} LIMIT 200000`); } catch { out.tables[t] = []; }
  }
  out.tables.atl_users.forEach((r) => { delete r.api_hash; });
  return sendDoc(c.env, to, `atlas-backup-${out.made_at.slice(0, 10)}.json`, JSON.stringify(out), `🗄 ${esc(label || 'Database backup')} — ${out.made_at.slice(0, 16).replace('T', ' ')} UTC`);
}

// ---------- cron (every minute)
async function runCron(env, ctx) {
  await ensureSchema(env);
  const cfg = await loadCfg(env);
  const c = { env, cfg, waitUntil: (p) => ctx.waitUntil(Promise.resolve(p).catch(() => {})) };
  await qr(env, `UPDATE atl_ap_req SET status='expired' WHERE status='open' AND expires<?`, now());
  const r = await bcStep(env, +(env.BC_BATCH || 40));
  if (r.more && cfg.origin) await fetch(`${cfg.origin}/__bc?secret=${encodeURIComponent(env.WEBHOOK_SECRET)}`).catch(() => {});
  const lp = localParts(cfg.tz);
  const st = (await kvGet(env, 'cron', {})) || {};
  const hkey = `${lp.date} ${lp.hour}`;
  if (st.h !== hkey) {
    st.h = hkey; await kvSet(env, 'cron', st);
    const gr = await getGr(env);
    for (const fn of [autoRepost, renewReminders, winBack]) { try { await fn(c, gr); } catch (e) { console.error('cron job', e); } }
    await qr(env, 'DELETE FROM atl_seen WHERE ts<?', now() - 86400 * 2);
    await qr(env, 'DELETE FROM atl_idem WHERE ts<?', now() - 86400 * 30);
    await qr(env, `UPDATE atl_deposits SET status='cancelled' WHERE status='created' AND created<?`, now() - 86400);
  }
  const rh = cfg.report_hour === undefined ? -1 : cfg.report_hour;
  if (rh >= 0 && lp.hour === rh && st.rep !== lp.date) {
    st.rep = lp.date; await kvSet(env, 'cron', st);
    await notifyAdmins(c, await buildReport(c, now() - 86400, 'Daily report (last 24h)'));
  }
  const bh = cfg.backup_hour === undefined ? -1 : cfg.backup_hour;
  if (bh >= 0 && lp.hour === bh && st.bak !== lp.date) {
    st.bak = lp.date; await kvSet(env, 'cron', st);
    await Promise.all(adminIds(c).map((id) => sendBackupTo(c, id, 'Daily backup')));
  }
}

// ---------- analytics
async function adminAnalytics(c) {
  const env = c.env, tz = tzOffsetMin(c.cfg.tz, now()) / 60;
  const sum = async (days) => { const r = await q1(env, 'SELECT COUNT(*) n, COALESCE(SUM(total),0) s FROM atl_orders WHERE refunded=0 AND created>=?', now() - days * 86400); return r; };
  const [d1, d7, d30] = [await sum(1), await sum(7), await sum(30)];
  const top = await qa(env, `SELECT pname name, COUNT(*) n, SUM(qty) q, SUM(total) s FROM atl_orders WHERE refunded=0 AND created>=? GROUP BY product_id ORDER BY s DESC LIMIT 5`, now() - 30 * 86400);
  const slow = await qa(env, `SELECT p.name, (SELECT COUNT(*) FROM atl_stock s WHERE s.product_id=p.id AND s.sold=0) stock FROM atl_products p WHERE p.hidden=0 AND stock>0 AND NOT EXISTS(SELECT 1 FROM atl_orders o WHERE o.product_id=p.id AND o.refunded=0 AND o.created>=?) ORDER BY stock DESC LIMIT 5`, now() - 30 * 86400);
  const hrs = await qa(env, `SELECT (created/3600)%24 h, COUNT(*) n FROM atl_orders WHERE refunded=0 AND created>=? GROUP BY h`, now() - 30 * 86400);
  const local = {};
  hrs.forEach((r) => { const h = (((Number(r.h) + Math.round(tz)) % 24) + 24) % 24; local[h] = (local[h] || 0) + Number(r.n); });
  const peak = Object.keys(local).map((h) => [+h, local[h]]).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const fun = await q1(env, `SELECT COUNT(*) joined, SUM(CASE WHEN EXISTS(SELECT 1 FROM atl_deposits d WHERE d.user_id=u.id AND d.status='approved') THEN 1 ELSE 0 END) dep, SUM(CASE WHEN EXISTS(SELECT 1 FROM atl_orders o WHERE o.user_id=u.id AND o.total>0) THEN 1 ELSE 0 END) buy FROM atl_users u WHERE u.joined>=?`, now() - 30 * 86400);
  const rep = await q1(env, `SELECT COUNT(*) buyers, SUM(CASE WHEN n>=2 THEN 1 ELSE 0 END) rep FROM (SELECT user_id, COUNT(*) n FROM atl_orders WHERE refunded=0 AND total>0 GROUP BY user_id)`);
  const want = await qa(env, `SELECT p.name name, COUNT(*) n FROM atl_nfy x JOIN atl_products p ON p.id=x.product_id GROUP BY x.product_id ORDER BY n DESC LIMIT 3`);
  const L = [`📈 <b>ANALYTICS</b>\n${DIV}`, '💵 <b>Sales</b>', `Last 24h: ${d1.n} orders, ${money(d1.s)}`, `Last 7 days: ${d7.n} orders, ${money(d7.s)}`, `Last 30 days: ${d30.n} orders, ${money(d30.s)}`, '', '🏆 <b>Top products (30 days, by revenue)</b>'];
  if (!top.length) L.push('No sales yet.');
  top.forEach((r, i) => L.push(`${i + 1}. ${esc(clip(r.name, 30))} — ${r.q} sold, ${money(r.s)}`));
  L.push('', '🐌 <b>In stock but no sale in 30 days</b>');
  if (!slow.length) L.push('None.');
  slow.forEach((r) => L.push(`• ${esc(clip(r.name, 30))} (stock ${r.stock})`));
  L.push('', `🕒 <b>Busiest hours</b> (UTC${tz >= 0 ? '+' : ''}${tz})`);
  if (!peak.length) L.push('No data yet.');
  peak.forEach((p) => L.push(`${String(p[0]).padStart(2, '0')}:00 — ${p[1]} orders`));
  L.push('', '🔻 <b>New users, last 30 days</b>', `Joined: ${fun.joined}  ›  Deposited: ${fun.dep || 0}  ›  Bought: ${fun.buy || 0}`);
  const rb = Number(rep.buyers) || 0, rr = Number(rep.rep) || 0;
  L.push('', `🔁 <b>Repeat buyers</b>: ${rr} of ${rb}${rb ? ` (${Math.round((rr * 100) / rb)}%)` : ''}`);
  if (want.length) { L.push('', '🔔 <b>Waiting for restock</b>'); want.forEach((r) => L.push(`• ${esc(clip(r.name, 30))}: ${r.n}`)); }
  await showA(c, L.join('\n'), [[B('🔄 Refresh', 'a:an', 'success')], aBack('a:tl')]);
}

// ---------- growth screens
async function adminGrowth(c) {
  const g = await getGr(c.env);
  const l = [`🚀 <b>GROWTH</b>\n${DIV}`, 'Everything here is OFF until you switch it on.', '',
    `🔁 <b>Auto-repost</b> ${onoff(g.arp.on)} — one product every ${g.arp.gap} h, between ${g.arp.from}:00 and ${g.arp.to}:00`,
    `⏰ <b>Renew reminders</b> ${onoff(g.rnw.on)} — ${g.rnw.days} day(s) before a product's duration ends`,
    `👋 <b>Win-back</b> ${onoff(g.wb.on)} — after ${g.wb.days} days without a purchase: gift ${money(g.wb.amt)} (cool-down ${g.wb.cool} d)`,
    `🎖 <b>Loyalty cashback</b> ${onoff(g.loy.on)} — ${g.loy.tiers.map((t) => `${esc(t.name)} ${t.orders}+ orders = ${t.pct}%`).join(', ')}`];
  await showA(c, l.join('\n'), [
    [B(`🔁 Auto-repost: ${onoff(g.arp.on)}`, 'a:grt:arp', g.arp.on ? 'success' : undefined)],
    [B('⏱ Gap (h)', 'a:grn:arp:gap:1:168'), B('🕒 From', 'a:grn:arp:from:0:23'), B('🕘 To', 'a:grn:arp:to:0:23')],
    [B(`⏰ Renew reminders: ${onoff(g.rnw.on)}`, 'a:grt:rnw', g.rnw.on ? 'success' : undefined), B('📅 Days before', 'a:grn:rnw:days:1:30')],
    [B(`👋 Win-back: ${onoff(g.wb.on)}`, 'a:grt:wb', g.wb.on ? 'success' : undefined)],
    [B('😴 Inactive days', 'a:grn:wb:days:3:365'), B('🎁 Gift amount', 'a:grn:wb:amt:0.1:1000'), B('❄️ Cool-down', 'a:grn:wb:cool:1:365')],
    [B(`🎖 Loyalty cashback: ${onoff(g.loy.on)}`, 'a:grt:loy', g.loy.on ? 'success' : undefined), B('✏️ Tiers', 'a:grl')],
    aBack('a:mk')
  ]);
}

// ---------- quick price editor
async function adminQp(c) {
  const list = await productsWithStock(c.env, true, 'paid');
  const kb = [[B('🌐 All paid products', 'a:qps:0', 'primary')]];
  list.forEach((p) => kb.push([B(clip(`${p.icon || ''} ${p.name} — ${priceTag(p.price)}`, 60), `a:qps:${p.id}`)]));
  const un = await kvGet(c.env, 'qp_undo', null);
  if (un) kb.push([B('↩️ Undo last change', 'a:qpu', 'danger')]);
  kb.push(aBack('a:tl'));
  await showA(c, `💲 <b>QUICK PRICE EDITOR</b>\n${DIV}\nChange prices by a percentage for one product or all paid products. Every change can be undone once.`, kb);
}
async function adminQpScope(c, pid) {
  const label = pid ? ((await getProduct(c.env, pid)) || {}).name : 'ALL paid products';
  await showA(c, `💲 <b>${esc(label)}</b>\nChoose a change:`, [
    [B('−10%', `a:qpa:${pid}:-10`, 'danger'), B('−5%', `a:qpa:${pid}:-5`, 'danger'), B('+5%', `a:qpa:${pid}:5`, 'success'), B('+10%', `a:qpa:${pid}:10`, 'success')],
    [B('✏️ Custom %', `a:qpc:${pid}`, 'primary')],
    aBack('a:qp')
  ]);
}
async function applyQp(c, pid, pct) {
  const rows = pid ? await qa(c.env, 'SELECT id,price FROM atl_products WHERE id=? AND price>0', pid) : await qa(c.env, 'SELECT id,price FROM atl_products WHERE price>0');
  if (!rows.length) return showA(c, 'Nothing to change.', [aBack('a:qp')]);
  const snap = {}; rows.forEach((r) => { snap[r.id] = r.price; });
  await kvSet(c.env, 'qp_undo', { at: now(), prices: snap });
  for (let i = 0; i < rows.length; i += 80) await c.env.DB.batch(rows.slice(i, i + 80).map((r) => P(c.env, 'UPDATE atl_products SET price=? WHERE id=?', Math.max(0.0001, round4(r.price * (1 + pct / 100))), r.id)));
  await showA(c, `✅ <b>${pct > 0 ? '+' : ''}${pct}%</b> applied to <b>${rows.length}</b> product(s).`, [[B('↩️ Undo', 'a:qpu', 'danger')], aBack('a:qp')]);
}
async function undoQp(c) {
  const un = await kvGet(c.env, 'qp_undo', null);
  if (!un) return showA(c, 'Nothing to undo.', [aBack('a:qp')]);
  const ids = Object.keys(un.prices);
  for (let i = 0; i < ids.length; i += 80) await c.env.DB.batch(ids.slice(i, i + 80).map((id) => P(c.env, 'UPDATE atl_products SET price=? WHERE id=?', un.prices[id], +id)));
  await qr(c.env, `DELETE FROM atl_kv WHERE k='qp_undo'`);
  await showA(c, `↩️ Restored <b>${ids.length}</b> price(s).`, [aBack('a:qp')]);
}

// ---------- health
async function adminHealth(c) {
  const env = c.env;
  const wh = await tgRaw(env, 'getWebhookInfo', {});
  const w = wh.result || {};
  const n = async (sql) => (await q1(env, sql)).n;
  const l = [`🩺 <b>SYSTEM HEALTH</b>\n${DIV}`,
    `🌐 Webhook: <b>${w.url ? 'set' : '❌ NOT SET'}</b> • pending updates: <b>${w.pending_update_count ?? '?'}</b>`,
    w.last_error_message ? `⚠️ Last webhook error: <code>${esc(clip(w.last_error_message, 160))}</code> (${w.last_error_date ? fmtTime(w.last_error_date, c.cfg.tz) : ''})` : '✅ No webhook errors',
    `🔑 ADMIN_ID: <b>${env.ADMIN_ID ? 'set' : '❌ missing'}</b> • WEBHOOK_SECRET: <b>${env.WEBHOOK_SECRET ? 'set' : '❌ missing'}</b>`,
    `🌍 Origin: <code>${esc(c.cfg.origin || 'unknown — open /setup once')}</code>`,
    '',
    `👥 Users: ${await n('SELECT COUNT(*) n FROM atl_users')} • 📦 Products: ${await n('SELECT COUNT(*) n FROM atl_products')} • 🗃 Unsold stock: ${await n('SELECT COUNT(*) n FROM atl_stock WHERE sold=0')}`,
    `🧾 Orders: ${await n('SELECT COUNT(*) n FROM atl_orders')} • ⏳ Pending deposits: ${await n(`SELECT COUNT(*) n FROM atl_deposits WHERE status='pending'`)}`,
    `⚡ Open auto-pay requests: ${await n(`SELECT COUNT(*) n FROM atl_ap_req WHERE status='open'`)} • 💳 Active payment methods: ${(await enabledPMs(env)).length}`,
    `📢 Force-join chats: ${(c.cfg.join_chats || []).length} • 📣 Post targets: ${(c.cfg.post_targets || []).length}`,
    `🕒 Server time: ${fmtTime(now(), c.cfg.tz)}`];
  await showA(c, l.join('\n'), [[B('🔄 Refresh', 'a:hl', 'success')], aBack('a:tl')]);
}
async function adminTools(c) {
  await showA(c, `🧰 <b>ADMIN TOOLS</b>\n${DIV}`, [
    [B('📈 Analytics', 'a:an', 'primary'), B('📅 Reports', 'a:rp', 'primary')],
    [B('💲 Quick Price Editor', 'a:qp', 'success'), B('🩺 System Health', 'a:hl')],
    [B('💾 Backup / Export', 'a:bk'), B('🚀 Growth', 'a:gr')],
    aBack()
  ]);
}

// ---------- routers (called from the main admin / user routers)
async function adminCb2(c, p) {
  const [a, x, y, z] = p;
  if (['ap', 'apt', 'apd', 'apl', 'apq', 'apr', 'apy', 'pma', 'pmas'].includes(a)) return adminApCb(c, a, x, y);
  if (['mk', 'jn', 'jnt', 'jna', 'jnr', 'pt', 'pta', 'ptr', 'ptt', 'ptx', 'prp', 'gf', 'gfn', 'gfv', 'gft', 'gfd', 'gfdy'].includes(a)) return adminMarketingCb(c, a, x, y);
  switch (a) {
    case 'tl': return adminTools(c);
    case 'an': return adminAnalytics(c);
    case 'rp': return showA(c, `📅 <b>REPORTS</b>\n${DIV}\n<blockquote>🕘 Auto daily report hour: <b>${c.cfg.report_hour >= 0 ? c.cfg.report_hour + ':00' : 'off'}</b>\n🗄 Auto daily backup hour: <b>${c.cfg.backup_hour >= 0 ? c.cfg.backup_hour + ':00' : 'off'}</b>\n🕒 Timezone: ${esc(c.cfg.tz)}</blockquote>\nHours use your store timezone. Send <code>-1</code> to turn off.`, [
      [B('📊 Last 24h', 'a:rpd:1', 'primary'), B('📊 7 days', 'a:rpd:7', 'primary'), B('📊 30 days', 'a:rpd:30', 'primary')],
      [B('🕘 Daily Report Hour', 'a:cn:report_hour:-1:23:a:rp'), B('🗄 Daily Backup Hour', 'a:cn:backup_hour:-1:23:a:rp')],
      [B('🗄 Backup Now', 'a:ex:full')],
      aBack('a:tl')]);
    case 'rpd': return showA(c, await buildReport(c, now() - (+x || 1) * 86400, `Report — last ${+x === 1 ? '24 hours' : x + ' days'}`), [[B('🔄 Refresh', `a:rpd:${x}`, 'success')], aBack('a:rp')]);
    case 'gr': return adminGrowth(c);
    case 'grt': { const g = await getGr(c.env); if (g[x]) g[x].on = g[x].on ? 0 : 1; await setGr(c.env, g); return adminGrowth(c); }
    case 'grn': { const g = await getGr(c.env); return ask(c, 'grn', '', `🔢 Send a number for <b>${esc(x)} → ${esc(y)}</b>\nCurrent: <code>${g[x] ? g[x][y] : '?'}</code> (range ${z} – ${p[4]})`, 'a:gr', [x, y, +z, +p[4]]); }
    case 'grl': { const g = await getGr(c.env); return ask(c, 'grl', '', `🎖 <b>Loyalty tiers</b>\nNow: <code>${esc(g.loy.tiers.map((t) => `${t.name} ${t.orders} ${t.pct}`).join(', '))}</code>\n\nSend tiers as: <code>NAME ORDERS PERCENT</code> separated by commas.\nExample: <code>Bronze 5 2, Silver 15 3, Gold 40 5</code>`, 'a:gr'); }
    case 'qp': return adminQp(c);
    case 'qps': return adminQpScope(c, +x);
    case 'qpa': return applyQp(c, +x, +y);
    case 'qpc': return ask(c, 'qpc', '', '✏️ Send the percentage change (example <code>7</code> or <code>-12.5</code>):', `a:qps:${x}`, +x);
    case 'qpu': return undoQp(c);
    case 'hl': return adminHealth(c);
    default: return adminHome(c);
  }
}
async function adminInput2(c, st, msg) {
  const d = st.data, text = (msg.text || '').trim();
  const bad = (m) => reply(c, `⚠️ ${m}`);
  if (['apl', 'apq', 'apy'].includes(d.t)) return adminApInput(c, d, text);
  if (['jna', 'pta', 'gfn'].includes(d.t)) return adminMarketingInput(c, d, text, msg);
  if (d.t === 'grn') {
    const [k, f, mn, mx] = d.x, n = parseNum(text);
    if (!(n >= mn && n <= mx)) return bad(`Send a number between ${mn} and ${mx}.`);
    const g = await getGr(c.env); g[k][f] = ['amt'].includes(f) ? round4(n) : Math.floor(n); await setGr(c.env, g);
    await clearState(c.env, c.uid); c.mid = null; return adminGrowth(c);
  }
  if (d.t === 'grl') {
    const tiers = text.split(',').map((s) => s.trim().split(/\s+/)).filter((a) => a.length >= 3).map((a) => ({ name: clip(a.slice(0, -2).join(' '), 16), orders: parseInt(a[a.length - 2], 10), pct: parseNum(a[a.length - 1]) }));
    if (!tiers.length || tiers.some((t) => !t.name || !(t.orders >= 1) || !(t.pct > 0 && t.pct <= 50))) return bad('Format: <code>Bronze 5 2, Silver 15 3, Gold 40 5</code> (percent 0-50).');
    const g = await getGr(c.env); g.loy.tiers = tiers; await setGr(c.env, g);
    await clearState(c.env, c.uid); c.mid = null; return adminGrowth(c);
  }
  if (d.t === 'qpc') {
    const n = parseNum(text);
    if (!(n > -90 && n < 1000) || n === 0) return bad('Send a percentage between -90 and 1000 (not 0).');
    await clearState(c.env, c.uid); c.mid = null; return applyQp(c, d.x, n);
  }
}
async function userCb2(c, p) {
  const [a, x] = p;
  switch (a) {
    case 'apay': return askApTx(c, x);
    case 'apc': return cancelApReq(c, x);
    case 'apv': return reVerifyAp(c, x);
    case 'nfy': return toggleNotify(c, +x);
    case 'claim': return doClaim(c, +x);
    case 'free': await clearState(c.env, c.uid); return showFreeList(c);
    case 'joined': {
      if (await isMember(c, c.uid, true)) return showHome(c);
      return tg(c.env, 'answerCallbackQuery', { callback_query_id: c.cbId, text: '❌ You have not joined yet. Join first, then tap again.', show_alert: true });
    }
    default: return showHome(c);
  }
}

// =====================================================================
//  RESELLER REST API
// =====================================================================
const JH = { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
const jres = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: JH });
const jerr = (m, s = 400) => jres({ ok: false, message: m }, s);

async function handleApi(req, env, url, c) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: JH });
  if (!c.cfg.api_on) return jerr('API is disabled.', 403);
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') || '');
  if (!m) return jerr('Missing or invalid API key.', 401);
  const user = await q1(env, 'SELECT * FROM atl_users WHERE api_hash=?', await sha256(m[1]));
  if (!user || user.banned) return jerr('Missing or invalid API key.', 401);
  const path = url.pathname.replace(/\/+$/, '');
  if (req.method === 'GET' && path === '/api/products') {
    const list = await productsWithStock(env, false, 'paid');
    return jres({ ok: true, count: list.length, data: list.map((p) => ({ id: p.id, name: p.name, price: p.price, stock: p.stock, currency: CUR })) });
  }
  if (req.method === 'GET' && path === '/api/balance') return jres({ ok: true, data: { balance: round4(user.balance), currency: CUR } });
  if (req.method === 'GET' && path === '/api/me') return jres({ ok: true, data: { id: user.id, username: user.username, balance: round4(user.balance), currency: CUR } });
  if (req.method === 'GET' && path === '/api/orders') {
    const rows = await qa(env, 'SELECT * FROM atl_orders WHERE user_id=? ORDER BY id DESC LIMIT 50', user.id);
    return jres({ ok: true, count: rows.length, data: rows.map((o) => ({ order_no: o.no, product_id: o.product_id, product: o.pname, quantity: o.qty, total: o.total, order_status: o.refunded ? 'refunded' : o.status, created_at: o.created })) });
  }
  if (req.method === 'POST' && path === '/api/order') {
    let body; try { body = await req.json(); } catch { return jerr('Invalid JSON body.'); }
    const pid = Number(body.product_id), qty = Number(body.qty ?? body.quantity ?? 1);
    const key = body.idempotency_key ? String(body.idempotency_key).slice(0, 100) : null;
    if (!Number.isInteger(pid) || pid < 1) return jerr('Invalid request: product_id is required.');
    if (!Number.isInteger(qty) || qty < 1 || qty > (c.cfg.qty_max || 50)) return jerr('Invalid request: qty must be between 1 and ' + (c.cfg.qty_max || 50) + '.');
    if (!c.cfg.api_orders_on || !c.cfg.open) return jerr('Orders are currently disabled.');
    if (key) {
      const ins = await qr(env, 'INSERT OR IGNORE INTO atl_idem(user_id,k,resp,ts) VALUES(?,?,NULL,?)', user.id, key, now());
      if (!ins.meta || ins.meta.changes < 1) {
        const ex = await q1(env, 'SELECT resp FROM atl_idem WHERE user_id=? AND k=?', user.id, key);
        if (ex && ex.resp) return jres(JSON.parse(ex.resp));
        return jerr('A request with this idempotency key is already in progress.', 409);
      }
    }
    const res = await purchase(env, user.id, pid, qty, 'api');
    if (!res.ok) {
      if (key) await qr(env, 'DELETE FROM atl_idem WHERE user_id=? AND k=? AND resp IS NULL', user.id, key);
      return jerr(res.msg, res.err === 'not_found' ? 404 : 400);
    }
    const out = { ok: true, data: { order_no: res.order.no, product_id: pid, quantity: qty, total: res.order.total, currency: CUR, order_status: 'completed', delivery: 'sent to linked Telegram account' } };
    if (key) await qr(env, 'UPDATE atl_idem SET resp=? WHERE user_id=? AND k=?', JSON.stringify(out), user.id, key);
    await deliver(env, user.id, res.order, res.product);
    c.waitUntil(afterSale(c, res.order, res.product, user));
    c.waitUntil(loyaltyAfter(c, res.order));
    return jres(out);
  }
  return jerr('Endpoint not found.', 404);
}

// =====================================================================
//  UPDATE ROUTER
// =====================================================================
async function handleCallback(c, cq) {
  const msg = cq.message;
  if (!msg) return;
  c.uid = cq.from.id; c.chat = msg.chat.id; c.mid = msg.message_id; c.cbId = cq.id;
  const data = cq.data || '';
  if (data === 'noop') return tg(c.env, 'answerCallbackQuery', { callback_query_id: cq.id });
  const u = await ensureUser(c, cq.from);
  const admin = isAdmin(c, c.uid);
  if (u.banned && !admin) return tg(c.env, 'answerCallbackQuery', { callback_query_id: cq.id, text: '🚫 Your account is banned.', show_alert: true });
  const parts = data.split(':');
  if (parts[0] === 'a' && !admin) return tg(c.env, 'answerCallbackQuery', { callback_query_id: cq.id, text: '⛔ Not allowed', show_alert: true });
  const isJoined = parts[0] === 'u' && parts[1] === 'joined';
  if (!isJoined) c.waitUntil(tg(c.env, 'answerCallbackQuery', { callback_query_id: cq.id }));
  if (parts[0] === 'u' && !isJoined && !admin && !(await isMember(c, c.uid))) return showJoin(c);
  if (parts[0] === 'a') return adminCb(c, parts.slice(1));
  return userCb(c, parts.slice(1));
}

async function handleMessage(c, msg) {
  if (!msg.from || msg.chat.type !== 'private') return;
  c.uid = msg.from.id; c.chat = msg.chat.id; c.mid = null;
  const text = (msg.text || '').trim();
  const cmd = text.startsWith('/') ? text.split(/\s+/)[0].split('@')[0].toLowerCase() : null;
  const arg = text.split(/\s+/)[1] || '';
  const u = await ensureUser(c, msg.from, cmd === '/start' ? arg : '');
  const admin = isAdmin(c, c.uid);
  if (u.banned && !admin) return reply(c, '🚫 Your account has been banned. Contact support if you think this is a mistake.');

  if (!admin && !(await isMember(c, c.uid))) return showJoin(c);
  if (cmd === '/cancel') { await clearState(c.env, c.uid); await reply(c, '✅ Cancelled.'); return showHome(c); }
  if (cmd) {
    await clearState(c.env, c.uid);
    switch (cmd) {
      case '/start': if (/^p_\d+$/.test(arg)) return showProduct(c, +arg.slice(2)); return showHome(c);
      case '/menu': return showHome(c);
      case '/redeem': if (!arg) return reply(c, '🎁 Send: <code>/redeem YOURCODE</code> (or just send the gift code as a message).'); return userRedeem(c, arg);
      case '/free': return showFreeList(c);
      case '/admin': if (!admin) return reply(c, '⛔ Not allowed.'); return adminHome(c);
      case '/shop': return showShop(c);
      case '/balance': return showWallet(c);
      case '/orders': return showOrders(c, 0);
      case '/help': return showInstructions(c);
      case '/support': return showSupport(c);
      case '/id': return reply(c, `🆔 Your ID: <code>${c.uid}</code>`);
      default: return showHome(c);
    }
  }
  const st = await getState(c.env, c.uid);
  if (st) {
    if (st.state === 'ainp' && admin) return adminInput(c, st, msg);
    if (st.state !== 'ainp') { const r = await userState(c, st, msg); if (r !== false) return; }
  }
  if (msg.photo || msg.document) return reply(c, 'ℹ️ To send payment proof, open <b>Add Funds</b> first.', [[B('💸 Add Funds', 'u:dep', 'primary'), homeBtn()]]);
  if (/^[A-Za-z0-9]{4,20}$/.test(text) && (await q1(c.env, 'SELECT 1 x FROM atl_gifts WHERE code=?', text.toUpperCase()))) return userRedeem(c, text);
  return showHome(c);
}

async function handleUpdate(env, ctx, upd) {
  await ensureSchema(env);
  const ins = await qr(env, 'INSERT OR IGNORE INTO atl_seen(id,ts) VALUES(?,?)', 'u' + upd.update_id, now());
  if (!ins.meta || ins.meta.changes < 1) return;
  if (upd.update_id % 40 === 0) await qr(env, 'DELETE FROM atl_seen WHERE ts<?', now() - 86400 * 2);
  const cfg = await loadCfg(env);
  const c = { env, cfg, waitUntil: (p) => ctx.waitUntil(Promise.resolve(p).catch((e) => console.error('bg', e))) };
  try {
    if (upd.callback_query) await handleCallback(c, upd.callback_query);
    else if (upd.message) await handleMessage(c, upd.message);
  } catch (e) {
    console.error('update error', e && e.stack || e);
    const to = (upd.callback_query && upd.callback_query.from.id) || (upd.message && upd.message.from && upd.message.from.id);
    if (to) sendMsg(env, to, '⚠️ Something went wrong. Please try again.').catch(() => {});
    if (to && isAdmin(c, to)) sendMsg(env, to, `<code>${esc(String(e && e.message || e)).slice(0, 500)}</code>`).catch(() => {});
  }
}

async function setupWebhook(req, env, url) {
  await ensureSchema(env);
  const origin = url.origin;
  const hook = await tgRaw(env, 'setWebhook', { url: origin + '/webhook', secret_token: env.WEBHOOK_SECRET, allowed_updates: ['message', 'callback_query'], drop_pending_updates: false, max_connections: 40 });
  const base = [
    { command: 'start', description: 'Open main menu' }, { command: 'shop', description: 'Browse products' },
    { command: 'balance', description: 'My wallet' }, { command: 'orders', description: 'My orders' },
    { command: 'help', description: 'How to order' }, { command: 'support', description: 'Contact support' }
  ];
  const cmds = await tgRaw(env, 'setMyCommands', { commands: base });
  if (env.ADMIN_ID) await tgRaw(env, 'setMyCommands', { commands: [...base, { command: 'admin', description: 'Admin panel' }], scope: { type: 'chat', chat_id: Number(env.ADMIN_ID) } });
  const cfg = await loadCfg(env);
  cfg.origin = origin;
  await kvSet(env, 'cfg', cfg);
  const me = await tgRaw(env, 'getMe', {});
  return new Response(JSON.stringify({ ok: hook.ok, webhook: hook, commands: cmds.ok, bot: me.result && me.result.username, origin, admin_id_set: !!env.ADMIN_ID }, null, 2), { headers: { 'content-type': 'application/json' } });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    try {
      if (url.pathname === '/webhook' && req.method === 'POST') {
        if (!env.WEBHOOK_SECRET || req.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
        const upd = await req.json();
        ctx.waitUntil(handleUpdate(env, ctx, upd).catch((e) => console.error('fatal', e && e.stack || e)));
        return new Response('ok');
      }
      if (url.pathname === '/setup') {
        if (!env.WEBHOOK_SECRET || url.searchParams.get('secret') !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
        return setupWebhook(req, env, url);
      }
      if (url.pathname === '/__bc') {
        if (!env.WEBHOOK_SECRET || url.searchParams.get('secret') !== env.WEBHOOK_SECRET) return new Response('forbidden', { status: 403 });
        await ensureSchema(env);
        const r = await bcStep(env, +(env.BC_BATCH || 40));
        if (r.more) {
          const cfg = await loadCfg(env);
          if (cfg.origin) ctx.waitUntil(fetch(`${cfg.origin}/__bc?secret=${encodeURIComponent(env.WEBHOOK_SECRET)}`).catch(() => {}));
        }
        return new Response(JSON.stringify(r));
      }
      if (url.pathname.startsWith('/api/')) {
        await ensureSchema(env);
        const cfg = await loadCfg(env);
        const c = { env, cfg, waitUntil: (p) => ctx.waitUntil(Promise.resolve(p).catch(() => {})) };
        return await handleApi(req, env, url, c);
      }
      return new Response(`${BRAND.name} bot is running.`, { headers: { 'content-type': 'text/plain' } });
    } catch (e) {
      console.error('fetch error', e && e.stack || e);
      return url.pathname.startsWith('/api/') ? jerr('Internal error.', 500) : new Response('error', { status: 500 });
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runCron(env, ctx).catch((e) => console.error('cron', e)));
  }
};
