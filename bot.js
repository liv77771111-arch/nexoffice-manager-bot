// «NexOffice | Ваш менеджер» (@nexoffice_manager_bot)
// Бот видає клієнту Демо, дає кнопку «Зробити розрахунок вартості» і повідомляє менеджера.
//
// Налаштування (Environment на Render):
//   BOT_TOKEN        — ключ бота від @BotFather. Вносить власник, у коді його немає.
//   MANAGERS         — менеджери через «;», у кожного: адреса в Telegram, ім'я, вона/він, код.
//                      Приклад: halyna81,Галина,вона,123456789; dn2984,Дмитро,він
//                      Код — номер менеджера в Telegram. Бот пише його в журнал (Logs),
//                      коли менеджер натискає «Старт». Без коду сповіщення працюють,
//                      лише поки сервер не заснув.
//   DEFAULT_MANAGER  — кому йдуть клієнти без посилання менеджера (необов'язково).
//   DEMO_URL         — адреса Демо (необов'язково; інакше <адреса бота>/demo).
// Після запуску відкрийте <адреса бота>/setup — бот підключиться до Telegram.

export const BOT_USERNAME = 'nexoffice_manager_bot';

const DESCRIPTION =
  'Демо системи НОРМА — облік пробігу і контроль пального для автопарків.\n\n' +
  'Щоб отримати Демо, натисніть кнопку внизу.';
const SHORT_DESCRIPTION = 'Демо системи НОРМА — облік пробігу і контроль пального для автопарків.';

// Пам'ять, поки сервер не заснув (на безкоштовному Render він засинає після 15 хв тиші).
const memory = {
  managerIds: new Map(), // адреса менеджера -> код у Telegram
  clientManager: new Map(), // клієнт -> адреса його менеджера
  clientSource: new Map(), // клієнт -> 'site', якщо прийшов із сайту
  notified: new Set(), // щоб те саме сповіщення не приходило двічі
};

// req: { method, pathname, origin, header(name), text() }
// io:  { fetch, readDemo(), log() }
// Відповідь: { status, type, body }
export async function handle(req, env, io) {
  if (req.method === 'POST' && req.pathname === '/tg') return await onTelegram(req, env, io);
  if (req.pathname === '/demo') {
    const html = io.readDemo();
    return html ? reply(html, 200, 'text/html; charset=utf-8') : reply('Демо не знайдено.', 404);
  }
  if (req.pathname === '/setup') return await setup(req, env, io);
  return reply('Бот «NexOffice | Ваш менеджер» працює.');
}

// ---------- Telegram ----------

async function onTelegram(req, env, io) {
  if (!env.BOT_TOKEN) return reply('ok');
  if (req.header('x-telegram-bot-api-secret-token') !== (await webhookSecret(env))) {
    return reply('forbidden', 403);
  }
  let update;
  try {
    update = JSON.parse(await req.text());
  } catch {
    return reply('ok');
  }
  const cfg = config(env, req.origin);
  try {
    if (update.callback_query) await onButton(update.callback_query, cfg, env, io);
    else if (update.message) await onMessage(update.message, cfg, env, io);
  } catch (e) {
    io.log('error', (e && e.stack) || String(e));
  }
  // Telegram завжди отримує 200, щоб не надсилати те саме оновлення знову.
  return reply('ok');
}

async function onMessage(msg, cfg, env, io) {
  if (!msg.chat || msg.chat.type !== 'private' || !msg.from || msg.from.is_bot) return;
  const from = msg.from;
  const msgText = msg.text || '';
  const isStart = /^\/start\b/.test(msgText);
  const m = msgText.match(/^\/start(?:@\w+)?\s+([A-Za-z0-9_-]{1,64})/);
  const param = m ? m[1].toLowerCase() : '';
  const linkKey = cfg.managers[param] ? param : '';
  // Посилання з сайту (?start=site): без імені менеджера.
  const fromSite = param === 'site';
  if (fromSite) memory.clientSource.set(from.id, 'site');

  // Менеджера бот упізнає за його адресою в Telegram.
  const login = (from.username || '').toLowerCase();
  const asManager = cfg.managers[login];
  if (asManager) {
    memory.managerIds.set(login, String(from.id));
    io.log(`MANAGER ${login} code=${from.id}`);
    if (!linkKey) {
      await tg(env, io, 'sendMessage', {
        chat_id: msg.chat.id,
        text:
          `Вітаємо, ${asManager.name}! Ви підключені як менеджер. ` +
          'Сюди приходитимуть сповіщення, коли ваш клієнт отримає Демо або попросить розрахунок вартості.\n\n' +
          `Ваше посилання для клієнтів:\nhttps://t.me/${BOT_USERNAME}?start=${login}`,
        disable_web_page_preview: true,
        reply_markup: { inline_keyboard: clientButtons(cfg, login) },
      });
      return;
    }
    // Менеджер відкрив посилання для клієнтів: показуємо те, що бачить клієнт.
  }

  if (linkKey) memory.clientManager.set(from.id, linkKey);
  const mgrKey = linkKey || (fromSite ? '' : memory.clientManager.get(from.id) || '');
  const mgr = cfg.managers[mgrKey] || null;

  if (isStart) {
    const mgrLine = mgr
      ? `Ваш менеджер — ${mgr.name}. ${mgr.pronoun} напише вам найближчим часом.`
      : 'Наш менеджер напише вам найближчим часом.';
    await tg(env, io, 'sendMessage', {
      chat_id: msg.chat.id,
      text: `Вітаємо! Це NexLogistics by NexOffice.\nВаше Демо системи НОРМА готове.\n\n${mgrLine}`,
      reply_markup: { inline_keyboard: clientButtons(cfg, mgrKey) },
    });
    await notifyOnce(`demo:${from.id}:${mgrKey}`, cfg, env, io, mgrKey, from, 'отримав Демо');
    return;
  }

  // Будь-яке інше повідомлення клієнта.
  const rows = clientButtons(cfg, mgrKey);
  const writeTo = mgrKey || cfg.defaultKey;
  if (writeTo) rows.push([{ text: 'Написати менеджеру', url: `https://t.me/${writeTo}` }]);
  await tg(env, io, 'sendMessage', {
    chat_id: msg.chat.id,
    text: 'Із запитаннями пишіть вашому менеджеру.',
    reply_markup: { inline_keyboard: rows },
  });
}

// Кнопка «Зробити розрахунок вартості».
async function onButton(q, cfg, env, io) {
  const data = q.data || '';
  if (!data.startsWith('calc:')) {
    await tg(env, io, 'answerCallbackQuery', { callback_query_id: q.id });
    return;
  }
  let mgrKey = data.slice(5);
  if (!cfg.managers[mgrKey]) mgrKey = memory.clientManager.get(q.from.id) || '';
  const mgr = cfg.managers[mgrKey] || null;

  await tg(env, io, 'answerCallbackQuery', { callback_query_id: q.id, text: 'Запит на розрахунок надіслано' });
  const writeTo = mgrKey || cfg.defaultKey;
  await tg(env, io, 'sendMessage', {
    chat_id: q.message && q.message.chat ? q.message.chat.id : q.from.id,
    text: `Дякуємо! ${mgr ? mgr.name : 'Наш менеджер'} підготує розрахунок вартості для вашого автопарку і напише вам найближчим часом.`,
    ...(writeTo ? { reply_markup: { inline_keyboard: [[{ text: 'Написати менеджеру', url: `https://t.me/${writeTo}` }]] } } : {}),
  });
  await notifyOnce(`calc:${q.from.id}`, cfg, env, io, mgrKey, q.from, 'просить розрахунок вартості');
}

function clientButtons(cfg, mgrKey) {
  return [
    [{ text: 'Відкрити Демо', url: cfg.demoUrl }],
    [{ text: 'Зробити розрахунок вартості', callback_data: 'calc:' + (mgrKey || '') }],
  ];
}

async function notifyOnce(onceKey, cfg, env, io, mgrKey, user, event) {
  if (memory.notified.has(onceKey)) return;
  memory.notified.add(onceKey);
  await notifyManager(cfg, env, io, mgrKey, user, event);
}

async function notifyManager(cfg, env, io, mgrKey, user, event) {
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Без імені';
  const who = user.username
    ? `${esc(name)} (@${esc(user.username)})`
    : `<a href="tg://user?id=${user.id}">${esc(name)}</a>`;
  const lines = [`Клієнт ${event}: ${who}`];
  if (!mgrKey) {
    lines.push(memory.clientSource.get(user.id) === 'site' ? 'Прийшов із сайту.' : 'Прийшов без посилання менеджера.');
  }

  const key = mgrKey || cfg.defaultKey;
  let target = chatOf(cfg, key);
  if (!target && key && key !== cfg.defaultKey) {
    // Менеджер ще не натискав «Старт»: сповіщення йде менеджеру за замовчуванням.
    target = chatOf(cfg, cfg.defaultKey);
    lines.push(`Менеджер клієнта: ${esc(cfg.managers[key].name)}. Сповіщення для цього менеджера поки приходять вам.`);
  }
  if (!target) {
    io.log('Немає кому надіслати сповіщення', key, user.id, event);
    return;
  }
  const payload = { chat_id: target, parse_mode: 'HTML', text: lines.join('\n') };
  if (user.username) {
    payload.reply_markup = { inline_keyboard: [[{ text: 'Написати клієнту', url: `https://t.me/${user.username}` }]] };
  }
  await tg(env, io, 'sendMessage', payload);
}

async function setup(req, env, io) {
  if (!env.BOT_TOKEN) return reply('Не знайдено ключ бота. Додайте BOT_TOKEN в Environment на Render.', 500);
  // Захист: ключ має бути саме від цього бота, щоб не зачепити інших ботів.
  const me = await tg(env, io, 'getMe', {});
  const meName = String((me.result && me.result.username) || '').toLowerCase();
  if (!me.ok) return reply('Ключ бота не підходить. Перевірте BOT_TOKEN. Нічого не змінено.', 400);
  if (meName !== BOT_USERNAME) {
    return reply(`Це ключ іншого бота (@${meName}). Потрібен ключ @${BOT_USERNAME}. Нічого не змінено.`, 400);
  }
  const cfg = config(env, req.origin);
  const webhook = await tg(env, io, 'setWebhook', {
    url: req.origin + '/tg',
    secret_token: await webhookSecret(env),
    allowed_updates: ['message', 'callback_query'],
  });
  const description = await tg(env, io, 'setMyDescription', { description: DESCRIPTION });
  const short = await tg(env, io, 'setMyShortDescription', { short_description: SHORT_DESCRIPTION });
  const managers = Object.values(cfg.managers);
  const report = [
    webhook.ok && description.ok && short.ok ? 'Готово: бот підключено до Telegram.' : 'Є проблема:',
    'Webhook: ' + (webhook.ok ? 'так' : 'ні — ' + (webhook.description || '')),
    'Опис бота: ' + (description.ok && short.ok ? 'так' : 'ні'),
    'Демо: ' + cfg.demoUrl,
    'Менеджери:',
    ...(managers.length
      ? managers.map((m) => `  ${m.name} (@${m.key}): сповіщення ${chatOf(cfg, m.key) ? 'налаштовано' : 'ще не налаштовано'}`)
      : ['  не задано (MANAGERS)']),
  ].join('\n');
  return reply(report, webhook.ok ? 200 : 500);
}

// ---------- Налаштування ----------

function config(env, origin) {
  const managers = parseManagers(env.MANAGERS);
  let defaultKey = String(env.DEFAULT_MANAGER || 'nexofficemanager').replace(/^@/, '').toLowerCase();
  if (!managers[defaultKey]) defaultKey = Object.keys(managers)[0] || '';
  return { managers, defaultKey, demoUrl: env.DEMO_URL || origin + '/demo' };
}

function parseManagers(raw) {
  const list = {};
  for (const part of String(raw || '').split(/[;\n]/)) {
    const f = part.split(',').map((s) => s.trim());
    const key = (f[0] || '').replace(/^@/, '').toLowerCase();
    if (!/^[a-z0-9_]{3,64}$/.test(key)) continue;
    list[key] = {
      key,
      name: f[1] || key,
      pronoun: /^він$/i.test(f[2] || '') ? 'Він' : 'Вона',
      id: /^\d{3,20}$/.test(f[3] || '') ? f[3] : '',
    };
  }
  return list;
}

function chatOf(cfg, key) {
  if (!key) return '';
  return (cfg.managers[key] && cfg.managers[key].id) || memory.managerIds.get(key) || '';
}

// ---------- Допоміжне ----------

async function tg(env, io, method, payload) {
  try {
    const r = await io.fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = await r.json().catch(() => ({ ok: false, description: 'bad response' }));
    if (!j.ok) io.log('Telegram error', method, j.description);
    return j;
  } catch (e) {
    io.log('Telegram unreachable', method, String(e));
    return { ok: false, description: String(e) };
  }
}

async function webhookSecret(env) {
  const data = new TextEncoder().encode('nexoffice-manager-bot:' + (env.BOT_TOKEN || ''));
  const hash = await globalThis.crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 48);
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function reply(body, status = 200, type = 'text/plain; charset=utf-8') {
  return { status, type, body };
}
