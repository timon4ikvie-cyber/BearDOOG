// Запуск: BOT_TOKEN=... ADMIN_ID=ваш_telegram_id node server.js   (Node 18+, без зависимостей)
// Сервер нужно держать на HTTPS-домене и указать его в BotFather как адрес Mini App.
const crypto = require('crypto'), fs = require('fs'), http = require('http'), path = require('path');
const { BOT_TOKEN, ADMIN_ID, PORT = 3000 } = process.env;
if (!BOT_TOKEN) throw new Error('Укажите BOT_TOKEN');
const DB = path.join(__dirname, 'db.json');
let db = fs.existsSync(DB) ? JSON.parse(fs.readFileSync(DB)) : { users: {}, offset: 0 };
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
    s.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return s.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }
  let body = ''; for await (const c of q) body += c;
  let d = {}; try { d = JSON.parse(body); } catch {}
  const out = o => { s.writeHead(200, { 'Content-Type': 'application/json' }); s.end(JSON.stringify(o)); };
  const u = auth(d.initData); if (!u) return out({ ok: false, err: 'Нет авторизации' });
  const r = U(u.id), who = `${u.first_name || ''} ${u.username ? '@' + u.username : ''} (id ${u.id})`;

  if (q.url === '/api/me') return out({ ok: true, credit: r.credit, paid: r.paid });

  if (q.url === '/api/deposit') {                       // любая сумма от 1 до 10000 звёзд
    const a = Math.floor(d.amount);
    if (!(a >= 1 && a <= 10000)) return out({ ok: false, err: 'Сумма от 1 до 10000' });
    const x = await tg('createInvoiceLink', {
      title: 'Пополнение баланса', description: a + ' звёзд на баланс Bear Drop',
      payload: 'dep:' + u.id, currency: 'XTR', prices: [{ label: 'Звёзды', amount: a }]
    });
    return out({ ok: !!x.ok, link: x.result });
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
