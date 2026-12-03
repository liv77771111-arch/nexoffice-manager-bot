// Сервер для Render: приймає запити і передає їх боту (bot.js).
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { handle } from './bot.js';

let demo = null;
function readDemo() {
  if (demo === null) {
    try {
      demo = readFileSync(new URL('./demo/index.html', import.meta.url), 'utf8');
    } catch {
      demo = '';
    }
  }
  return demo;
}

const server = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString('utf8');
    const base = process.env.RENDER_EXTERNAL_URL || `https://${req.headers.host || 'localhost'}`;
    const url = new URL(req.url || '/', base);
    const out = await handle(
      {
        method: req.method,
        pathname: url.pathname,
        origin: url.origin,
        header: (name) => String(req.headers[name.toLowerCase()] || ''),
        text: async () => body,
      },
      process.env,
      { fetch, readDemo, log: console.log }
    );
    res.writeHead(out.status, { 'content-type': out.type });
    res.end(out.body);
  } catch (e) {
    console.log('server error', (e && e.stack) || String(e));
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('ok');
  }
});

server.listen(Number(process.env.PORT) || 10000, '0.0.0.0', () => console.log('Бот працює'));
