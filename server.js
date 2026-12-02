// Запуск: BOT_TOKEN=... ADMIN_ID=ваш_telegram_id WEBAPP_URL=https://ваш-домен node server.js   (Node 22.13+, без зависимостей; SQLite встроен)
// DATA_DIR - папка для bear.db и бэкапа (по умолчанию рядом с server.js). WEBHOOK_SECRET - любая строка: включает вебхук Telegram (нужен WEBAPP_URL на HTTPS), без неё работает long polling.
// SUPPORT - контакт поддержки для /support (необязательно, например @username).
// WEBAPP_URL - адрес Mini App: кнопка «Открыть» под сообщением /start открывает его.
// Сервер нужно держать на HTTPS-домене и указать его в BotFather как адрес Mini App.
const crypto = require('crypto'), fs = require('fs'), http = require('http'), path = require('path'), zlib = require('zlib');
const { BOT_TOKEN, ADMIN_ID, PORT = 3000 } = process.env;
if (!BOT_TOKEN) throw new Error('Укажите BOT_TOKEN');
const CHANNEL = process.env.CHANNEL || '@BearDropNews', FREE_COOLDOWN_H = 24, WEBAPP_URL = process.env.WEBAPP_URL || 'https://beardoog.onrender.com/';
if (!WEBAPP_URL) console.warn('WEBAPP_URL не задан: кнопка «Открыть» в /start не появится');
const FREEW = [24, 18, 14, 11, 9, 7, 5, 4, 3, 2, 1.5, 1, 0.5]; // шансы 1..13, должны совпадать с index.html
const UNW = [19.5, 15, 12, 10, 8, 7, 6, 5, 4, 3, 2.5, 2, 1.5, 1.5, 1, 1, 0.7, 0.3]; // шансы 3..20, должны совпадать с index.html
const DB = path.join(__dirname, 'db.json');
let DatabaseSync; try { ({ DatabaseSync } = require('node:sqlite')); } catch { throw new Error('Нужен Node 22.13+ (встроенный SQLite)'); }
const DATA_DIR = process.env.DATA_DIR || __dirname; fs.mkdirSync(DATA_DIR, { recursive: true });
const SQL = new DatabaseSync(path.join(DATA_DIR, 'bear.db'));
SQL.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS wds(id INTEGER PRIMARY KEY, uid INTEGER, st TEXT, t INTEGER, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS wds_st ON wds(st, t);`);
let db, MIGRATED = false;
const mrow = SQL.prepare("SELECT v FROM meta WHERE k='main'").get();
if (mrow) {                                           // рабочий набор держим в памяти: игроки и заявки грузятся один раз при старте
  db = JSON.parse(mrow.v); db.users = {}; db.wds = [];
  for (const r of SQL.prepare('SELECT id,data FROM users').all()) db.users[r.id] = JSON.parse(r.data);
  for (const r of SQL.prepare('SELECT data FROM wds ORDER BY id').all()) db.wds.push(JSON.parse(r.data));
} else if (fs.existsSync(DB)) { db = JSON.parse(fs.readFileSync(DB, 'utf8')); MIGRATED = true; }   // первый запуск: переносим старый db.json
else db = { users: {}, offset: 0 };
db.users = db.users || {}; db.offset = db.offset || 0;
db.wds = db.wds || [];         // заявки на вывод: { id, uid, kind, a | items, to, k, who, t, st: pending|canceled|done }
db.wiz = db.wiz || {};        // незавершённые мастера /newcase: { adminId: { step, name, price, img, drops } }
db.gifts = db.gifts || {};    // подарки, добавленные админом в боте: { g1: { k, n, r, v, ct, t } }, картинки в gifts/<k>.img
db.cases = db.cases || {};    // кейсы, добавленные админом в боте: { id: { id, n, p, d: [{k, v, w}], ct, t } }, картинки лежат в cases/<id>.img
db.promos = db.promos || {};   // { КОД: { c: звёзды, k: подарок, max: лимит (0 = без лимита), used: [id игроков] } }
db.sup = db.sup || {};         // игроки, которые ввели /support и пишут обращение: { uid: время }
db.supR = db.supR || {};       // админ отвечает на обращение: { adminId: id обращения }
db.banner = db.banner || null; // баннер на главном экране: { id, text, code, t }
db.tix = db.tix || {};         // обращения: { id: { id, uid, who, text, t, mid, st: open|replied|ignored } }
const ITEM_KEYS = ['Polar_Bear', 'Football_Bear', 'Bear_New_Year', 'Easter_Bear', 'Pink_Bear', 'Bear_Zombie', 'Bear_Terrorist', 'Clover', 'King_Dog', 'Tama_Rainbow', 'Tama_Silver', 'Gift_Heart', 'Gift_Teddy', 'Gift_Box', 'Gift_Cake', 'Gift_Bouquet', 'Gift_Rocket', 'Gift_Champagne', 'Gift_Trophy', 'Gift_Diamond']; // как в index.html
const CASE_DIR = path.join(__dirname, 'cases'); fs.mkdirSync(CASE_DIR, { recursive: true });
const GIFT_DIR = path.join(__dirname, 'gifts'); fs.mkdirSync(GIFT_DIR, { recursive: true });
const touched = new Set(), touchedW = new Set(), ser = new Map(), wdIdx = new Map();
const upU = SQL.prepare('INSERT INTO users(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data');
const upW = SQL.prepare('INSERT INTO wds(id,uid,st,t,data) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET st=excluded.st,data=excluded.data');
const upM = SQL.prepare("INSERT INTO meta(k,v) VALUES('main',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v");
let saveTimer = null, metaSer = '';
const flush = () => {                                   // одна транзакция: пишутся только изменившиеся игроки и заявки
  saveTimer = null;
  const us = [...touched], ws = [...touchedW]; touched.clear(); touchedW.clear();
  try {
    const { users, wds, ...meta } = db, ms = JSON.stringify(meta), sv = [];
    SQL.exec('BEGIN');
    try {
      for (const id of us) { const o = db.users[id]; if (!o) continue; const x = JSON.stringify(o); if (ser.get(id) !== x) { upU.run(Number(id), x); sv.push([id, x]); } }
      for (const w of ws) upW.run(w.id, Number(w.uid), w.st, w.t, JSON.stringify(w));
      if (ms !== metaSer) upM.run(ms);
      SQL.exec('COMMIT'); metaSer = ms; for (const [id, x] of sv) ser.set(id, x);
    } catch (e) { SQL.exec('ROLLBACK'); throw e; }
  } catch (e) { us.forEach(i => touched.add(i)); ws.forEach(w => touchedW.add(w)); console.error('Ошибка сохранения:', e.message); }
};
const save = () => { if (!saveTimer) saveTimer = setTimeout(flush, 300); };
const saveNow = () => { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } flush(); };
const idxW = w => { const k = String(w.uid); (wdIdx.get(k) || wdIdx.set(k, []).get(k)).push(w); };
db.wds.forEach(idxW);
if (MIGRATED) {
  Object.keys(db.users).forEach(i => touched.add(i)); db.wds.forEach(w => touchedW.add(w)); flush();
  try { fs.renameSync(DB, DB + '.migrated'); } catch {}
  console.log(`Миграция db.json в SQLite: игроков ${Object.keys(db.users).length}, заявок ${db.wds.length}`);
}
for (const sg of ['SIGINT', 'SIGTERM']) process.on(sg, () => { flush(); try { SQL.close(); } catch {} process.exit(0); });
process.on('uncaughtException', e => console.error('uncaughtException:', e));
process.on('unhandledRejection', e => console.error('unhandledRejection:', e));
const sleep = ms => new Promise(r => setTimeout(r, ms));
setInterval(() => { try { SQL.exec(`DELETE FROM wds WHERE st!='pending' AND t<${Date.now() - 30 * 864e5}`); } catch {} }, 6 * 3600e3).unref();
setInterval(() => {                                      // резервная копия базы раз в 6 часов
  try { const f = path.join(DATA_DIR, 'backup.db'); fs.rmSync(f, { force: true }); SQL.exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`); } catch (e) { console.error('backup:', e.message); }
}, 6 * 3600e3).unref();
const WEBKEY = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
// Вход из обычного браузера: Telegram Login Widget -> подписанный токен сессии на 30 дней (без хранения на сервере)
const WEBLOGIN_KEY = crypto.createHash('sha256').update(BOT_TOKEN).digest(), WEBSESS = crypto.createHmac('sha256', 'WebSession').update(BOT_TOKEN).digest();
let BOT_USERNAME = (process.env.BOT_USERNAME || '').replace(/^@/, '');
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const mkWebToken = u => {
  const p = Buffer.from(JSON.stringify({ id: u.id, first_name: u.first_name, username: u.username, photo_url: u.photo_url, exp: Date.now() + 30 * 864e5 })).toString('base64url');
  return 'web.' + p + '.' + crypto.createHmac('sha256', WEBSESS).update(p).digest('hex');
};
const RL = new Map(), busy = new Set(), IMG = new Map(), LC = {};   // лимиты, блокировки, кэш картинок, кэш списков кейсов/подарков
const limited = id => { const n = Date.now(), a = (RL.get(id) || []).filter(t => n - t < 10000); a.push(n); RL.set(id, a); return a.length > 40; };
setInterval(() => { const n = Date.now(); for (const [k, v] of RL) if (n - v[v.length - 1] > 10000) RL.delete(k); }, 30000).unref();
let pageC = { m: 0, raw: null, gz: null, etag: '' };     // index.html: кэш + ETag, повторные открытия отвечают 304 без загрузки 400+ КБ
const page = () => {
  const f = path.join(__dirname, 'index.html'), m = fs.statSync(f).mtimeMs;
  if (m !== pageC.m) { const raw = fs.readFileSync(f); pageC = { m, raw, gz: zlib.gzipSync(raw, { level: 9 }), etag: '"' + crypto.createHash('md5').update(raw).digest('hex') + '"' }; }
  return pageC;
};
const addWd = w => {
  w.id = db.wid = (db.wid || 0) + 1; w.t = Date.now(); w.st = 'pending'; db.wds.push(w); idxW(w); touchedW.add(w);
  if (db.wds.length > 20000) { db.wds = db.wds.filter(x => x.st === 'pending' || x.t > Date.now() - 30 * 864e5); wdIdx.clear(); db.wds.forEach(idxW); }
  return w.id;
};
const U = id => { touched.add(String(id)); save(); return db.users[id] || (db.users[id] = { credit: 0, paid: 0, charges: [] }); };
const GAME_DEFAULT = { bal: 0, inv: [], opened: 0, spent: 0, ut: 0, uw: 0, promos: [], wd: [], nid: 1, migrated: false };
const gameOf = r => { const g = r.game ||= { ...GAME_DEFAULT, inv: [], promos: [], wd: [] }; for (const [k,v] of Object.entries(GAME_DEFAULT)) if (g[k] === undefined) g[k] = Array.isArray(v) ? [] : v; return g; };
const BASE_ITEMS = {
  Polar_Bear:['Polar Bear','gray',50], Football_Bear:['Football Bear','green',50], Bear_New_Year:['New Year Bear','blue',50],
  Easter_Bear:['Easter Bear','purple',50], Pink_Bear:['Pink Bear','pink',50], Bear_Zombie:['Zombie Bear','red',50],
  Bear_Terrorist:['Terrorist Bear','gold',50], Clover:['Lucky Clover','lucky',900], King_Dog:['King Dog','nft',1300],
  Tama_Rainbow:['Rainbow Tama','nft',700], Tama_Silver:['Silver Tama','nft',700],
  Gift_Heart:['Heart','gray',15], Gift_Teddy:['Teddy Bear','gray',15], Gift_Box:['Gift Box','green',25], Gift_Cake:['Cake','blue',50], Gift_Bouquet:['Bouquet','blue',50], Gift_Rocket:['Rocket','blue',50], Gift_Champagne:['Champagne','blue',50], Gift_Trophy:['Trophy','purple',100], Gift_Diamond:['Diamond','purple',100]
};
const itemMeta = k => {
  if (BASE_ITEMS[k]) { const [n,r,v] = BASE_ITEMS[k]; return { k,n,r,v }; }
  if (db.gifts[k]) { const g=db.gifts[k]; return { k,n:g.n,r:g.r,v:g.v }; }
  const cm=/^coin(\d+)$/.exec(String(k)); if(cm) return {k,n:'Звёзды',r:'gold',v:+cm[1],coin:true};
  return null;
};
const addGameItem = (g,k) => { const m=itemMeta(k); if(!m) return null; const x={id:g.nid++,k}; g.inv.push(x); return x; };
const weighted = list => { const sum=list.reduce((a,x)=>a+(+x.w||0),0); let z=Math.random()*sum; for(const x of list){z-=+x.w||0;if(z<0)return x;} return list[list.length-1]; };
const gameSnapshot = r => { const g=gameOf(r); return {bal:g.bal,inv:g.inv,opened:g.opened,spent:g.spent,ut:g.ut,uw:g.uw,promos:g.promos,wd:g.wd,nid:g.nid,force:g.force||'',paid:r.paid||0}; };

const hasWebApp = rm => !!rm && Array.isArray(rm.inline_keyboard) && rm.inline_keyboard.some(row => row.some(x => x && x.web_app));
const withPlay = (m, b) => {                           // к каждому исходящему сообщению добавляем кнопку «Играть» (мини-апп)
  if (!WEBAPP_URL || !b || !(m === 'sendMessage' || m === 'sendPhoto' || m === 'editMessageText')) return b;
  if (b.reply_markup && !Array.isArray(b.reply_markup.inline_keyboard)) return b;   // reply-клавиатуры и т.п. не трогаем
  if (hasWebApp(b.reply_markup)) return b;             // кнопка уже есть (например «Открыть» в /start)
  const row = [{ text: '🎮 Играть', web_app: { url: WEBAPP_URL } }];
  return { ...b, reply_markup: { inline_keyboard: [...(b.reply_markup ? b.reply_markup.inline_keyboard : []), row] } };
};
const tg = async (m, b, n = 0) => {                     // при лимите Telegram (429) ждём retry_after и повторяем
  b = withPlay(m, b);
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${m}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b), signal: AbortSignal.timeout(m === 'getUpdates' ? 60000 : 15000)
  }).then(r => r.json());
  if (r.error_code === 429 && n < 2 && m !== 'getUpdates') { await sleep(((r.parameters && r.parameters.retry_after) || 1) * 1000 + 100); return tg(m, b, n + 1); }
  return r;
};

// Проверка подписи initData от Telegram
function auth(init) {
  if (typeof init === 'string' && init.startsWith('web.')) {       // сессия из браузера
    const [, p, sig] = init.split('.'); if (!p || !sig) return null;
    if (!safeEq(sig, crypto.createHmac('sha256', WEBSESS).update(p).digest('hex'))) return null;
    try { const u = JSON.parse(Buffer.from(p, 'base64url').toString()); return u.exp > Date.now() && Number.isSafeInteger(u.id) ? u : null; } catch { return null; }
  }
  const p = new URLSearchParams(init || ''), h = p.get('hash'); p.delete('hash');
  const str = [...p].map(([k, v]) => k + '=' + v).sort().join('\n');
  const key = WEBKEY;
  if (!h || crypto.createHmac('sha256', key).update(str).digest('hex') !== h) return null;
  if (Date.now() / 1000 - Number(p.get('auth_date')) > 86400) return null;
  try { return JSON.parse(p.get('user')); } catch { return null; }
}
// Баннер виден игроку, пока промокод существует, не исчерпан и не активирован им
const bannerFor = uid => {
  const b = db.banner, p = b && db.promos[b.code];
  if (!p || p.used.includes(uid) || (p.max && p.used.length >= p.max)) return null;
  return { id: b.id, text: b.text, code: b.code, c: p.c, k: p.k || '' };
};
const findUser = t => {                                   // игрок по Telegram ID или @username (должен хотя бы раз открыть игру)
  t = String(t || '').trim().replace(/^@/, ''); if (!t) return null;
  if (/^\d+$/.test(t)) return db.users[t] ? { id: t, rec: db.users[t] } : null;
  const low = t.toLowerCase(), id = Object.keys(db.users).find(i => String(db.users[i].uname || '').toLowerCase() === low);
  return id ? { id, rec: db.users[id] } : null;
};
const giveGift = (to, k) => {
  const m = itemMeta(k); if (!m || m.coin) return { err: 'Подарок не найден' };
  const f = findUser(to); if (!f) return { err: 'Игрок не найден (он должен хотя бы раз открыть игру)' };
  const o = U(f.id); addGameItem(gameOf(o), k); saveNow();
  say(f.id, `🎁 Вы получили подарок: <b>${ESC(m.n)}</b>\nОн уже в вашем инвентаре.`, play('🎮 Открыть игру'));
  return { name: m.n, to: f.id };
};
const notify = t => ADMIN_ID && tg('sendMessage', { chat_id: ADMIN_ID, text: t });

const handle = async (q, s) => {
  s.setHeader('X-Content-Type-Options', 'nosniff'); s.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (q.method !== 'GET' && q.method !== 'POST') { s.writeHead(405); return s.end(); }
  if (q.method === 'GET') {
    const pth = q.url.split('?')[0];
    if (pth === '/api/config') { s.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return s.end(JSON.stringify({ bot: BOT_USERNAME })); }
    if (pth === '/health') { s.writeHead(200, { 'Content-Type': 'text/plain' }); return s.end('ok'); }
    const im = /^\/(gimg\/g\d+|cimg\/\d+)$/.exec(pth);   // картинки: кэш в памяти + ETag
    if (im) {
      const [kind, id] = im[1].split('/'), meta = kind === 'gimg' ? db.gifts[id] : db.cases[id];
      if (!meta) { s.writeHead(404); return s.end(); }
      let e = IMG.get(im[1]);
      if (!e) {
        try { const b = fs.readFileSync(path.join(kind === 'gimg' ? GIFT_DIR : CASE_DIR, id + '.img')); e = { b, ct: meta.ct, tag: '"' + crypto.createHash('md5').update(b).digest('hex') + '"' }; if (IMG.size > 300) IMG.clear(); IMG.set(im[1], e); }
        catch { s.writeHead(404); return s.end(); }
      }
      const h = { 'Content-Type': e.ct, 'Cache-Control': 'public, max-age=3600', ETag: e.tag };
      if (q.headers['if-none-match'] === e.tag) { s.writeHead(304, h); return s.end(); }
      s.writeHead(200, h); return s.end(e.b);
    }
    if (pth !== '/' && pth !== '/index.html') { s.writeHead(404); return s.end(); }
    const pg = page(), h = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding', ETag: pg.etag };
    if (q.headers['if-none-match'] === pg.etag) { s.writeHead(304, { ETag: pg.etag }); return s.end(); }
    if (/\bgzip\b/.test(q.headers['accept-encoding'] || '')) { h['Content-Encoding'] = 'gzip'; s.writeHead(200, h); return s.end(pg.gz); }
    s.writeHead(200, h);
    return s.end(pg.raw);
  }
  const chunks = []; let size = 0;
  for await (const c of q) { size += c.length; if (size > 65536) { s.writeHead(413); return s.end(); } chunks.push(c); }
  const body = Buffer.concat(chunks).toString('utf8');
  let d = {}; try { d = JSON.parse(body); } catch {}
  if (q.url === '/tg') {                                // вебхук Telegram: отвечаем сразу, обновление обрабатываем параллельно
    if (!WH_TOKEN || q.headers['x-telegram-bot-api-secret-token'] !== WH_TOKEN) { s.writeHead(403); return s.end(); }
    s.writeHead(200); s.end(); processUpdate(d); return;
  }
  const out = o => { s.writeHead(200, { 'Content-Type': 'application/json' }); s.end(JSON.stringify(o)); };
  if (q.url === '/api/weblogin') {                      // проверка данных Telegram Login Widget
    const w = d.data && typeof d.data === 'object' && !Array.isArray(d.data) ? d.data : {}, hash = String(w.hash || '');
    const str = Object.keys(w).filter(k => k !== 'hash').sort().map(k => k + '=' + w[k]).join('\n');
    if (!hash || !safeEq(hash, crypto.createHmac('sha256', WEBLOGIN_KEY).update(str).digest('hex')) || !(Date.now() / 1000 - Number(w.auth_date) < 86400) || !/^\d{1,15}$/.test(String(w.id)))
      return out({ ok: false, err: 'Не удалось войти через Telegram' });
    const user = { id: Number(w.id), first_name: String(w.first_name || '').slice(0, 64), username: String(w.username || '').slice(0, 64), photo_url: /^https:\/\//.test(String(w.photo_url || '')) ? String(w.photo_url).slice(0, 300) : '' };
    return out({ ok: true, token: mkWebToken(user), user });
  }
  const u = auth(d.initData); if (!u || !u.id) return out({ ok: false, err: 'Нет авторизации' });
  if (limited(u.id)) return out({ ok: false, err: 'Слишком много запросов, подождите' });
  const r = U(u.id), who = `${u.first_name || ''} ${u.username ? '@' + u.username : ''} (id ${u.id})`;

  const isAdm = !!ADMIN_ID && String(u.id) === String(ADMIN_ID);
  if ((r.uname || '') !== (u.username || '')) { r.uname = u.username || ''; touched.add(String(u.id)); }
  const game = gameOf(r);
  if (q.url === '/api/game/migrate') {
    if (!game.migrated) {
      const old = d.state && typeof d.state === 'object' ? d.state : {};
      const hasLegacy = Number(old.bal)>0 || (Array.isArray(old.inv)&&old.inv.length>0) || Number(old.opened)>0 || Number(old.spent)>0 || Number(old.ut)>0 || Number(old.uw)>0 || (Array.isArray(old.promos)&&old.promos.length>0);
      if (hasLegacy) {
        game.bal = Math.max(0, Math.min(10000000, Math.floor(Number(old.bal)||0)));
        game.inv = Array.isArray(old.inv) ? old.inv.slice(0,1000).map(x=>{ const m=itemMeta(String(x.k||'')); return m?{id:game.nid++,k:m.k}:null; }).filter(Boolean) : [];
        game.opened = Math.max(0,Math.floor(Number(old.opened)||0)); game.spent=Math.max(0,Math.floor(Number(old.spent)||0));
        game.ut=Math.max(0,Math.floor(Number(old.ut)||0)); game.uw=Math.max(0,Math.floor(Number(old.uw)||0));
        game.promos=Array.isArray(old.promos)?old.promos.filter(x=>typeof x==='string').slice(-500):[];
        game.wd=[]; game.migrated=true; saveNow();
      }
    }
    return out({ok:true,game:gameSnapshot(r),adm:isAdm,paid:r.paid||0,banner:bannerFor(u.id)});
  }
  if (q.url === '/api/game/open') {
    const id=String(d.case||''), count=Math.max(1,Math.min(5,Math.floor(+d.count)||1));
    let price=0,list=[];
    if(id==='bear'){price=50;list=[['Polar_Bear',25.6],['Football_Bear',16],['Bear_New_Year',7],['Easter_Bear',3.5],['Pink_Bear',1.2],['Bear_Zombie',.4],['Bear_Terrorist',.2],['coin25',22],['coin30',15],['coin35',9],['Clover',.1]] .map(([k,w])=>({k,w}));}
    else if(id==='nft'){price=1400;list=[{k:'Clover',w:60},{k:'Tama_Rainbow',w:12.5},{k:'Tama_Silver',w:12.5},{k:'King_Dog',w:15}];}
    else if(/^c\d+$/.test(id)){const c=db.cases[+id.slice(1)];if(!c)return out({ok:false,err:'Кейс не найден'});price=c.p;list=c.d||[];}
    else return out({ok:false,err:'Неизвестный кейс'});
    if(!Array.isArray(list)||!list.length||list.reduce((a,x)=>a+(+x.w||0),0)<=0)return out({ok:false,err:'В кейсе пока нет призов'});
    if(list.some(x=>x.k&&!itemMeta(x.k)))return out({ok:false,err:'Приз кейса недоступен'});
    if(game.bal<price*count)return out({ok:false,err:'Не хватает звёзд'});
    const rewards=[];game.bal-=price*count;game.opened+=count;game.spent+=price*count;
    for(let i=0;i<count;i++){
      let d0=weighted(list); let m;
      if(isAdm&&game.force&&itemMeta(game.force)){d0={k:game.force};game.force='';}   // гарантированный дроп для админа (один раз)
      if(d0.k)m=itemMeta(d0.k);
      else m={k:'coin'+Math.max(1,Math.floor(+d0.v||1)),n:'Звёзды',r:'gold',v:Math.max(1,Math.floor(+d0.v||1)),coin:true};
      if(m.coin)game.bal+=m.v; else {const inv=addGameItem(game,m.k);rewards.push({...m,id:inv.id});continue;}
      rewards.push(m);
    }
    saveNow();return out({ok:true,rewards,game:gameSnapshot(r)});
  }
  if (q.url === '/api/game/sell') {
    const ids=Array.isArray(d.ids)?d.ids.map(Number).filter(Number.isSafeInteger):[]; if(!ids.length)return out({ok:false,err:'Выберите предметы'});
    const found=game.inv.filter(x=>ids.includes(x.id)); if(found.length!==ids.length)return out({ok:false,err:'Некоторые предметы уже недоступны'});
    let total=0; for(const x of found){const m=itemMeta(x.k);if(!m)return out({ok:false,err:'Предмет недоступен'});total+=m.v;}
    game.inv=game.inv.filter(x=>!ids.includes(x.id));game.bal+=total;saveNow();return out({ok:true,total,game:gameSnapshot(r)});
  }
  if (q.url === '/api/game/upgrade') {
    const ids=Array.isArray(d.ids)?d.ids.map(Number).filter(Number.isSafeInteger):[], target=String(d.target||''), bet=Math.max(0,Math.floor(+d.bet||0));
    const tm=itemMeta(target), found=game.inv.filter(x=>ids.includes(x.id));
    if(!tm||found.length!==ids.length||(!found.length&&!bet))return out({ok:false,err:'Некорректная попытка'});
    if(bet>game.bal)return out({ok:false,err:'Недостаточно звёзд'});
    let sum=bet;for(const x of found){const m=itemMeta(x.k);if(!m)return out({ok:false,err:'Предмет недоступен'});sum+=m.v;}
    const chance=Math.min(50,Math.round(sum/tm.v*.8*1000)/10);if(!(chance>0))return out({ok:false,err:'Шанс равен нулю'});
    const win=Math.random()*100<chance;game.bal-=bet;game.inv=game.inv.filter(x=>!ids.includes(x.id));game.ut++;
    if(win){game.uw++;const x=addGameItem(game,target);}
    saveNow();return out({ok:true,win,chance,game:gameSnapshot(r)});
  }
  if (q.url === '/api/game/admin-balance') {
    if(!isAdm)return out({ok:false,err:'Нет доступа'});const v=Math.max(0,Math.min(10000000,Math.floor(+d.value||0)));game.bal=v;saveNow();return out({ok:true,game:gameSnapshot(r)});
  }
  if (q.url === '/api/game/admin-force') {               // админ выбирает предмет, который выпадет в следующем открытом кейсе ('' = сброс)
    if(!isAdm)return out({ok:false,err:'Нет доступа'});
    const k=String(d.k||''); if(k){const m=itemMeta(k);if(!m||m.coin)return out({ok:false,err:'Предмет не найден'});}
    game.force=k;saveNow();return out({ok:true,game:gameSnapshot(r)});
  }
  if (q.url === '/api/game/admin-give') {                // админ выдаёт подарок/NFT любому игроку по ID или @username
    if(!isAdm)return out({ok:false,err:'Нет доступа'});
    const res=giveGift(String(d.to||''),String(d.k||''));
    return out(res.err?{ok:false,err:res.err}:{ok:true,name:res.name,to:res.to});
  }
  if (q.url === '/api/game/admin-gift') {
    if(!isAdm)return out({ok:false,err:'Нет доступа'});
    const k=String(d.k||''),m=itemMeta(k);if(!m||m.coin)return out({ok:false,err:'Подарок не найден'});
    const item=addGameItem(game,k);saveNow();return out({ok:true,item,game:gameSnapshot(r)});
  }

  if (q.url === '/api/gifts' || q.url === '/api/cases') {   // список один для всех - собираем раз в 5 секунд
    const k = q.url, c = LC[k];
    if (!c || Date.now() - c.t > 5000) LC[k] = { t: Date.now(), s: JSON.stringify({ ok: true, list: k === '/api/gifts' ? Object.values(db.gifts).map(g => ({ k: g.k, n: g.n, r: g.r, v: g.v })) : Object.values(db.cases).map(c => ({ id: c.id, n: c.n, p: c.p, d: c.d })) }) };
    s.writeHead(200, { 'Content-Type': 'application/json' }); return s.end(LC[k].s);
  }
  if (q.url === '/api/me') {
    const wd = (wdIdx.get(String(u.id)) || []).slice(-50).reverse().map(w => ({ id:w.id,st:w.st,t:w.t,kind:w.kind,a:w.a,items:w.items,to:w.to,k:w.k }));
    return out({ ok: true, credit: r.credit, paid: r.paid, adm: isAdm, wd, banner: bannerFor(u.id), game: gameSnapshot(r) });
  }


  if (q.url === '/api/promo/use') {                     // активация промокода любым игроком
    const c = String(d.code || '').trim().toUpperCase(), p = db.promos[c];
    if (!p) return out({ ok: false, err: 'Такого промокода нет' });
    if (p.used.includes(u.id)) return out({ ok: false, err: 'Промокод уже использован' });
    if (p.max && p.used.length >= p.max) return out({ ok: false, err: 'Лимит активаций исчерпан' });
    p.used.push(u.id); r.credit += p.c; game.bal += p.c; if(p.k) addGameItem(game,p.k); if(!game.promos.includes(c))game.promos.push(c); saveNow();           // звёзды зачисляются через /api/me, как пополнение
    return out({ ok: true, c: p.c, k: p.k });
  }

  if (q.url.startsWith('/api/promo/')) {                // управление промокодами - только админ
    if (!isAdm) return out({ ok: false, err: 'Нет доступа' });
    if (q.url === '/api/promo/list')
      return out({ ok: true, list: Object.entries(db.promos).map(([code, p]) => ({ code, c: p.c, k: p.k, max: p.max, n: p.used.length })) });
    const code = String(d.code || '').trim().toUpperCase();
    if (q.url === '/api/promo/delete') { delete db.promos[code]; save(); return out({ ok: true }); }
    if (q.url === '/api/promo/create') {
      const c = Math.floor(d.c) || 0, max = Math.floor(d.max) || 0, k = d.k || '';
      if (!/^[A-Z0-9_-]{3,32}$/.test(code)) return out({ ok: false, err: 'Код: 3-32 символа, латиница, цифры, - и _' });
      if (c < 0 || c > 1e6 || max < 0 || max > 1e6 || (k && (!itemMeta(k) || itemMeta(k).coin)) || (!c && !k)) return out({ ok: false, err: 'Неверные параметры' });
      if (db.promos[code]) return out({ ok: false, err: 'Такой код уже есть' });
      if (Object.keys(db.promos).length >= 500) return out({ ok: false, err: 'Слишком много промокодов' });
      db.promos[code] = { c, k, max, used: [] }; save();
      return out({ ok: true });
    }
  }


  if (q.url.startsWith('/api/wd/')) {                   // заявки на вывод - только админ
    if (!isAdm) return out({ ok: false, err: 'Нет доступа' });
    if (q.url === '/api/wd/list')
      return out({ ok: true, list: db.wds.filter(w => w.st === 'pending').slice(-100).reverse().map(w => ({ id: w.id, kind: w.kind, a: w.a, items: w.items, to: w.to, who: w.who, t: w.t })) });
    const w = db.wds.find(x => x.id === Math.floor(d.id));
    if (!w || w.st !== 'pending') return out({ ok: false, err: 'Заявка уже обработана' });
    if (q.url === '/api/wd/cancel') {                   // возврат: звёзды через credit/paid, предметы вернёт клиент по /api/me
      if (w.kind === 'stars') { const o = U(w.uid); o.paid += w.a; o.credit += w.a; gameOf(o).bal += w.a; }
      if (w.kind === 'items') { const o=U(w.uid),g=gameOf(o); (w.k||[]).forEach(k=>addGameItem(g,k)); }
      w.st = 'canceled'; touchedW.add(w); saveNow();
      return out({ ok: true });
    }
    if (q.url === '/api/wd/done') { w.st = 'done'; touchedW.add(w); saveNow(); return out({ ok: true }); }
  }

  if (q.url === '/api/deposit') {                       // любая сумма от 1 до 10000 звёзд
    const a = Math.floor(d.amount);
    if (!(a >= 1 && a <= 10000)) return out({ ok: false, err: 'Сумма от 1 до 10000' });
    const x = await tg('createInvoiceLink', {
      title: 'Пополнение баланса', description: a + ' звёзд на баланс Bear Drop',
      payload: 'dep:' + u.id, currency: 'XTR', prices: [{ label: 'Звёзды', amount: a }]
    });
    return out({ ok: !!x.ok, link: x.result });
  }

  if (q.url === '/api/free') {                          // Free Case: подписка на канал, 1-13 звёзд, раз в сутки
    const left = (r.free || 0) + FREE_COOLDOWN_H * 3600000 - Date.now();
    if (left > 0) return out({ ok: false, err: 'wait', left });
    const bk = 'f' + u.id; if (busy.has(bk)) return out({ ok: false, err: 'Подождите' });
    busy.add(bk); let m;
    try { m = await tg('getChatMember', { chat_id: CHANNEL, user_id: u.id }); } catch { m = { ok: false }; } finally { busy.delete(bk); }
    if (!m.ok) return out({ ok: false, err: 'check' });
    const left2 = (r.free || 0) + FREE_COOLDOWN_H * 3600000 - Date.now(); if (left2 > 0) return out({ ok: false, err: 'wait', left: left2 });   // бот должен быть админом канала
    if (!(['member', 'administrator', 'creator'].includes(m.result.status) || m.result.is_member)) return out({ ok: false, err: 'sub' });
    let x = Math.random() * 100, v = 1;
    for (let i = 0; i < FREEW.length; i++) { if ((x -= FREEW[i]) < 0) { v = i + 1; break; } }
    r.free = Date.now(); r.credit += v; game.bal += v; game.opened++; saveNow();
    return out({ ok: true, v });
  }

  if (q.url === '/api/username') {                      // Username Case: @Beardrop_rbot в имени, 3-20 звёзд, раз в сутки
    const left = (r.un || 0) + FREE_COOLDOWN_H * 3600000 - Date.now();
    if (left > 0) return out({ ok: false, err: 'wait', left });
    if (!/@beardrop_rbot/i.test(`${u.first_name || ''} ${u.last_name || ''}`)) return out({ ok: false, err: 'name' });
    let x = Math.random() * 100, v = 3;
    for (let i = 0; i < UNW.length; i++) { if ((x -= UNW[i]) < 0) { v = i + 3; break; } }
    r.un = Date.now(); r.credit += v; game.bal += v; game.opened++; saveNow();
    return out({ ok: true, v });
  }

  if (q.url === '/api/withdraw') {
    if ((wdIdx.get(String(u.id)) || []).filter(w => w.st === 'pending').length >= 20) return out({ ok: false, err: 'Слишком много заявок в обработке' });
    if (d.kind === 'stars') return out({ ok: false, err: 'Вывод звёзд отключён' });
    if (d.kind === 'items' && Array.isArray(d.items) && d.items.length) {
      if (d.items.some(n => /bear/i.test(String(n))) || (Array.isArray(d.keys) && d.keys.some(k => /bear/i.test(String(k))))) return out({ ok: false, err: 'Лимитированные мишки невозможно вывести, но можно их продать' });
      const ids = Array.isArray(d.ids) ? d.ids.map(Number).filter(Number.isSafeInteger) : [];
      const picked = game.inv.filter(x => ids.includes(x.id));
      if (!ids.length || picked.length !== ids.length || ids.length > 30) return out({ ok: false, err: 'Выбранные предметы уже недоступны' });
      const names = picked.map(x => itemMeta(x.k)?.n || x.k); let to = String(d.username || '').trim().replace(/^@/, '');
      if (!/^[A-Za-z0-9_]{4,32}$/.test(to)) return out({ ok: false, err: 'Укажите корректный @username получателя' });
      if (picked.some(x => /bear/i.test(x.k))) return out({ok:false,err:'Лимитированные мишки невозможно вывести, но можно их продать'});
      to = '@' + to;
      const keys = picked.map(x=>x.k); game.inv=game.inv.filter(x=>!ids.includes(x.id));
      const id = addWd({ uid: u.id, kind: 'items', items: names, to, k: keys, who }); saveNow();
      notify(`Вывод подарков: ${names.join(', ')}\nКому: ${to}\nИгрок: ${who}\nЗаявка #${id}`);
      return out({ ok: true, id, game: gameSnapshot(r) });
    }
  }
  out({ ok: false });
};
http.createServer((q, s) => handle(q, s).catch(e => {
  console.error('Ошибка запроса:', e);
  if (!s.headersSent) s.writeHead(500, { 'Content-Type': 'application/json' });
  s.end(JSON.stringify({ ok: false, err: 'Ошибка сервера' }));
})).listen(PORT, () => console.log('Порт', PORT));
if (!BOT_USERNAME) tg('getMe', {}).then(x => { if (x.ok && x.result.username) BOT_USERNAME = x.result.username; }).catch(() => {});   // имя бота нужно для кнопки входа в браузере

// Приветствие по /start
const START_TEXT = [
  '🐻 <b>Bear Drop</b>',
  '',
  'Открывай кейсы, выбивай коллекционные подарки и выводи их в Telegram.',
  '',
  'Жми «Открыть» 👇'
].join('\n');
const START_PHOTO = path.join(__dirname, 'start.jpg');   // картинка для /start (положите рядом с server.js)
const sendStart = async chat => {
  const markup = WEBAPP_URL ? { reply_markup: { inline_keyboard: [[{ text: 'Открыть', web_app: { url: WEBAPP_URL } }]] } } : {};   // кнопка «Открыть» под сообщением /start открывает мини-апп
  try {
    if (fs.existsSync(START_PHOTO)) {
      const mt = fs.statSync(START_PHOTO).mtimeMs, base = { chat_id: chat, caption: START_TEXT, parse_mode: 'HTML', ...markup };
      let x;
      if (db.startPhoto && db.startPhoto.m === mt) x = await tg('sendPhoto', { ...base, photo: db.startPhoto.id }); // уже загружено в Telegram
      if (!x || !x.ok) {                                                                                     // первая отправка или картинку заменили
        const fd = new FormData();
        for (const [k, val] of Object.entries(base)) fd.append(k, typeof val === 'object' ? JSON.stringify(val) : String(val));
        fd.append('photo', new Blob([fs.readFileSync(START_PHOTO)], { type: 'image/jpeg' }), 'start.jpg');
        x = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, { method: 'POST', body: fd }).then(r => r.json());
        if (x.ok) { const ph = x.result.photo; db.startPhoto = { id: ph[ph.length - 1].file_id, m: mt }; save(); }
      }
      if (x && x.ok) return;
    }
  } catch {}
  await tg('sendMessage', { chat_id: chat, text: START_TEXT, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...markup }).catch(() => {});   // без картинки - обычным сообщением
};

// ===== Команды бота =====
// Пользовательские: /start /play /help /free /balance /wd /deposit /promo /privacy /support /paysupport
// Админские (только ADMIN_ID): /admin /botstats /wdlist /done /cancel /promos /promo_new /promo_del /broadcast
// SUPPORT - контакт для связи (например @username), необязательная переменная окружения.
const SUPPORT = process.env.SUPPORT || '';
const ESC = s => String(s == null ? '' : s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const say = (chat, text, extra = {}) => tg('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra }).catch(() => {});
const play = t => WEBAPP_URL ? { reply_markup: { inline_keyboard: [[{ text: t, web_app: { url: WEBAPP_URL } }]] } } : {};
const playBtn = WEBAPP_URL ? { reply_markup: { inline_keyboard: [[{ text: '🎮 Играть', web_app: { url: WEBAPP_URL } }]] } } : {};
const isAdmin = id => !!ADMIN_ID && String(id) === String(ADMIN_ID);
const leftTxt = ms => { const m = Math.ceil(ms / 60000); return `${Math.floor(m / 60)} ч ${m % 60} мин`; };
const cdLine = (name, last) => { const l = (last || 0) + FREE_COOLDOWN_H * 3600000 - Date.now(); return l > 0 ? `⏳ ${name}: через ${leftTxt(l)}` : `✅ ${name}: можно открыть`; };
const wdText = w => w.kind === 'stars' ? `${w.a} ⭐` : (w.items || []).join(', ');
const ST = { pending: '⏳ в обработке', done: '✅ выполнено', canceled: '↩️ отменено, возвращено' };

const PUBLIC_CMDS = [
  ['play', 'Открыть игру'], ['free', 'Бесплатные кейсы'], ['balance', 'Мой аккаунт'], ['wd', 'Мои заявки на вывод'],
  ['deposit', 'Пополнить звёздами: /deposit 100'], ['promo', 'Промокод: /promo КОД'], ['help', 'Список команд'],
  ['privacy', 'Политика конфиденциальности'], ['support', 'Написать в поддержку'], ['paysupport', 'Помощь с оплатой']
];
const ADMIN_CMDS = [
  ['admin', 'Команды администратора'], ['botstats', 'Статистика'], ['wdlist', 'Заявки на вывод'],
  ['done', 'Заявка выполнена: /done ID'], ['cancel', 'Отменить заявку: /cancel ID'], ['promos', 'Список промокодов'],
  ['promo_new', '/promo_new КОД ЗВЁЗДЫ [ЛИМИТ]'], ['banner', 'Баннер с промокодом на главном экране'], ['banner_off', 'Убрать баннер'], ['newcase', 'Добавить кейс пошагово'], ['newgift', 'Добавить подарок пошагово'], ['give', 'Выдать подарок игроку: /give ID|@username подарок'], ['gifts', 'Список добавленных подарков'], ['delgift', 'Удалить подарок: /delgift g1'], ['giftprice', 'Цена подарка: /giftprice g1 ЦЕНА'], ['cases', 'Список кейсов'], ['delcase', 'Удалить кейс: /delcase ID'], ['caseprice', 'Цена кейса: /caseprice ID ЦЕНА'], ['promo_del', '/promo_del КОД'], ['broadcast', 'Рассылка: /broadcast текст']
];
const setupCommands = async () => {
  if (WEBAPP_URL) await tg('setChatMenuButton', { menu_button: { type: 'web_app', text: '🎮 Играть', web_app: { url: WEBAPP_URL } } }).catch(() => {});
  const f = a => a.map(([command, description]) => ({ command, description }));
  await tg('setMyCommands', { commands: f([['start', 'Начать'], ...PUBLIC_CMDS]) }).catch(() => {});
  if (ADMIN_ID) await tg('setMyCommands', { commands: f([['start', 'Начать'], ...PUBLIC_CMDS, ...ADMIN_CMDS]), scope: { type: 'chat', chat_id: Number(ADMIN_ID) } }).catch(() => {});
};

const wdFinish = (id, act) => {                      // как /api/wd/done и /api/wd/cancel; предметы при отмене вернёт клиент через /api/me
  const w = db.wds.find(x => x.id === id);
  if (!w || w.st !== 'pending') return null;
  if (act === 'cancel' && w.kind === 'stars') { const o = U(w.uid); o.paid += w.a; o.credit += w.a; gameOf(o).bal += w.a; }
  if (act === 'cancel' && w.kind === 'items') { const o=U(w.uid), g=gameOf(o); (w.k||[]).forEach(k=>addGameItem(g,k)); }
  w.st = act === 'cancel' ? 'canceled' : 'done'; touchedW.add(w); save();
  say(w.uid, act === 'cancel' ? `↩️ Заявка #${w.id} (${ESC(wdText(w))}) отменена. Возврат придёт в приложении.` : `✅ Заявка #${w.id} выполнена: ${ESC(wdText(w))}`, play(act === 'cancel' ? '🎮 Открыть игру' : '🎮 Играть дальше'));
  return w;
};


// ----- Кейсы из бота -----
const ITEM_NAMES = { Polar_Bear: 'Polar Bear', Football_Bear: 'Football Bear', Bear_New_Year: 'New Year Bear', Easter_Bear: 'Easter Bear', Pink_Bear: 'Pink Bear', Bear_Zombie: 'Zombie Bear', Bear_Terrorist: 'Terrorist Bear', Clover: 'Lucky Clover', King_Dog: 'King Dog', Tama_Rainbow: 'Rainbow Tama', Tama_Silver: 'Silver Tama', Gift_Heart: 'Heart', Gift_Teddy: 'Teddy Bear', Gift_Box: 'Gift Box', Gift_Cake: 'Cake', Gift_Bouquet: 'Bouquet', Gift_Rocket: 'Rocket', Gift_Champagne: 'Champagne', Gift_Trophy: 'Trophy', Gift_Diamond: 'Diamond' };
const nrm = x => String(x).toLowerCase().replace(/[^a-z0-9а-я]/g, '');
const ITEM_LOOKUP = {}; ITEM_KEYS.forEach(k => { ITEM_LOOKUP[nrm(k)] = k; ITEM_LOOKUP[nrm(ITEM_NAMES[k] || k)] = k; });
const registerGift = g => { if (!ITEM_KEYS.includes(g.k)) ITEM_KEYS.push(g.k); ITEM_NAMES[g.k] = g.n; ITEM_LOOKUP[nrm(g.k)] = g.k; ITEM_LOOKUP[nrm(g.n)] = g.k; };
Object.values(db.gifts).forEach(registerGift);
// Подарки из маркета Telegram (как в index.html): ключ, название, цена; выдаются через /give, в кейсы не входят
[['Lantern','Lantern',459],['Popsicle','Popsicle',459],['Pool_Float','Pool Float',459],['Backpack','Backpack',459],['Mood_Pack','Mood Pack',512],['Ice_Snake','Ice Snake',450],['Funny_Poop','Funny Poop',459],['March_8','8 March',420],['Xmas_Stocking','Xmas Stocking',459],['Candy_Cane','Candy Cane',459],['Glitter_Clover','Glitter Clover',459],['Fresh_Socks','Fresh Socks',459],['Snake_Box','Snake Box',400],['Happy_Bday','Happy B-Day',459],['Santa_Snake','Santa Snake',459],['Cherry_Cake','Cherry Cake',459],['Spring_Basket','Spring Basket',525],['Mosque_Moon','Mosque Moon',523],['Cookie_Heart','Cookie Heart',459],['Light_Sword','Light Sword',551],['Jester_Hat','Jester Hat',450],['Money_Bouquet','Money Bouquet',459],['Party_Sparkler','Party Sparkler',459],['Vintage_Cigar','Vintage Cigar',1305],['Heart_Key','Heart Key',525],['Birthday_Cake','Birthday Cake',459],['Gold_Medal','Gold Medal',459],['Magic_Book','Magic Book',459],['Ginger_Cookie','Ginger Cookie',459],['Space_Rocket','Space Rocket',459],['Jar_of_Hearts','Jar of Hearts',459],['Moon_Pendant','Moon Pendant',564],['Spy_Agaric','Spy Agaric',605],['Peony_Bouquet','Peony Bouquet',483],['Desk_Calendar','Desk Calendar',459],['Jolly_Chimp','Jolly Chimp',656],['Tama_Gadget','Tama Gadget',459],['Evil_Eye','Evil Eye',728],['Love_Bag','Love Bag',718],['Cat_Heart','Cat Heart',1115],['Spiced_Wine','Spiced Wine',459],['Bunny_Pudding','Bunny Pudding',787],['Easter_Egg','Easter Egg',459],['Big_Year','Big Year',430],['Holiday_Drink','Holiday Drink',459],['Lucky_Pot','Lucky Pot',459],['Lol_Pop','Lol Pop',459],['Jack_in_the_Box','Jack-in-the-Box',459],['Winter_Wreath','Winter Wreath',459],['Star_Notepad','Star Notepad',459],['Ink_Pen','Ink Pen',656],['Sakura_Flower','Sakura Flower',879],['Santa_Hat','Santa Hat',643],['Hex_Pot','Hex Pot',459],['Bow_Tie','Bow Tie',485],['Snow_Globe','Snow Globe',643],['Witch_Hat','Witch Hat',491],['Surfboard','Surfboard',512],['Bunny_Muffin','Bunny Muffin',784],['Berry_Box','Berry Box',787],['Candle','Candle',459],['Hanging_Star','Hanging Star',787],['Top_Hat','Top Hat',820],['Heart_Locket','Heart Locket',120183],['Mosaic_Cup','Mosaic Cup',94881],['Ice_Cup','Ice Cup',126445],['Plush_Pepe','Plush Pepe',537662],['Nail_Bracelet','Nail Bracelet',10500],['Black_Shades','Black Shades',11315],['Mini_Oscar','Mini Oscar',5282],['April_Brick','April Brick',6006],['Magic_Potion','Magic Potion',5375],['Heroic_Helmet','Heroic Helmet',14232],['Mighty_Arm','Mighty Arm',9488],['Precious_Peach','Precious Peach',20811],['Durovs_Cap','Durov\'s Cap',27199],['Gem_Signet','Gem Signet',5119],['Gold_Hand','Gold Hand',9805],['Scared_Cat','Scared Cat',19609],['Genie_Lamp','Genie Lamp',2655],['Loot_Bag','Loot Bag',10434],['Perfume_Bottle','Perfume Bottle',6537],['Sharp_Tongue','Sharp Tongue',3795],['Electric_Skull','Electric Skull',2467],['Snoop_Dogg','Snoop Dogg',6199],['Ion_Gem','Ion Gem',6136],['Swiss_Watch','Swiss Watch',4744],['Kissed_Frog','Kissed Frog',4238],['Astral_Shard','Astral Shard',10690],['Hood_Bear','Hood Bear',32892],['Bonded_Ring','Bonded Ring',3669],['Mad_Pumpkin','Mad Pumpkin',947],['Pink_Teddy','Pink Teddy',2783],['Flying_Broom','Flying Broom',1012],['Record_Player','Record Player',1043],['Love_Candle','Love Candle',936],['Crystal_Eagle','Crystal Eagle',2151],['Sleigh_Bell','Sleigh Bell',731],['Signet_Ring','Signet Ring',2688],['Snoop_Cigar','Snoop Cigar',3479],['Voodoo_Doll','Voodoo Doll',3283],['Neko_Helmet','Neko Helmet',3036],['Bling_Binky','Bling Binky',2024]].forEach(([k, n, v]) => { BASE_ITEMS[k] = [n, 'nft', v]; registerGift({ k, n }); });
const newcaseHelp = () => ['<b>Новый кейс</b>', '', '<b>Пошагово:</b> отправьте /newcase и отвечайте на вопросы бота.', '', '<b>Одним сообщением:</b> отправьте картинку кейса (лучше файлом PNG, тогда фон прозрачный) с подписью:', '<code>/newcase Название | цена | приз шанс, приз шанс</code>', '', 'Пример:', '<code>/newcase Gold Case | 200 | Polar_Bear 50, Clover 10, 100⭐ 40</code>', '', 'Приз - название подарка или сумма звёзд (например 100⭐). Шансы в процентах, сумма сама приводится к 100%.', '', 'Подарки: ' + ITEM_KEYS.map(k => `<code>${ESC(ITEM_NAMES[k] || k)}</code>`).join(', ')].join('\n');
const imgOf = m => {
  if (m.photo && m.photo.length) return { id: m.photo[m.photo.length - 1].file_id, ct: 'image/jpeg', size: 0 };
  const d = m.document; if (d && /^image\/(png|jpeg|webp)$/.test(d.mime_type || '')) return { id: d.file_id, ct: d.mime_type, size: d.file_size || 0 };
  return null;
};
async function fetchFile(id) {
  const f = await tg('getFile', { file_id: id }); if (!f.ok) return null;
  const r = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${f.result.file_path}`); if (!r.ok) return null;
  return Buffer.from(await r.arrayBuffer());
}
function parseDrops(txt, raw) {
  const out = new Map();
  for (const raw of txt.split(/[,;\n]+/)) {
    const t = raw.trim(); if (!t) continue;
    const m = /^(.+?)\s+(\d+(?:[.,]\d+)?)\s*%?$/.exec(t); if (!m) return { err: `Не понял «${t}». Формат: приз шанс` };
    const what = m[1].trim(), w = parseFloat(m[2].replace(',', '.')); if (!(w > 0)) return { err: `Шанс должен быть больше 0: «${t}»` };
    const sm = /^(\d+)\s*(?:⭐|зв\S*|stars?)?$/i.exec(what); let k = '', v = 0, key;
    if (sm) { v = Math.floor(+sm[1]); if (!(v >= 1 && v <= 1e6)) return { err: `Звёзды от 1 до 1000000: «${t}»` }; key = 's' + v; }
    else { k = ITEM_LOOKUP[nrm(what)]; if (!k) return { err: `Нет такого подарка: «${what}». Список подарков: /newcase` }; key = k; }
    out.set(key, { k, v, w: ((out.get(key) || {}).w || 0) + w });
  }
  if (!out.size) return { err: 'Не указано, что выпадает' }; if (out.size > 20) return { err: 'Не больше 20 призов в кейсе' };
  const list = [...out.values()], sum = list.reduce((a, x) => a + x.w, 0);
  if (!raw) list.forEach(x => { x.w = Math.round(x.w / sum * 10000) / 100; });
  return { list };
}
const dropName = d => d.k ? ITEM_NAMES[d.k] : d.v + ' ⭐';

const normDrops = l => { const sum = l.reduce((a, x) => a + x.w, 0); return l.map(x => ({ k: x.k, v: x.v, w: Math.round(x.w / sum * 10000) / 100 })); };
async function createCase(nameRaw, price, im, rawList) {      // общий код для /newcase с подписью и для пошагового мастера
  const name = String(nameRaw || '').replace(/[<>&"']/g, '').trim().slice(0, 24);
  if (!name) return { err: 'Укажите название кейса.' };
  if (!(price >= 1 && price <= 1e6)) return { err: 'Цена - целое число от 1 до 1000000.' };
  if (Object.keys(db.cases).length >= 30) return { err: 'Слишком много кейсов (максимум 30). Удалите ненужный: /delcase ID' };
  let buf = null; try { buf = im.size > 4e6 ? null : await fetchFile(im.id); } catch {}
  if (!buf || buf.length > 4e6) return { err: 'Не удалось скачать картинку (до 4 МБ). Пришлите её ещё раз командой /newcase.' };
  const list = normDrops(rawList), id = db.cid = (db.cid || 0) + 1;
  fs.writeFileSync(path.join(CASE_DIR, id + '.img'), buf);
  db.cases[id] = { id, n: name, p: price, d: list, ct: im.ct, t: Date.now() }; save();
  return { text: [`✅ Кейс #${id} «${ESC(name)}» создан`, `Цена: ${price} ⭐`, 'Призы:', ...list.map(d => `• ${ESC(dropName(d))} - ${d.w}%`), '', 'Игроки увидят его в приложении в течение 15 секунд.'].join('\n') };
}

// ----- Пошаговый мастер /newcase -----
const kb = rows => ({ reply_markup: { inline_keyboard: rows } });
const B_CANCEL = { text: '❌ Отмена', callback_data: 'wz:cancel' };
const B_DROPS = [[{ text: '✅ Готово, создать кейс', callback_data: 'wz:done' }], [{ text: '↩️ Убрать последний', callback_data: 'wz:undo' }, B_CANCEL]];
const dropsPrompt = () => ['<b>Шаг 4/4. Что выпадает</b>', 'Присылайте призы в формате «приз шанс». Можно по одному или несколько строк сразу:', '<code>Polar_Bear 50\nClover 10\n100⭐ 40</code>', '', 'Приз - подарок или сумма звёзд. Шансы в процентах, сумма сама приводится к 100%.', 'Подарки: ' + ITEM_KEYS.map(k => `<code>${ESC(ITEM_NAMES[k] || k)}</code>`).join(', '), '', 'Когда всё добавлено, нажмите «Готово».'].join('\n');
const dropsView = l => { const sum = l.reduce((a, x) => a + x.w, 0); return l.map(d => `• ${ESC(dropName(d))} - ${Math.round(d.w / sum * 10000) / 100}%`).join('\n'); };
async function wizFinish(chat, uid) {
  const w = db.wiz[uid]; if (!w) return;
  if (!w.drops.length) return say(chat, 'Добавьте хотя бы один приз, например: Polar_Bear 50', kb([[B_CANCEL]]));
  const r = await createCase(w.name, w.price, w.img, w.drops);
  if (r.err) return say(chat, r.err, kb(B_DROPS));
  delete db.wiz[uid]; save(); return say(chat, r.text);
}
// ----- Баннер с промокодом на главном экране (/banner) -----
async function bannerStep(msg, w, chat, uid, t) {
  if (w.step === 'btext') {
    const n = t.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!n) return say(chat, 'Отправьте текст баннера сообщением.', kb([[B_CANCEL]]));
    w.text = n; w.step = 'bcode'; save();
    return say(chat, `Текст: «${ESC(n)}»\n\n<b>Шаг 2/2. Промокод</b>\nПришлите код существующего промокода (список: /promos) или создайте новый: <code>КОД ЗВЁЗДЫ [ЛИМИТ]</code>, например <code>BEAR50 50 100</code>.`, kb([[B_CANCEL]]));
  }
  if (w.step === 'bcode') {
    const [c0, a1, a2] = t.split(/\s+/), K = (c0 || '').toUpperCase();
    if (!/^[A-Z0-9_-]{3,32}$/.test(K)) return say(chat, 'Код: 3-32 символа, только A-Z, 0-9, - и _.', kb([[B_CANCEL]]));
    if (a1 !== undefined) {                            // КОД ЗВЁЗДЫ [ЛИМИТ] - создаём новый промокод
      const coins = Math.floor(+a1), lim = a2 === undefined ? 0 : Math.floor(+a2);
      if (db.promos[K]) return say(chat, 'Такой промокод уже есть. Пришлите только код, без чисел.', kb([[B_CANCEL]]));
      if (!(coins > 0 && coins <= 1e6) || !(lim >= 0 && lim <= 1e6)) return say(chat, 'Формат: КОД ЗВЁЗДЫ [ЛИМИТ], например BEAR50 50 100', kb([[B_CANCEL]]));
      if (Object.keys(db.promos).length >= 500) return say(chat, 'Слишком много промокодов.', kb([[B_CANCEL]]));
      db.promos[K] = { c: coins, k: '', max: lim, used: [] };
    } else if (!db.promos[K]) return say(chat, 'Такого промокода нет. Пришлите существующий или создайте новый: КОД ЗВЁЗДЫ [ЛИМИТ]', kb([[B_CANCEL]]));
    db.banner = { id: (db.bid = (db.bid || 0) + 1), text: w.text, code: K, t: Date.now() };
    delete db.wiz[uid]; save();
    const p = db.promos[K];
    return say(chat, ['✅ <b>Баннер опубликован на главном экране</b>', '', `«${ESC(w.text)}»`, `Промокод: <code>${ESC(K)}</code> · ${p.c ? p.c + ' ⭐' : 'подарок'}${p.max ? ` · лимит ${p.max}` : ' · без лимита'}`, '', 'Игрок видит баннер, пока не активирует код (или пока код не закончится). Убрать: /banner_off'].join('\n'));
  }
}
async function onWizard(msg) {                       // обычное (не командное) сообщение админа, пока идёт мастер
  const uid = msg.from.id, chat = msg.chat.id, w = db.wiz[uid]; if (!w) return;
  const t = (msg.text || '').trim(), low = t.toLowerCase();
  if (low === 'отмена' || low === 'cancel') { delete db.wiz[uid]; save(); return say(chat, 'Отменено.'); }
  if (w.kind === 'gift') return giftStep(msg, w, chat, uid, t);
  if (w.kind === 'banner') return bannerStep(msg, w, chat, uid, t);
  if (w.step === 'name') {
    const n = t.replace(/[<>&"']/g, '').slice(0, 24); if (!n) return say(chat, 'Отправьте название кейса текстом.', kb([[B_CANCEL]]));
    w.name = n; w.step = 'price'; save();
    return say(chat, `Название: «${ESC(n)}»\n\n<b>Шаг 2/4. Цена</b>\nСколько звёзд стоит открыть кейс? Целое число.`, kb([[B_CANCEL]]));
  }
  if (w.step === 'price') {
    const p = Math.floor(+t.replace(/\s/g, '')); if (!(p >= 1 && p <= 1e6)) return say(chat, 'Цена - целое число от 1 до 1000000.', kb([[B_CANCEL]]));
    w.price = p; w.step = w.img ? 'drops' : 'img'; save();
    return w.img ? say(chat, `Цена: ${p} ⭐\n\n` + dropsPrompt(), kb(B_DROPS))
      : say(chat, `Цена: ${p} ⭐\n\n<b>Шаг 3/4. Картинка</b>\nПришлите картинку кейса. Лучше файлом PNG, тогда фон будет прозрачным.`, kb([[B_CANCEL]]));
  }
  if (w.step === 'img') {
    const im = imgOf(msg); if (!im) return say(chat, 'Пришлите картинку: фото или файл PNG/JPG/WEBP.', kb([[B_CANCEL]]));
    w.img = im; w.step = 'drops'; save(); return say(chat, 'Картинка принята.\n\n' + dropsPrompt(), kb(B_DROPS));
  }
  if (w.step === 'drops') {
    if (low === 'готово' || low === 'done') return wizFinish(chat, uid);
    const dr = parseDrops(t, true); if (dr.err) return say(chat, dr.err, kb(B_DROPS));
    const nl = w.drops.map(x => ({ ...x }));
    for (const d of dr.list) { const e = nl.find(x => x.k === d.k && x.v === d.v); if (e) e.w += d.w; else nl.push(d); }
    if (nl.length > 20) return say(chat, 'Не больше 20 призов в кейсе.', kb(B_DROPS));
    w.drops = nl; save();
    return say(chat, `<b>Призы сейчас:</b>\n${dropsView(nl)}\n\nПришлите ещё или нажмите «Готово».`, kb(B_DROPS));
  }
}
async function onWizCb(cq) {                         // нажатия кнопок мастера
  const chat = cq.message.chat.id, uid = cq.from.id, w = db.wiz[uid], act = cq.data.slice(3);
  if (!w) return say(chat, 'Мастер не запущен. Начать: /newcase');
  if (act === 'cancel') { delete db.wiz[uid]; save(); return say(chat, 'Создание отменено.'); }
  if (w.kind === 'gift') return act.startsWith('r:') ? giftRarity(chat, uid, act.slice(2)) : undefined;
  if (act === 'done') return wizFinish(chat, uid);
  if (act === 'undo') {
    if (w.step !== 'drops' || !w.drops.length) return;
    w.drops.pop(); save();
    return say(chat, w.drops.length ? `<b>Призы сейчас:</b>\n${dropsView(w.drops)}` : 'Список призов пуст. Пришлите приз, например: Polar_Bear 50', kb(B_DROPS));
  }
}

// ----- Подарки из бота (/newgift) -----
const RARS = [['gray', '⚪ Серый'], ['green', '🟢 Зелёный'], ['blue', '🔵 Синий'], ['purple', '🟣 Фиолетовый'], ['pink', '🌸 Розовый'], ['red', '🔴 Красный'], ['gold', '🟡 Золотой'], ['nft', '🟠 NFT']];
const RARKB = kb([...[0, 2, 4, 6].map(i => RARS.slice(i, i + 2).map(([r, l]) => ({ text: l, callback_data: 'wz:r:' + r }))), [B_CANCEL]]);
async function giftFinish(chat, uid) {
  const w = db.wiz[uid]; if (!w) return;
  let buf = null; try { buf = w.img.size > 4e6 ? null : await fetchFile(w.img.id); } catch {}
  if (!buf || buf.length > 4e6) { w.step = 'gimg'; w.img = null; save(); return say(chat, 'Не удалось скачать картинку (до 4 МБ). Пришлите её ещё раз.', kb([[B_CANCEL]])); }
  const k = 'g' + (db.gid = (db.gid || 0) + 1);
  fs.writeFileSync(path.join(GIFT_DIR, k + '.img'), buf);
  const g = db.gifts[k] = { k, n: w.name, r: w.rar, v: w.price, ct: w.img.ct, t: Date.now() };
  registerGift(g); delete db.wiz[uid]; save();
  return say(chat, [`✅ Подарок «${ESC(g.n)}» создан`, `Ключ: <code>${k}</code>`, `Цена: ${g.v} ⭐ (по ней он продаётся и стоит в апгрейдере)`, `Редкость: ${RARS.find(x => x[0] === g.r)[1]}`, '', 'Теперь его можно ставить призом в /newcase и в промокоды. В приложении появится в течение 15 секунд.'].join('\n'));
}
async function giftStep(msg, w, chat, uid, t) {
  if (w.step === 'gname') {
    const n = t.replace(/[<>&"']/g, '').trim().slice(0, 24);
    if (!n || !nrm(n)) return say(chat, 'Отправьте название подарка текстом.', kb([[B_CANCEL]]));
    if (ITEM_LOOKUP[nrm(n)]) return say(chat, 'Подарок с таким названием уже есть. Придумайте другое.', kb([[B_CANCEL]]));
    if (Object.keys(db.gifts).length >= 60) return say(chat, 'Слишком много добавленных подарков (максимум 60). Удалите ненужный: /delgift КЛЮЧ');
    w.name = n; w.step = 'gprice'; save();
    return say(chat, `Название: «${ESC(n)}»\n\n<b>Шаг 2/4. Цена</b>\nЦена в звёздах, по ней подарок продаётся и стоит в апгрейдере. Целое число.`, kb([[B_CANCEL]]));
  }
  if (w.step === 'gprice') {
    const p = Math.floor(+t.replace(/\s/g, '')); if (!(p >= 1 && p <= 1e6)) return say(chat, 'Цена - целое число от 1 до 1000000.', kb([[B_CANCEL]]));
    w.price = p; w.step = 'grar'; save();
    return say(chat, `Цена: ${p} ⭐\n\n<b>Шаг 3/4. Редкость</b>\nОт неё зависит цвет карточки подарка.`, RARKB);
  }
  if (w.step === 'gimg') {
    const im = imgOf(msg); if (!im) return say(chat, 'Пришлите картинку: фото или файл PNG/JPG/WEBP.', kb([[B_CANCEL]]));
    w.img = im; save(); return giftFinish(chat, uid);
  }
  return say(chat, 'Выберите редкость кнопками выше.', RARKB);
}
async function giftRarity(chat, uid, r) {
  const w = db.wiz[uid], rr = RARS.find(x => x[0] === r);
  if (!w || w.kind !== 'gift' || w.step !== 'grar' || !rr) return;
  w.rar = r; if (w.img) return giftFinish(chat, uid);
  w.step = 'gimg'; save();
  return say(chat, `Редкость: ${rr[1]}\n\n<b>Шаг 4/4. Картинка</b>\nПришлите картинку подарка. Лучше файлом PNG, тогда фон будет прозрачным.`, kb([[B_CANCEL]]));
}

// ----- Поддержка: /support -----
// Игрок вводит /support и присылает текст -> админу приходит обращение с кнопками «Ответить» / «Игнорировать».
// «Ответить» -> админ вводит текст ответа -> бот пересылает его игроку.
const B_SUPC = { text: '❌ Отмена', callback_data: 'sup:c' };
const SUPST = { replied: '\n\n✅ <b>Отвечено</b>', ignored: '\n\n🚫 <b>Проигнорировано</b>' };
const whoOf = f => `${f.first_name || ''}${f.username ? ' @' + f.username : ''} (id ${f.id})`.trim();
const tixText = (k, tail = '') => `🆘 <b>Обращение #${k.id}</b>\n${ESC(k.who)}\n\n${ESC(k.text)}${tail}`;
const tixMark = k => k.mid && tg('editMessageText', { chat_id: ADMIN_ID, message_id: k.mid, parse_mode: 'HTML', text: tixText(k, SUPST[k.st] || ''), link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: [] } }).catch(() => {});
async function onSupportMsg(msg) {                   // игрок прислал текст обращения
  const uid = msg.from.id, chat = msg.chat.id, t = (msg.text || msg.caption || '').trim(), low = t.toLowerCase();
  if (low === 'отмена' || low === 'cancel') { delete db.sup[uid]; save(); return say(chat, 'Обращение отменено.'); }
  if (!t) return say(chat, 'Отправьте обращение текстом.', kb([[B_SUPC]]));
  if (t.length > 1500) return say(chat, 'Слишком длинно, сократите до 1500 символов.', kb([[B_SUPC]]));
  if (Object.values(db.tix).some(x => x.uid === uid && Date.now() - x.t < 15000)) return say(chat, 'Подождите немного перед следующим обращением.');
  delete db.sup[uid];
  const id = db.tid = (db.tid || 0) + 1, k = db.tix[id] = { id, uid, who: whoOf(msg.from), text: t, t: Date.now(), st: 'open' };
  const old = Object.keys(db.tix); if (old.length > 500) for (const o of old.slice(0, old.length - 500)) if (db.tix[o].st !== 'open') delete db.tix[o];
  const x = await tg('sendMessage', { chat_id: ADMIN_ID, parse_mode: 'HTML', text: tixText(k), link_preview_options: { is_disabled: true }, ...kb([[{ text: '💬 Ответить', callback_data: 'sup:r:' + id }, { text: '🚫 Игнорировать', callback_data: 'sup:i:' + id }]]) }).catch(() => null);
  if (!x || !x.ok) { delete db.tix[id]; save(); return say(chat, 'Не удалось отправить обращение, попробуйте позже.'); }
  k.mid = x.result.message_id; save();
  return say(chat, `✅ Обращение #${id} отправлено. Ответ придёт сюда, в бот.`, play('🎮 Вернуться в игру'));
}
async function onSupCb(cq) {                         // кнопки: sup:c (отмена), sup:r:ID (ответить), sup:i:ID (игнорировать)
  const [, act, sid] = cq.data.split(':'), chat = cq.message.chat.id, uid = cq.from.id;
  if (act === 'c') { delete db.sup[uid]; delete db.supR[uid]; save(); return say(chat, 'Отменено.'); }
  if (!isAdmin(uid)) return;
  const k = db.tix[sid]; if (!k) return say(chat, 'Обращение не найдено.');
  if (k.st !== 'open') return tixMark(k);
  if (act === 'i') { k.st = 'ignored'; if (db.supR[uid] == k.id) delete db.supR[uid]; save(); return tixMark(k); }
  if (act === 'r') { db.supR[uid] = k.id; save(); return say(chat, `Введите ответ на обращение #${k.id}. Он будет отправлен игроку.\nОтменить - кнопкой или словом «отмена».`, kb([[B_SUPC]])); }
}
async function onAdminReply(msg) {                   // админ прислал текст ответа
  const uid = msg.from.id, chat = msg.chat.id, k = db.tix[db.supR[uid]], t = (msg.text || msg.caption || '').trim(), low = t.toLowerCase();
  if (low === 'отмена' || low === 'cancel') { delete db.supR[uid]; save(); return say(chat, 'Ответ отменён.'); }
  if (!k || k.st !== 'open') { delete db.supR[uid]; save(); return say(chat, 'Это обращение уже обработано.'); }
  if (!t) return say(chat, 'Отправьте ответ текстом.', kb([[B_SUPC]]));
  if (t.length > 3500) return say(chat, 'Слишком длинно, сократите до 3500 символов.', kb([[B_SUPC]]));
  const x = await tg('sendMessage', { chat_id: k.uid, parse_mode: 'HTML', text: `💬 <b>Ответ поддержки</b> (обращение #${k.id})\n\n${ESC(t)}`, ...play('🎮 Играть') }).catch(() => null);
  if (!x || !x.ok) return say(chat, 'Не удалось доставить ответ (игрок мог заблокировать бота). Пришлите текст ещё раз или отмените.', kb([[B_SUPC]]));
  k.st = 'replied'; k.reply = t; delete db.supR[uid]; save(); tixMark(k);
  return say(chat, `✅ Ответ на обращение #${k.id} отправлен.`);
}

async function onCommand(msg) {
  const m = /^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec((msg.text || msg.caption || '').trim());
  if (!m) return;
  const cmd = m[1].toLowerCase(), arg = (m[2] || '').trim(), chat = msg.chat.id, uid = msg.from.id, adm = isAdmin(uid);
  const r = U(uid); // отдельная серверная запись баланса и статистики для каждого Telegram ID
  if (r.bl) { delete r.bl; touched.add(String(uid)); }   // игрок вернулся - снова получает рассылки
  delete db.sup[uid]; delete db.supR[uid];            // любая команда прерывает ввод обращения/ответа
  switch (cmd) {
    case 'start': return sendStart(chat);
    case 'play': return say(chat, '🎮 Открывай игру:', playBtn);
    case 'help': return say(chat, ['<b>Команды Bear Drop</b>', '', ...PUBLIC_CMDS.map(([c, d]) => `/${c} — ${ESC(d)}`), ...(adm ? ['', 'Администратору: /admin'] : [])].join('\n'), playBtn);
    case 'free': return say(chat, ['<b>Бесплатные кейсы</b>', '', cdLine('Free Case', r.free) + ` (нужна подписка на ${ESC(CHANNEL)})`, cdLine('Username Case', r.un) + ' (нужен @Beardrop_rbot в имени профиля)'].join('\n'), playBtn);
    case 'balance': {
      const mine = db.wds.filter(w => String(w.uid) === String(uid) && w.st === 'pending').length;
      return say(chat, ['<b>Ваш аккаунт</b>', '', `Начислено на сервере всего: ${r.credit} ⭐`, `Заявок в обработке: ${mine}`, '', 'Текущий баланс и инвентарь смотрите в приложении.'].join('\n'), playBtn);
    }
    case 'wd': {
      const l = db.wds.filter(w => String(w.uid) === String(uid)).slice(-5).reverse();
      return say(chat, l.length ? ['<b>Ваши заявки на вывод</b>', '', ...l.map(w => `#${w.id} · ${ESC(wdText(w))} · ${ST[w.st]}`)].join('\n') : 'Заявок на вывод пока нет.', play('🎮 Играть'));
    }
    case 'deposit': {
      const a = Math.floor(+arg);
      if (!(a >= 1 && a <= 10000)) return say(chat, 'Укажите сумму от 1 до 10000, например: /deposit 100');
      const x = await tg('sendInvoice', { chat_id: chat, title: 'Пополнение баланса', description: a + ' звёзд на баланс Bear Drop', payload: 'dep:' + uid, currency: 'XTR', prices: [{ label: 'Звёзды', amount: a }] });
      return x.ok ? 0 : say(chat, 'Не удалось создать счёт, попробуйте позже.');
    }
    case 'promo': {
      const c = arg.toUpperCase(), p = db.promos[c];
      if (!c) return say(chat, 'Отправьте код так: /promo КОД');
      if (!p) return say(chat, 'Такого промокода нет.');
      if (p.used.includes(uid)) return say(chat, 'Промокод уже использован.');
      if (p.max && p.used.length >= p.max) return say(chat, 'Лимит активаций исчерпан.');
      if (p.k) return say(chat, 'В этом промокоде есть подарок. Активируйте его в приложении: вкладка «Промо».', playBtn);
      const o = U(uid); p.used.push(uid); o.credit += p.c; save();
      return say(chat, `✅ Промокод активирован: +${p.c} ⭐. Звёзды появятся на балансе в приложении.`, playBtn);
    }
    case 'privacy': return say(chat, 'Мы храним Telegram ID, баланс, платежи Stars, заявки на вывод и время открытия бесплатных кейсов. Данные не продаются и не используются для рекламы. Полный текст: в приложении, вкладка «Профиль» → «Политика конфиденциальности».', playBtn);
    case 'support':
      if (ADMIN_ID) {
        db.sup[uid] = Date.now(); save();
        return say(chat, '🛟 <b>Поддержка</b>\n\nОпишите вопрос одним сообщением - оно уйдёт администратору, а ответ придёт сюда.' + (SUPPORT ? '\nИли напишите напрямую: ' + ESC(SUPPORT) : ''), kb([[B_SUPC]]));
      }
    case 'paysupport':
      return say(chat, (cmd === 'paysupport' ? 'Вопросы по оплате Stars и возвратам: ' : 'Вопросы по игре и выводу: ') + (SUPPORT ? ESC(SUPPORT) : 'напишите администратору бота') + '. Укажите ваш ID: <code>' + uid + '</code>', play('🎮 Вернуться в игру'));
  }
  if (!adm) return;                                   // всё ниже - только администратор
  switch (cmd) {
    case 'admin': return say(chat, ['<b>Команды администратора</b>', '', ...ADMIN_CMDS.map(([c, d]) => `/${c} — ${ESC(d)}`)].join('\n'));
    case 'botstats': {
      const us = Object.values(db.users);
      return say(chat, ['<b>Статистика</b>', '', `Игроков: ${us.length}`, `Пополнено всего: ${us.reduce((a, x) => a + (x.paid || 0), 0)} ⭐`, `Заявок в обработке: ${db.wds.filter(w => w.st === 'pending').length}`, `Промокодов: ${Object.keys(db.promos).length}`].join('\n'));
    }
    case 'wdlist': {
      const l = db.wds.filter(w => w.st === 'pending').slice(-20).reverse();
      return say(chat, l.length ? ['<b>Заявки в обработке</b>', '', ...l.map(w => `#${w.id} · ${ESC(wdText(w))}${w.kind === 'items' ? ' → ' + ESC(w.to) : ''}\n${ESC(w.who)} · ${new Date(w.t).toLocaleString('ru-RU')}`)].join('\n') : 'Заявок нет.');
    }
    case 'done': case 'cancel': {
      const id = Math.floor(+arg);
      if (!id) return say(chat, `Укажите номер: /${cmd} 12`);
      return say(chat, wdFinish(id, cmd) ? (cmd === 'done' ? `Заявка #${id} выполнена.` : `Заявка #${id} отменена, игрок получит возврат.`) : 'Заявка не найдена или уже обработана.');
    }
    case 'promos': {
      const l = Object.entries(db.promos);
      return say(chat, l.length ? ['<b>Промокоды</b>', '', ...l.map(([c, p]) => `<code>${ESC(c)}</code> · ${[p.c ? p.c + ' ⭐' : '', p.k || ''].filter(Boolean).join(' + ')} · ${p.used.length}/${p.max || '∞'}`)].join('\n') : 'Промокодов нет.');
    }
    case 'promo_new': {
      const [code, c, max] = arg.split(/\s+/), coins = Math.floor(+c) || 0, lim = Math.floor(+max) || 0, K = String(code || '').toUpperCase();
      if (!/^[A-Z0-9_-]{3,32}$/.test(K) || !(coins > 0 && coins <= 1e6) || lim < 0 || lim > 1e6) return say(chat, 'Формат: /promo_new КОД ЗВЁЗДЫ [ЛИМИТ]\nНапример: /promo_new SPRING 50 100\nПромокод с подарком создайте в приложении (вкладка «Админ»).');
      if (db.promos[K]) return say(chat, 'Такой код уже есть.');
      if (Object.keys(db.promos).length >= 500) return say(chat, 'Слишком много промокодов.');
      db.promos[K] = { c: coins, k: '', max: lim, used: [] }; save();
      return say(chat, `Создан <code>${ESC(K)}</code>: ${coins} ⭐, лимит ${lim || '∞'}.`);
    }
    case 'promo_del': {
      const K = arg.toUpperCase();
      if (!db.promos[K]) return say(chat, 'Такого промокода нет.');
      delete db.promos[K]; save(); return say(chat, `Промокод ${ESC(K)} удалён.`);
    }
    case 'banner': {
      db.wiz[uid] = { kind: 'banner', step: 'btext' }; save();
      const b = db.banner;
      return say(chat, ['<b>Баннер на главном экране</b>', ...(b ? ['', `Сейчас: «${ESC(b.text)}» · ${ESC(b.code)}. Новый заменит его.`] : []), '', '<b>Шаг 1/2. Текст</b>', 'Пришлите текст баннера (до 60 символов), например: Подарок к выходным!', '', 'Отменить можно кнопкой или словом «отмена».'].join('\n'), kb([[B_CANCEL]]));
    }
    case 'banner_off': {
      if (!db.banner) return say(chat, 'Баннера сейчас нет.');
      db.banner = null; save(); return say(chat, 'Баннер убран с главного экрана.');
    }
    case 'newcase': {
      const im = imgOf(msg), parts = arg.split('|').map(x => x.trim());
      if (!arg) {                                     // без параметров - пошаговый мастер (картинка из подписи подхватывается)
        db.wiz[uid] = { step: 'name', drops: [], img: im || null }; save();
        return say(chat, '<b>Новый кейс</b>\n\n<b>Шаг 1/4. Название</b>\nОтправьте название кейса (до 24 символов).\n\nОтменить можно кнопкой или словом «отмена».', kb([[B_CANCEL]]));
      }
      if (!im || parts.length < 3) return say(chat, newcaseHelp());
      const dr = parseDrops(parts.slice(2).join('|')); if (dr.err) return say(chat, dr.err);
      const r = await createCase(parts[0], Math.floor(+parts[1]), im, dr.list);
      return say(chat, r.err || r.text);
    }
    case 'cases': {
      const l = Object.values(db.cases);
      return say(chat, l.length ? ['<b>Кейсы</b>', '', ...l.map(c => `#${c.id} «${ESC(c.n)}» · ${c.p} ⭐ · призов: ${c.d.length}`)].join('\n') : 'Добавленных кейсов нет. Как создать: /newcase');
    }
    case 'delcase': {
      const id = Math.floor(+arg), c = db.cases[id];
      if (!c) return say(chat, 'Кейс не найден. Список: /cases');
      delete db.cases[id]; try { fs.unlinkSync(path.join(CASE_DIR, id + '.img')); } catch {} save();
      return say(chat, `Кейс #${id} «${ESC(c.n)}» удалён.`);
    }
    case 'caseprice': {
      const [i, p] = arg.split(/\s+/), c = db.cases[Math.floor(+i)], price = Math.floor(+p);
      if (!c || !(price >= 1 && price <= 1e6)) return say(chat, 'Формат: /caseprice ID ЦЕНА, например /caseprice 1 150');
      c.p = price; save(); return say(chat, `Цена кейса #${c.id} «${ESC(c.n)}»: ${price} ⭐`);
    }
    case 'give': {
      const mm = /^(\S+)\s+([\s\S]+)$/.exec(arg), k = mm && ITEM_LOOKUP[nrm(mm[2])];
      if (!mm || !k) return say(chat, 'Формат: /give ID|@username подарок\nНапример: /give 123456789 King_Dog\nПодарки: ' + ITEM_KEYS.map(x => `<code>${ESC(ITEM_NAMES[x] || x)}</code>`).join(', '));
      const x = giveGift(mm[1], k);
      return say(chat, x.err || `✅ «${ESC(x.name)}» выдан игроку ${x.to}.`);
    }
    case 'newgift': {
      db.wiz[uid] = { kind: 'gift', step: 'gname', img: imgOf(msg) || null }; save();
      return say(chat, '<b>Новый подарок</b>\n\n<b>Шаг 1/4. Название</b>\nОтправьте название подарка (до 24 символов).\n\nОтменить можно кнопкой или словом «отмена».', kb([[B_CANCEL]]));
    }
    case 'gifts': {
      const l = Object.values(db.gifts);
      return say(chat, l.length ? ['<b>Добавленные подарки</b>', '', ...l.map(g => `<code>${g.k}</code> «${ESC(g.n)}» · ${g.v} ⭐ · ${RARS.find(x => x[0] === g.r)[1]}`)].join('\n') : 'Добавленных подарков нет. Как создать: /newgift');
    }
    case 'delgift': {
      const key = /^g?\d+$/i.test(arg) ? 'g' + arg.replace(/\D/g, '') : arg, g = db.gifts[key];
      if (!g) return say(chat, 'Подарок не найден. Список: /gifts (удалять можно только добавленные ботом)');
      const uc = Object.values(db.cases).filter(c => c.d.some(d => d.k === key)).map(c => '#' + c.id), up = Object.entries(db.promos).filter(([, p]) => p.k === key).map(([c]) => c);
      if (uc.length || up.length) return say(chat, `Подарок используется${uc.length ? ' в кейсах: ' + uc.join(', ') : ''}${up.length ? ' в промокодах: ' + ESC(up.join(', ')) : ''}. Сначала удалите их (/delcase, /promo_del).`);
      delete db.gifts[key]; try { fs.unlinkSync(path.join(GIFT_DIR, key + '.img')); } catch {}
      const i = ITEM_KEYS.indexOf(key); if (i >= 0) ITEM_KEYS.splice(i, 1);
      delete ITEM_NAMES[key]; delete ITEM_LOOKUP[nrm(key)]; delete ITEM_LOOKUP[nrm(g.n)]; save();
      return say(chat, `Подарок «${ESC(g.n)}» удалён. Копии у игроков автоматически продадутся по цене подарка.`);
    }
    case 'giftprice': {
      const [kk, p] = arg.split(/\s+/), key = /^g?\d+$/i.test(kk || '') ? 'g' + kk.replace(/\D/g, '') : kk, g = db.gifts[key], price = Math.floor(+p);
      if (!g || !(price >= 1 && price <= 1e6)) return say(chat, 'Формат: /giftprice КЛЮЧ ЦЕНА, например /giftprice g1 600');
      g.v = price; save(); return say(chat, `Цена подарка «${ESC(g.n)}»: ${price} ⭐`);
    }
    case 'broadcast': {
      if (!arg) return say(chat, 'Формат: /broadcast текст сообщения');
      const ids = Object.keys(db.users).filter(i => !db.users[i].bl);
      say(chat, `Рассылка запущена: ${ids.length} получателей.`);
      (async () => { let ok = 0; for (const id of ids) { const x = await tg('sendMessage', { chat_id: id, text: arg, ...play('🎮 Играть') }).catch(() => null); if (x && x.ok) ok++; else if (x && x.error_code === 403 && db.users[id]) { db.users[id].bl = 1; touched.add(String(id)); save(); } await sleep(40); } say(chat, `Рассылка завершена: доставлено ${ok} из ${ids.length}.`); })();
      return;
    }
  }
}
setupCommands();

// Приём обновлений Telegram: вебхук (WEBHOOK_SECRET + WEBAPP_URL) выдерживает нагрузку, иначе long polling
const WH_SECRET = process.env.WEBHOOK_SECRET || '', UPD = ['pre_checkout_query', 'message', 'callback_query'];
const WH_TOKEN = WH_SECRET && crypto.createHash('sha256').update(BOT_TOKEN + WH_SECRET).digest('hex').slice(0, 32);
async function processUpdate(e) {
  try {
    if (e.pre_checkout_query) await tg('answerPreCheckoutQuery', { pre_checkout_query_id: e.pre_checkout_query.id, ok: true });
    const msg = e.message;
    if (msg && msg.chat && msg.chat.type === 'private' && msg.from) {
      if ((msg.text || msg.caption || '')[0] === '/') await onCommand(msg).catch(() => {});
      else if (isAdmin(msg.from.id) && db.supR[msg.from.id]) await onAdminReply(msg).catch(() => {});
      else if (db.wiz[msg.from.id] && isAdmin(msg.from.id)) await onWizard(msg).catch(() => {});
      else if (db.sup[msg.from.id]) await onSupportMsg(msg).catch(() => {});
    }
    const cq = e.callback_query;
    if (cq && /^wz:/.test(cq.data || '') && cq.message && isAdmin(cq.from.id)) { await tg('answerCallbackQuery', { callback_query_id: cq.id }).catch(() => {}); await onWizCb(cq).catch(() => {}); }
    if (cq && /^sup:/.test(cq.data || '') && cq.message) { await tg('answerCallbackQuery', { callback_query_id: cq.id }).catch(() => {}); await onSupCb(cq).catch(() => {}); }
    const p = e.message && e.message.successful_payment;
    if (p && p.currency === 'XTR' && /^dep:/.test(p.invoice_payload || '')) {
      const r = U(e.message.from.id);
      if (!r.charges.includes(p.telegram_payment_charge_id)) {
        r.charges.push(p.telegram_payment_charge_id);
        r.credit += p.total_amount; r.paid += p.total_amount; gameOf(r).bal += p.total_amount;
        say(e.message.from.id, `✅ Оплата прошла: +${p.total_amount} ⭐ на баланс.`, play('🎮 Играть'));
      }
    }
  } catch (err) { console.error('update:', err && err.message); }
  save();
}
if (WH_TOKEN && WEBAPP_URL) {
  tg('setWebhook', { url: WEBAPP_URL.replace(/\/$/, '') + '/tg', secret_token: WH_TOKEN, allowed_updates: UPD, max_connections: 100 })
    .then(x => console.log('Вебхук:', x.ok ? 'включён' : JSON.stringify(x))).catch(e => console.error('setWebhook:', e.message));
} else {
  (async function poll() {
    await tg('deleteWebhook', {}).catch(() => {});
    for (;;) {
      try {
        const x = await tg('getUpdates', { offset: db.offset, timeout: 30, allowed_updates: UPD });
        if (!x.ok) { await sleep(x.error_code === 429 ? ((x.parameters && x.parameters.retry_after) || 5) * 1000 : 3000); continue; }
        for (const e of x.result || []) { db.offset = e.update_id + 1; await processUpdate(e); }
      } catch { await sleep(3000); }
    }
  })();
}
