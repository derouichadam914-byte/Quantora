// Quantora server: no dependencies, Node 18+.
// Serves the web app and talks to ChatGPT, Gemini, Claude and DeepSeek with YOUR API keys.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---- .env loader (no dotenv needed) ----
try {
  const raw = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch (e) { /* no .env file: use real environment variables */ }

const PORT = Number(process.env.PORT) || 3000;
const PASSWORD = process.env.APP_PASSWORD || '';
const MOCK = process.env.MOCK === '1';
if (!PASSWORD) {
  console.error('\nSet APP_PASSWORD in .env first. It protects your API keys from strangers.\n');
  process.exit(1);
}

const MODELS = {
  chatgpt:  { name: 'ChatGPT',  role: 'Planner',    key: process.env.OPENAI_API_KEY,    model: process.env.OPENAI_MODEL    || 'gpt-5' },
  gemini:   { name: 'Gemini',   role: 'Researcher', key: process.env.GEMINI_API_KEY,    model: process.env.GEMINI_MODEL    || 'gemini-2.5-pro' },
  claude:   { name: 'Claude',   role: 'Reviewer',   key: process.env.ANTHROPIC_API_KEY, model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5' },
  deepseek: { name: 'DeepSeek', role: 'Engineer',   key: process.env.DEEPSEEK_API_KEY,  model: process.env.DEEPSEEK_MODEL  || 'deepseek-chat' }
};
const STT_MODEL = process.env.STT_MODEL || 'gpt-4o-mini-transcribe';
const TTS_MODEL = process.env.TTS_MODEL || 'gpt-4o-mini-tts';
const VOICES = { chatgpt: 'nova', gemini: 'shimmer', claude: 'onyx', deepseek: 'echo' };
const voiceOn = () => MOCK || !!MODELS.chatgpt.key;
const configured = id => MOCK || !!MODELS[id].key;

// ---- providers ----
const TIMEOUT_MS = 90000;
async function post(url, headers, body) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl.signal });
    const txt = await r.text();
    let j; try { j = JSON.parse(txt); } catch (e) { j = null; }
    if (!r.ok) {
      const msg = (j && (j.error && (j.error.message || j.error) || j.message)) || txt.slice(0, 200);
      throw new Error('HTTP ' + r.status + ': ' + (typeof msg === 'string' ? msg : JSON.stringify(msg)));
    }
    return j;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('timeout after ' + TIMEOUT_MS / 1000 + 's');
    throw e;
  } finally { clearTimeout(t); }
}

// messages: [{role:'user'|'assistant', content}] already normalized (starts with user, alternating)
const providers = {
  async chatgpt({ key, model, system, messages }) {
    const j = await post('https://api.openai.com/v1/chat/completions', { authorization: 'Bearer ' + key },
      { model, messages: [{ role: 'system', content: system }, ...messages] });
    return (j.choices?.[0]?.message?.content || '').trim();
  },
  async deepseek({ key, model, system, messages }) {
    const j = await post('https://api.deepseek.com/chat/completions', { authorization: 'Bearer ' + key },
      { model, messages: [{ role: 'system', content: system }, ...messages], max_tokens: 2048 });
    return (j.choices?.[0]?.message?.content || '').trim();
  },
  async gemini({ key, model, system, messages }) {
    const j = await post('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
      { 'x-goog-api-key': key },
      { systemInstruction: { parts: [{ text: system }] },
        contents: messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        generationConfig: { maxOutputTokens: 4096 } });
    return ((j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('')).trim();
  },
  async claude({ key, model, system, messages }) {
    const j = await post('https://api.anthropic.com/v1/messages', { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      { model, max_tokens: 2048, system, messages });
    return ((j.content || []).filter(b => b.type === 'text').map(b => b.text).join('')).trim();
  }
};

function normalize(history, text) {
  const out = [];
  const push = (role, content) => {
    content = String(content || '').trim(); if (!content) return;
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].content += '\n\n' + content;
    else out.push({ role, content });
  };
  (history || []).slice(-14).forEach(m => push(m.role === 'assistant' ? 'assistant' : 'user', m.content));
  push('user', text);
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

async function ask(id, system, history, text) {
  const m = MODELS[id];
  if (MOCK) { await new Promise(r => setTimeout(r, 250 + Math.random() * 300)); return '[mock ' + m.name + '] ' + text.slice(0, 60); }
  return providers[id]({ key: m.key, model: m.model, system, messages: normalize(history, text) });
}

// ---- prompts ----
const BASE = 'You are part of Quantora, a private AI workspace used only by its CEO. Talk WITH the CEO like a sharp colleague: discuss, give your honest opinion, push back when needed, and ask one clarifying question when the request is unclear. Do not just list steps. Reply in the language the CEO writes in; if they write Moroccan Darija, answer in Darija using Arabic script. Be concise.';
const ANGLE = {
  Planner: 'Your angle: structure, priorities and milestones.',
  Researcher: 'Your angle: facts, comparisons, unknowns and what to verify.',
  Reviewer: 'Your angle: risks, safety, cost and what needs the CEO\'s approval.',
  Engineer: 'Your angle: practical implementation, tools and concrete next steps.'
};
const sysSingle = id => `${BASE} You are ${MODELS[id].name}, role: ${MODELS[id].role}. ${ANGLE[MODELS[id].role]} Reply directly in at most 6 sentences.`;
const sysTake = id => `${BASE} You are ${MODELS[id].name}, role: ${MODELS[id].role}, one voice in a council. ${ANGLE[MODELS[id].role]} Give your view in 2-4 sentences. No preface.`;
const sysCall = id => `${BASE} You are ${MODELS[id].name} (${MODELS[id].role}) speaking aloud in a live team call. Answer in 1-2 short spoken sentences, max 25 words. No lists, no markdown.`;
const sysTask = id => `${BASE} You are ${MODELS[id].name} (${MODELS[id].role}). The CEO approved a task. Produce the concrete deliverable now (plan, draft, checklist or code), well organised and ready to use. Be complete but not long.`;
const SYNTH = `${BASE} You are the council's spokesperson. You receive the CEO's message and the views of several roles. Write ONE combined reply to the CEO: 2-6 sentences, conversational, keep the best points, mention a disagreement between roles only if it matters, and end with a question if a decision is needed. Do not name the roles unless useful.`;

function errMsg(e) { return String(e && e.message || e).slice(0, 240); }

async function turn(body) {
  const kind = body.kind || 'chat';
  const text = String(body.text || '').slice(0, 8000);
  const history = Array.isArray(body.history) ? body.history : [];
  const targets = (Array.isArray(body.targets) ? body.targets : []).filter(id => MODELS[id] && configured(id));
  if (!text) throw new Error('empty message');
  if (!targets.length) throw new Error('No selected model has an API key');

  if (kind === 'task') {
    const id = targets[0];
    return { answer: await ask(id, sysTask(id), history, text), by: id };
  }
  if (kind === 'call') {
    const lines = {}, errors = {};
    await Promise.all(targets.map(async id => {
      try { lines[id] = await ask(id, sysCall(id), history, text); } catch (e) { errors[id] = errMsg(e); }
    }));
    return { lines, errors };
  }
  if (targets.length === 1) {
    const id = targets[0];
    return { answer: await ask(id, sysSingle(id), history, text), by: id, takes: {}, errors: {} };
  }
  // council: round 1 in parallel, then one model writes the combined reply
  const takes = {}, errors = {};
  await Promise.all(targets.map(async id => {
    try { takes[id] = await ask(id, sysTake(id), history, text); } catch (e) { errors[id] = errMsg(e); }
  }));
  const got = Object.keys(takes);
  if (!got.length) throw new Error('All models failed: ' + Object.entries(errors).map(([k, v]) => MODELS[k].name + ': ' + v).join(' | '));
  const synth = got.includes('claude') ? 'claude' : got[0];
  const packed = 'CEO message:\n' + text + '\n\nViews:\n' + got.map(id => `- ${MODELS[id].name} (${MODELS[id].role}): ${takes[id]}`).join('\n');
  let answer;
  try { answer = await ask(synth, SYNTH, history, packed); }
  catch (e) { answer = takes[synth]; errors[synth + '_synth'] = errMsg(e); }
  return { answer, by: synth, takes, errors };
}


// ---- voice (uses the OpenAI key) ----
function silentWav() {
  const n = 3200, b = Buffer.alloc(44 + n);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40); b.fill(128, 44);
  return b;
}
async function transcribe(b64, mime) {
  if (MOCK) return 'mock transcription';
  const buf = Buffer.from(String(b64 || ''), 'base64');
  if (!buf.length) throw new Error('empty audio');
  const ext = /mp4|m4a|aac/.test(mime) ? 'mp4' : /ogg/.test(mime) ? 'ogg' : /wav/.test(mime) ? 'wav' : 'webm';
  const form = new FormData();
  form.append('file', new Blob([buf], { type: mime || 'audio/webm' }), 'speech.' + ext);
  form.append('model', STT_MODEL);
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 60000);
  try {
    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { authorization: 'Bearer ' + MODELS.chatgpt.key }, body: form, signal: ctl.signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('HTTP ' + r.status + ': ' + ((j.error && j.error.message) || 'transcription failed'));
    return String(j.text || '').trim();
  } finally { clearTimeout(t); }
}
async function speech(text, id) {
  if (MOCK) return { type: 'audio/wav', data: silentWav() };
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 60000);
  try {
    const r = await fetch('https://api.openai.com/v1/audio/speech', { method: 'POST', headers: { authorization: 'Bearer ' + MODELS.chatgpt.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: TTS_MODEL, voice: VOICES[id] || 'alloy', input: String(text).slice(0, 700), response_format: 'mp3' }), signal: ctl.signal });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error('HTTP ' + r.status + ': ' + ((j.error && j.error.message) || 'speech failed')); }
    return { type: 'audio/mpeg', data: Buffer.from(await r.arrayBuffer()) };
  } finally { clearTimeout(t); }
}

// ---- http ----
const STATIC = new Set(['index.html', 'app.js', 'quantora-logo.png', 'quantora-icon.png', 'chatgpt.png', 'gemini.png', 'claude.png', 'deepseek.png']);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon' };
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const okPass = p => crypto.timingSafeEqual(sha(p), sha(PASSWORD));
const hits = new Map();
function limited(ip, bucket, max, windowMs) {
  const k = bucket + ip, now = Date.now();
  const arr = (hits.get(k) || []).filter(t => now - t < windowMs);
  arr.push(now); hits.set(k, arr);
  return arr.length > max;
}
function send(res, code, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(b);
}
function readBody(req, limit = 400000) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > limit) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch (e) { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) {
      const pass = req.headers['x-app-password'] || '';
      if (!okPass(pass)) {
        if (limited(ip, 'bad', 10, 600000)) return send(res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
        return send(res, 401, { error: 'Wrong password' });
      }
      if (url.pathname === '/api/status' && req.method === 'GET') {
        const models = {};
        for (const id of Object.keys(MODELS)) models[id] = { name: MODELS[id].name, role: MODELS[id].role, configured: configured(id), model: MODELS[id].model };
        return send(res, 200, { models, mock: MOCK, voice: { openai: voiceOn() } });
      }
      if (url.pathname === '/api/turn' && req.method === 'POST') {
        if (limited(ip, 'turn', 60, 60000)) return send(res, 429, { error: 'Slow down: too many requests' });
        const body = await readBody(req);
        try { return send(res, 200, await turn(body)); }
        catch (e) { return send(res, 502, { error: errMsg(e) }); }
      }
      if (url.pathname === '/api/stt' && req.method === 'POST') {
        if (!voiceOn()) return send(res, 400, { error: 'Voice needs OPENAI_API_KEY on the server' });
        if (limited(ip, 'stt', 60, 60000)) return send(res, 429, { error: 'Slow down: too many requests' });
        const body = await readBody(req, 8000000);
        try { return send(res, 200, { text: await transcribe(body.audio, body.mime) }); }
        catch (e) { return send(res, 502, { error: errMsg(e) }); }
      }
      if (url.pathname === '/api/tts' && req.method === 'POST') {
        if (!voiceOn()) return send(res, 400, { error: 'Voice needs OPENAI_API_KEY on the server' });
        if (limited(ip, 'tts', 120, 60000)) return send(res, 429, { error: 'Slow down: too many requests' });
        const body = await readBody(req);
        try {
          const a = await speech(body.text || '', body.id);
          res.writeHead(200, { 'content-type': a.type, 'cache-control': 'no-store' }); return res.end(a.data);
        } catch (e) { return send(res, 502, { error: errMsg(e) }); }
      }
      return send(res, 404, { error: 'not found' });
    }
    // static files: flat folder, only these names are public (server.js and .env never are)
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    if (!STATIC.has(rel)) { res.writeHead(404); return res.end('Not found'); }
    fs.readFile(path.join(__dirname, rel), (err, data) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'content-type': TYPES[path.extname(rel).toLowerCase()] || 'application/octet-stream', 'cache-control': rel.endsWith('.html') || rel.endsWith('.js') ? 'no-store' : 'public, max-age=3600' });
      res.end(data);
    });
  } catch (e) { send(res, 400, { error: errMsg(e) }); }
});
server.listen(PORT, () => {
  console.log('Quantora is running on http://localhost:' + PORT + (MOCK ? '  (MOCK mode: fake model replies)' : ''));
  for (const id of Object.keys(MODELS)) console.log('  ' + MODELS[id].name.padEnd(9) + (configured(id) ? 'key found  (' + MODELS[id].model + ')' : 'no key'));
});
