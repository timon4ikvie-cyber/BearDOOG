// Запуск: BOT_TOKEN=... ADMIN_ID=ваш_telegram_id WEBAPP_URL=https://ваш-домен node server.js   (Node 18+, без зависимостей)
// SUPPORT - контакт поддержки для /support (необязательно, например @username).
// WEBAPP_URL - адрес Mini App: кнопка «Играть» в ответе на /start открывает его.
// Сервер нужно держать на HTTPS-домене и указать его в BotFather как адрес Mini App.
const crypto = require('crypto'), fs = require('fs'), http = require('http'), path = require('path'), zlib = require('zlib');
const { BOT_TOKEN, ADMIN_ID, PORT = 3000 } = process.env;
if (!BOT_TOKEN) throw new Error('Укажите BOT_TOKEN');
const CHANNEL = process.env.CHANNEL || '@BearDropNews', FREE_COOLDOWN_H = 24, WEBAPP_URL = process.env.WEBAPP_URL || '';
if (!WEBAPP_URL) console.warn('WEBAPP_URL не задан: кнопка «Играть» в /start не появится');
const FREEW = [24, 18, 14, 11, 9, 7, 5, 4, 3, 2, 1.5, 1, 0.5]; // шансы 1..13, должны совпадать с index.html
const UNW = [19.5, 15, 12, 10, 8, 7, 6, 5, 4, 3, 2.5, 2, 1.5, 1.5, 1, 1, 0.7, 0.3]; // шансы 3..20, должны совпадать с index.html
const DB = path.join(__dirname, 'db.json');
let db = fs.existsSync(DB) ? JSON.parse(fs.readFileSync(DB)) : { users: {}, offset: 0 };
db.wds = db.wds || [];         // заявки на вывод: { id, uid, kind, a | items, to, k, who, t, st: pending|canceled|done }
db.wiz = db.wiz || {};        // незавершённые мастера /newcase: { adminId: { step, name, price, img, drops } }
db.gifts = db.gifts || {};    // подарки, добавленные админом в боте: { g1: { k, n, r, v, ct, t } }, картинки в gifts/<k>.img
db.cases = db.cases || {};    // кейсы, добавленные админом в боте: { id: { id, n, p, d: [{k, v, w}], ct, t } }, картинки лежат в cases/<id>.img
db.promos = db.promos || {};   // { КОД: { c: звёзды, k: подарок, max: лимит (0 = без лимита), used: [id игроков] } }
db.sup = db.sup || {};         // игроки, которые ввели /support и пишут обращение: { uid: время }
db.supR = db.supR || {};       // админ отвечает на обращение: { adminId: id обращения }
db.tix = db.tix || {};         // обращения: { id: { id, uid, who, text, t, mid, st: open|replied|ignored } }
const ITEM_KEYS = ['Polar_Bear', 'Football_Bear', 'Bear_New_Year', 'Easter_Bear', 'Pink_Bear', 'Bear_Zombie', 'Bear_Terrorist', 'Clover', 'King_Dog', 'Tama_Rainbow', 'Tama_Silver']; // как в index.html
const CASE_DIR = path.join(__dirname, 'cases'); fs.mkdirSync(CASE_DIR, { recursive: true });
const GIFT_DIR = path.join(__dirname, 'gifts'); fs.mkdirSync(GIFT_DIR, { recursive: true });
const save = () => fs.writeFileSync(DB, JSON.stringify(db));
const addWd = w => {
  w.id = db.wid = (db.wid || 0) + 1; w.t = Date.now(); w.st = 'pending'; db.wds.push(w);
  if (db.wds.length > 3000) db.wds = db.wds.filter(x => x.st === 'pending' || x.t > Date.now() - 30 * 864e5);
  return w.id;
};
const U = id => db.users[id] || (db.users[id] = { credit: 0, paid: 0, charges: [] });
const tg = (m, b) => fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${m}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b)
}).then(r => r.json());

// Проверка подписи initData от Telegram
function auth(init) {
  const p = new URLSearchParams(init || ''), h = p.get('hash'); p.delete('hash');
  const str = [...p].map(([k, v]) => k + '=' + v).sort().join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  if (!h || crypto.createHmac('sha256', key).update(str).digest('hex') !== h) return null;
  if (Date.now() / 1000 - Number(p.get('auth_date')) > 86400) return null;
  try { return JSON.parse(p.get('user')); } catch { return null; }
}
const notify = t => ADMIN_ID && tg('sendMessage', { chat_id: ADMIN_ID, text: t });

http.createServer(async (q, s) => {
  if (q.method === 'GET') {
    const gi = /^\/gimg\/(g\d+)/.exec(q.url);
    if (gi) {
      const g = db.gifts[gi[1]];
      try { const b = fs.readFileSync(path.join(GIFT_DIR, gi[1] + '.img')); s.writeHead(200, { 'Content-Type': g.ct, 'Cache-Control': 'public, max-age=3600' }); return s.end(b); }
      catch { s.writeHead(404); return s.end(); }
    }
    const mi = /^\/cimg\/(\d+)/.exec(q.url), cc = mi && db.cases[mi[1]];
    if (mi) {
      try { const b = fs.readFileSync(path.join(CASE_DIR, mi[1] + '.img')); s.writeHead(200, { 'Content-Type': cc.ct, 'Cache-Control': 'public, max-age=3600' }); return s.end(b); }
      catch { s.writeHead(404); return s.end(); }
    }
    const html = fs.readFileSync(path.join(__dirname, 'index.html'));
    const h = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' };
    if (/\bgzip\b/.test(q.headers['accept-encoding'] || '')) {
      h['Content-Encoding'] = 'gzip'; s.writeHead(200, h); return s.end(zlib.gzipSync(html));
    }
    s.writeHead(200, h);
    return s.end(html);
  }
  let body = ''; for await (const c of q) body += c;
  let d = {}; try { d = JSON.parse(body); } catch {}
  const out = o => { s.writeHead(200, { 'Content-Type': 'application/json' }); s.end(JSON.stringify(o)); };
  const u = auth(d.initData); if (!u) return out({ ok: false, err: 'Нет авторизации' });
  const r = U(u.id), who = `${u.first_name || ''} ${u.username ? '@' + u.username : ''} (id ${u.id})`;

  const isAdm = !!ADMIN_ID && String(u.id) === String(ADMIN_ID);
  if (q.url === '/api/gifts') return out({ ok: true, list: Object.values(db.gifts).map(g => ({ k: g.k, n: g.n, r: g.r, v: g.v })) });
  if (q.url === '/api/cases') return out({ ok: true, list: Object.values(db.cases).map(c => ({ id: c.id, n: c.n, p: c.p, d: c.d })) });
  if (q.url === '/api/me') {
    const wd = db.wds.filter(w => String(w.uid) === String(u.id) && w.st !== 'pending').slice(-50)
      .map(w => ({ id: w.id, st: w.st, k: w.st === 'canceled' ? w.k : undefined }));
    return out({ ok: true, credit: r.credit, paid: r.paid, adm: isAdm, wd });
  }


  if (q.url === '/api/promo/use') {                     // активация промокода любым игроком
    const c = String(d.code || '').trim().toUpperCase(), p = db.promos[c];
    if (!p) return out({ ok: false, err: 'Такого промокода нет' });
    if (p.used.includes(u.id)) return out({ ok: false, err: 'Промокод уже использован' });
    if (p.max && p.used.length >= p.max) return out({ ok: false, err: 'Лимит активаций исчерпан' });
    p.used.push(u.id); r.credit += p.c; save();           // звёзды зачисляются через /api/me, как пополнение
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
      if (c < 0 || c > 1e6 || max < 0 || max > 1e6 || (k && !ITEM_KEYS.includes(k)) || (!c && !k)) return out({ ok: false, err: 'Неверные параметры' });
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
      if (w.kind === 'stars') { const o = U(w.uid); o.paid += w.a; o.credit += w.a; }
      w.st = 'canceled'; save();
      return out({ ok: true });
    }
    if (q.url === '/api/wd/done') { w.st = 'done'; save(); return out({ ok: true }); }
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
    const m = await tg('getChatMember', { chat_id: CHANNEL, user_id: u.id });
    if (!m.ok) return out({ ok: false, err: 'check' });   // бот должен быть админом канала
    if (!(['member', 'administrator', 'creator'].includes(m.result.status) || m.result.is_member)) return out({ ok: false, err: 'sub' });
    let x = Math.random() * 100, v = 1;
    for (let i = 0; i < FREEW.length; i++) { if ((x -= FREEW[i]) < 0) { v = i + 1; break; } }
    r.free = Date.now(); r.credit += v; save();
    return out({ ok: true, v });
  }

  if (q.url === '/api/username') {                      // Username Case: @Beardrop_rbot в имени, 3-20 звёзд, раз в сутки
    const left = (r.un || 0) + FREE_COOLDOWN_H * 3600000 - Date.now();
    if (left > 0) return out({ ok: false, err: 'wait', left });
    if (!/@beardrop_rbot/i.test(`${u.first_name || ''} ${u.last_name || ''}`)) return out({ ok: false, err: 'name' });
    let x = Math.random() * 100, v = 3;
    for (let i = 0; i < UNW.length; i++) { if ((x -= UNW[i]) < 0) { v = i + 3; break; } }
    r.un = Date.now(); r.credit += v; save();
    return out({ ok: true, v });
  }

  if (q.url === '/api/withdraw') {
    if (d.kind === 'stars') {
      const a = Math.floor(d.amount);
      if (!(a >= 1)) return out({ ok: false, err: 'Неверная сумма' });
      if (a > r.paid) return out({ ok: false, err: 'Звёзды можно вывести только в пределах ваших пополнений (доступно ' + r.paid + ')' });
      r.paid -= a;
      const id = addWd({ uid: u.id, kind: 'stars', a, who }); save();
      notify(`Вывод звёзд: ${a} ⭐\nИгрок: ${who}\nЗаявка #${id}`);
      return out({ ok: true, paid: r.paid, id });
    }
    if (d.kind === 'items' && Array.isArray(d.items) && d.items.length) {
      if (d.items.some(n => /bear/i.test(String(n)))) return out({ ok: false, err: 'Лимитированные мишки невозможно вывести, но можно их продать' });
      const names = d.items.slice(0, 30).map(n => String(n).slice(0, 40)), to = String(d.username).slice(0, 40);
      const keys = (Array.isArray(d.keys) ? d.keys : []).filter(k => ITEM_KEYS.includes(k)).slice(0, 30);
      const id = addWd({ uid: u.id, kind: 'items', items: names, to, k: keys, who }); save();
      notify(`Вывод подарков: ${names.join(', ')}\nКому: ${to}\nИгрок: ${who}\nЗаявка #${id}`);
      return out({ ok: true, id });
    }
  }
  out({ ok: false });
}).listen(PORT, () => console.log('Порт', PORT));

// Приветствие по /start
const START_TEXT = [
  '🐻 <b>Bear Drop</b>',
  '',
  'Открывай кейсы, выбивай коллекционные подарки и выводи их в Telegram.',
  '',
  'Жми «Играть» 👇'
].join('\n');
const START_PHOTO = path.join(__dirname, 'start.jpg');   // картинка для /start (положите рядом с server.js)
const sendStart = async chat => {
  const markup = WEBAPP_URL ? { reply_markup: { inline_keyboard: [[{ text: '🎮 Играть', web_app: { url: WEBAPP_URL } }]] } } : {};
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
  ['promo_new', '/promo_new КОД ЗВЁЗДЫ [ЛИМИТ]'], ['newcase', 'Добавить кейс пошагово'], ['newgift', 'Добавить подарок пошагово'], ['gifts', 'Список добавленных подарков'], ['delgift', 'Удалить подарок: /delgift g1'], ['giftprice', 'Цена подарка: /giftprice g1 ЦЕНА'], ['cases', 'Список кейсов'], ['delcase', 'Удалить кейс: /delcase ID'], ['caseprice', 'Цена кейса: /caseprice ID ЦЕНА'], ['promo_del', '/promo_del КОД'], ['broadcast', 'Рассылка: /broadcast текст']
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
  if (act === 'cancel' && w.kind === 'stars') { const o = U(w.uid); o.paid += w.a; o.credit += w.a; }
  w.st = act === 'cancel' ? 'canceled' : 'done'; save();
  say(w.uid, act === 'cancel' ? `↩️ Заявка #${w.id} (${ESC(wdText(w))}) отменена. Возврат придёт в приложении.` : `✅ Заявка #${w.id} выполнена: ${ESC(wdText(w))}`, play(act === 'cancel' ? '🎮 Открыть игру' : '🎮 Играть дальше'));
  return w;
};


// ----- Кейсы из бота -----
const ITEM_NAMES = { Polar_Bear: 'Polar Bear', Football_Bear: 'Football Bear', Bear_New_Year: 'New Year Bear', Easter_Bear: 'Easter Bear', Pink_Bear: 'Pink Bear', Bear_Zombie: 'Zombie Bear', Bear_Terrorist: 'Terrorist Bear', Clover: 'Lucky Clover', King_Dog: 'King Dog', Tama_Rainbow: 'Rainbow Tama', Tama_Silver: 'Silver Tama' };
const nrm = x => String(x).toLowerCase().replace(/[^a-z0-9а-я]/g, '');
const ITEM_LOOKUP = {}; ITEM_KEYS.forEach(k => { ITEM_LOOKUP[nrm(k)] = k; ITEM_LOOKUP[nrm(ITEM_NAMES[k] || k)] = k; });
const registerGift = g => { if (!ITEM_KEYS.includes(g.k)) ITEM_KEYS.push(g.k); ITEM_NAMES[g.k] = g.n; ITEM_LOOKUP[nrm(g.k)] = g.k; ITEM_LOOKUP[nrm(g.n)] = g.k; };
Object.values(db.gifts).forEach(registerGift);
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
async function onWizard(msg) {                       // обычное (не командное) сообщение админа, пока идёт мастер
  const uid = msg.from.id, chat = msg.chat.id, w = db.wiz[uid]; if (!w) return;
  const t = (msg.text || '').trim(), low = t.toLowerCase();
  if (low === 'отмена' || low === 'cancel') { delete db.wiz[uid]; save(); return say(chat, 'Создание кейса отменено.'); }
  if (w.kind === 'gift') return giftStep(msg, w, chat, uid, t);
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
  const r = db.users[uid] || { credit: 0, paid: 0, charges: [] };
  delete db.sup[uid]; delete db.supR[uid];            // любая команда прерывает ввод обращения/ответа
  switch (cmd) {
    case 'start': return sendStart(chat);
    case 'play': return say(chat, '🎮 Открывай игру:', playBtn);
    case 'help': return say(chat, ['<b>Команды Bear Drop</b>', '', ...PUBLIC_CMDS.map(([c, d]) => `/${c} — ${ESC(d)}`), ...(adm ? ['', 'Администратору: /admin'] : [])].join('\n'), playBtn);
    case 'free': return say(chat, ['<b>Бесплатные кейсы</b>', '', cdLine('Free Case', r.free) + ` (нужна подписка на ${ESC(CHANNEL)})`, cdLine('Username Case', r.un) + ' (нужен @Beardrop_rbot в имени профиля)'].join('\n'), playBtn);
    case 'balance': {
      const mine = db.wds.filter(w => String(w.uid) === String(uid) && w.st === 'pending').length;
      return say(chat, ['<b>Ваш аккаунт</b>', '', `Начислено на сервере всего: ${r.credit} ⭐`, `Доступно к выводу звёзд: ${r.paid} ⭐`, `Заявок в обработке: ${mine}`, '', 'Текущий баланс и инвентарь смотрите в приложении.'].join('\n'), playBtn);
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
      return say(chat, ['<b>Статистика</b>', '', `Игроков: ${us.length}`, `Пополнено всего: ${us.reduce((a, x) => a + (x.paid || 0), 0)} ⭐ (доступно к выводу)`, `Заявок в обработке: ${db.wds.filter(w => w.st === 'pending').length}`, `Промокодов: ${Object.keys(db.promos).length}`].join('\n'));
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
      const ids = Object.keys(db.users);
      say(chat, `Рассылка запущена: ${ids.length} получателей.`);
      (async () => { let ok = 0; for (const id of ids) { const x = await tg('sendMessage', { chat_id: id, text: arg, ...play('🎮 Играть') }).catch(() => null); if (x && x.ok) ok++; await new Promise(r => setTimeout(r, 50)); } say(chat, `Рассылка завершена: доставлено ${ok} из ${ids.length}.`); })();
      return;
    }
  }
}
setupCommands();

// Приём оплат Stars (long polling, вебхук не нужен)
(async function poll() {
  for (;;) {
    try {
      const x = await tg('getUpdates', { offset: db.offset, timeout: 30, allowed_updates: ['pre_checkout_query', 'message', 'callback_query'] });
      for (const e of x.result || []) {
        db.offset = e.update_id + 1;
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
        if (p) {
          const r = U(e.message.from.id);
          if (!r.charges.includes(p.telegram_payment_charge_id)) {
            r.charges.push(p.telegram_payment_charge_id);
            r.credit += p.total_amount; r.paid += p.total_amount;
            say(e.message.from.id, `✅ Оплата прошла: +${p.total_amount} ⭐ на баланс.`, play('🎮 Играть'));
          }
        }
        save();
      }
    } catch { await new Promise(r => setTimeout(r, 3000)); }
  }
})();
