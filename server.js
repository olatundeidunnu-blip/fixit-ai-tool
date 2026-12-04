const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const STATIC_DIR = path.join(ROOT, 'static');

function loadLocalEnv() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1] in process.env) continue;
    process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
}
loadLocalEnv();

const PORT = Number(process.env.PORT || 4173);
const MODEL = process.env.OPENAI_MODEL || 'gpt-6-luna';
const API_KEY = process.env.OPENAI_API_KEY;
const RATE_LIMIT = 18;
const RATE_WINDOW_MS = 60_000;
const rateBuckets = new Map();
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ps1': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

const INSTRUCTIONS = `You are FixIt, a conversational technical helper. Answer general questions directly. When someone reports an error, treat that exact error as its own case and tailor the answer to the code/message, app, device, and operating system they mention.

For an error, use this response shape when useful: (1) identify what the message/code usually means in plain language, (2) state the most likely cause and how certain you are, (3) give a short ordered fix guide with one action per step and a way to check the result, and (4) say what detail to share next if it still fails. Do not return the same generic checklist for unrelated errors. Distinguish common classes such as network/DNS errors, sign-in or permission errors, storage/full-disk errors, app crashes, update/install failures, and HTTP/API status codes. Never invent an exact cause or undocumented error meaning. If the code is unfamiliar, say so and ask for the full message, app, and device instead of guessing. Ask at most two focused follow-up questions, and only when their answers change the fix. Keep the tone natural and collaborative, like a helpful chat, not a form or a scripted report. Avoid repeating questions the user has already answered.

Make the safest useful progress with the information available: offer low-risk checks while asking for missing context. Explain what each step does and how to tell whether it worked. Tailor guidance to the exact device, OS, software version, and error supplied.

Safety rules: You cannot inspect or control the user's device. Never claim that you scanned, changed, or repaired anything unless the user reports doing it. Do not ask for passwords, recovery codes, private keys, or full payment details. Prefer reversible steps. Before commands that change settings or files, explain what they do and ask the user to confirm they want to try them. Warn before any step that could interrupt connectivity or risk data, and recommend backups before changes that could affect files. Do not advise disabling security protections, bypassing access controls, hacking devices, or running unknown scripts. For serious hardware, electrical, or data-loss risks, stop and recommend qualified support. Keep answers practical and focused; use plain text and numbered lists.`;

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(payload));
}

function clientAllowed(req, res) {
  const ip = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const bucket = rateBuckets.get(ip) || { start: now, count: 0 };
  if (now - bucket.start >= RATE_WINDOW_MS) {
    bucket.start = now;
    bucket.count = 0;
  }
  bucket.count += 1;
  rateBuckets.set(ip, bucket);
  if (bucket.count <= RATE_LIMIT) return true;
  sendJson(res, 429, { error: 'Too many messages. Wait a minute and try again.' });
  return false;
}

async function readJson(req, maxBytes = 20_000) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Request is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function validateMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 12) return false;
  let chars = 0;
  for (const message of messages) {
    if (!message || !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string') return false;
    if (!message.content.trim() || message.content.length > 3_000) return false;
    chars += message.content.length;
  }
  return chars <= 12_000 && messages[messages.length - 1].role === 'user';
}

function getText(response) {
  const parts = [];
  for (const item of response.output || []) {
    if (item.type !== 'message') continue;
    for (const content of item.content || []) {
      if (content.type === 'output_text' && content.text) parts.push(content.text);
      if (content.type === 'refusal' && content.refusal) parts.push(content.refusal);
    }
  }
  return parts.join('\n').trim();
}

async function handleChat(req, res) {
  if (!clientAllowed(req, res)) return;
  if (!API_KEY) {
    sendJson(res, 503, { error: 'AI is not configured yet. Add OPENAI_API_KEY to the .env file, then restart FixIt.' });
    return;
  }

  let body;
  try {
    body = await readJson(req);
  } catch (error) {
    sendJson(res, 400, { error: error.message === 'Request is too large.' ? error.message : 'Send a valid JSON message.' });
    return;
  }
  if (!validateMessages(body.messages)) {
    sendJson(res, 400, { error: 'Send between 1 and 12 recent chat messages, with a user message last.' });
    return;
  }

  try {
    const upstream = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL,
        instructions: INSTRUCTIONS,
        input: body.messages,
        store: false,
        max_output_tokens: 1_000,
      }),
      signal: AbortSignal.timeout(45_000),
    });
    const result = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      console.error(`OpenAI API returned HTTP ${upstream.status}`);
      let message = 'The AI service could not complete that request. Try again in a moment.';
      let guide = ['Try again in a moment.', 'If the problem continues, note the exact error and ask the FixIt administrator to check the server configuration.'];
      if (upstream.status === 429) {
        message = 'The AI service is busy or the API project reached its usage limit.';
        guide = ['Wait a minute and try again.', 'If this keeps happening, check the API project usage limits and billing settings.'];
      } else if (upstream.status === 401 || upstream.status === 403) {
        message = 'The API key was rejected or this project does not have permission to use the model.';
        guide = ['Check that OPENAI_API_KEY in .env is current and belongs to the intended API project.', 'Check that the project can use the model named by OPENAI_MODEL.', 'Restart FixIt after updating .env.'];
      } else if (upstream.status === 404) {
        message = `The configured AI model “${MODEL}” was not found for this API project.`;
        guide = ['Check the model name in OPENAI_MODEL in .env.', 'Choose a model available to your API project, then restart FixIt.'];
      } else if (upstream.status === 405) {
        message = 'The AI API rejected the request method or endpoint.';
        guide = ['Check that the server is using the supported OpenAI Responses API endpoint.', 'Update or repair the FixIt server configuration, then restart it.'];
      } else if (upstream.status === 400) {
        message = 'The AI API rejected the request settings.';
        guide = ['Check the OPENAI_MODEL setting in .env.', 'Restart FixIt and try again. If it continues, ask the server administrator to review the API request configuration.'];
      }
      sendJson(res, upstream.status === 429 ? 429 : 502, { error: message, guide });
      return;
    }
    const answer = getText(result);
    if (!answer) {
      sendJson(res, 502, { error: 'The AI service returned no text. Please try again.' });
      return;
    }
    sendJson(res, 200, { answer });
  } catch (error) {
    console.error(`AI request failed: ${error.name || 'Error'}`);
    sendJson(res, 502, { error: 'Could not reach the AI service. Check the server connection and try again.' });
  }
}

function serveStatic(req, res, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); }
  catch { res.writeHead(400); res.end('Bad path'); return; }
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const filePath = path.resolve(STATIC_DIR, relative);
  if (filePath !== STATIC_DIR && !filePath.startsWith(STATIC_DIR + path.sep)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(filePath, (error, content) => {
    if (error) { res.writeHead(404); res.end('Not found'); return; }
    const extension = path.extname(filePath).toLowerCase();
    const headers = {
      'Content-Type': MIME_TYPES[extension] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    };
    if (extension === '.html' || extension === '.js') headers['Cache-Control'] = 'no-store';
    res.writeHead(200, headers);
    res.end(content);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'POST' && url.pathname === '/api/chat') {
    handleChat(req, res);
    return;
  }
  if (url.pathname === '/api/chat' && req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({
      error: 'The chat endpoint only accepts POST requests.',
      guide: ['Open FixIt at the local address printed by npm start (usually http://127.0.0.1:4173).', 'Reload the page so it uses the matching FixIt server.', 'Send your question from the FixIt chat box; the chat endpoint expects a POST request.'],
    }));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/health') {
    sendJson(res, 200, { ready: Boolean(API_KEY), model: MODEL });
    return;
  }
  if (url.pathname === '/api/health' && req.method !== 'GET') {
    res.writeHead(405, { Allow: 'GET', 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: 'The health endpoint only accepts GET requests.' }));
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD, POST' });
    res.end('Method not allowed');
    return;
  }
  serveStatic(req, res, url.pathname);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`FixIt is running at http://127.0.0.1:${PORT}`);
  if (!API_KEY) console.log('AI is not configured. Add OPENAI_API_KEY to .env and restart the server.');
});
