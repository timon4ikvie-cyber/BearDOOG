// Запуск: BOT_TOKEN=... ADMIN_ID=ваш_telegram_id node server.js   (Node 18+, без зависимостей)
// Сервер нужно держать на HTTPS-домене и указать его в BotFather как адрес Mini App.
const crypto = require('crypto'), fs = require('fs'), http = require('http'), path = require('path'), zlib = require('zlib');
const { BOT_TOKEN, ADMIN_ID, PORT = 3000 } = process.env;
if (!BOT_TOKEN) throw new Error('Укажите BOT_TOKEN');
const CHANNEL = process.env.CHANNEL || '@BearDropNews', FREE_COOLDOWN_H = 24;
const FREEW = [24, 18, 14, 11, 9, 7, 5, 4, 3, 2, 1.5, 1, 0.5]; // шансы 1..13, должны совпадать с index.html
const DB = path.join(__dirname, 'db.json');
let db = fs.existsSync(DB) ? JSON.parse(fs.readFileSync(DB)) : { users: {}, offset: 0 };
db.promos = db.promos || {};   // { КОД: { c: звёзды, k: подарок, max: лимит (0 = без лимита), used: [id игроков] } }
const ITEM_KEYS = ['Polar_Bear', 'Football_Bear', 'Bear_New_Year', 'Easter_Bear', 'Pink_Bear', 'Bear_Zombie', 'Bear_Terrorist', 'Clover', 'King_Dog']; // как в index.html
const save = () => fs.writeFileSync(DB, JSON.stringify(db));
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
  if (q.url === '/api/me') return out({ ok: true, credit: r.credit, paid: r.paid, adm: isAdm });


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

  if (q.url === '/api/withdraw') {
    if (d.kind === 'stars') {
      const a = Math.floor(d.amount);
      if (!(a >= 1)) return out({ ok: false, err: 'Неверная сумма' });
      if (a > r.paid) return out({ ok: false, err: 'Звёзды можно вывести только в пределах ваших пополнений (доступно ' + r.paid + ')' });
      r.paid -= a; save();
      notify(`Вывод звёзд: ${a} ⭐\nИгрок: ${who}`);
      return out({ ok: true, paid: r.paid });
    }
    if (d.kind === 'items' && Array.isArray(d.items) && d.items.length) {
      if (d.items.some(n => /bear/i.test(String(n)))) return out({ ok: false, err: 'Лимитированные мишки невозможно вывести, но можно их продать' });
      notify(`Вывод подарков: ${d.items.slice(0, 30).join(', ')}\nКому: ${String(d.username).slice(0, 40)}\nИгрок: ${who}`);
      return out({ ok: true });
    }
  }
  out({ ok: false });
}).listen(PORT, () => console.log('Порт', PORT));

// Приём оплат Stars (long polling, вебхук не нужен)
(async function poll() {
  for (;;) {
    try {
      const x = await tg('getUpdates', { offset: db.offset, timeout: 30, allowed_updates: ['pre_checkout_query', 'message'] });
      for (const e of x.result || []) {
        db.offset = e.update_id + 1;
        if (e.pre_checkout_query) await tg('answerPreCheckoutQuery', { pre_checkout_query_id: e.pre_checkout_query.id, ok: true });
        const p = e.message && e.message.successful_payment;
        if (p) {
          const r = U(e.message.from.id);
          if (!r.charges.includes(p.telegram_payment_charge_id)) {
            r.charges.push(p.telegram_payment_charge_id);
            r.credit += p.total_amount; r.paid += p.total_amount;
          }
        }
        save();
      }
    } catch { await new Promise(r => setTimeout(r, 3000)); }
  }
})();
