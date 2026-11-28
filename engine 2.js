// Quantora engine (runs in the browser): talks to ChatGPT, Gemini, Claude and DeepSeek
// directly with YOUR API keys, which are stored only in this browser (localStorage).
(function () {
  const ls = {
    get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* blocked */ } },
    del: k => { try { localStorage.removeItem(k); } catch (e) { /* blocked */ } }
  };
  const MODELS = {
    chatgpt:  { name: 'ChatGPT',  role: 'Planner',    model: 'gpt-5' },
    gemini:   { name: 'Gemini',   role: 'Researcher', model: 'gemini-3.1-pro-preview' },
    claude:   { name: 'Claude',   role: 'Reviewer',   model: 'claude-sonnet-5-5' },
    deepseek: { name: 'DeepSeek', role: 'Engineer',   model: 'deepseek-chat' }
  };
  const STT_MODEL = 'gpt-4o-mini-transcribe', TTS_MODEL = 'gpt-4o-mini-tts';
  const VOICES = { chatgpt: 'nova', gemini: 'shimmer', claude: 'onyx', deepseek: 'echo' };
  const keyOf = id => (ls.get('qkey_' + id) || '').replace(/[^\x21-\x7e]/g, '');
  const modelOf = id => (ls.get('qmodel_' + id) || '').trim() || MODELS[id].model;
  const configured = id => !!keyOf(id);
  const voiceOn = () => !!keyOf('chatgpt');

  const TIMEOUT_MS = 90000;
  async function post(url, headers, body) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl.signal });
      const txt = await r.text();
      let j; try { j = JSON.parse(txt); } catch (e) { j = null; }
      if (!r.ok) {
        const msg = (j && ((j.error && (j.error.message || j.error)) || j.message)) || txt.slice(0, 200);
        throw new Error('HTTP ' + r.status + ': ' + (typeof msg === 'string' ? msg : JSON.stringify(msg)));
      }
      return j;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('timeout after ' + TIMEOUT_MS / 1000 + 's');
      if (e instanceof TypeError) throw new Error('network error (' + e.message + '). Check the API key has no extra characters, and try again');
      throw e;
    } finally { clearTimeout(t); }
  }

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
      const j = await post('https://api.anthropic.com/v1/messages',
        { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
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
  const ask = (id, system, history, text) => providers[id]({ key: keyOf(id), model: modelOf(id), system, messages: normalize(history, text) });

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
  const errMsg = e => String(e && e.message || e).slice(0, 240);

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

  async function stt(blob) {
    if (!voiceOn()) throw new Error('Voice needs an OpenAI key');
    const mime = blob.type || 'audio/webm';
    const ext = /mp4|m4a|aac/.test(mime) ? 'mp4' : /ogg/.test(mime) ? 'ogg' : /wav/.test(mime) ? 'wav' : 'webm';
    const form = new FormData();
    form.append('file', blob, 'speech.' + ext);
    form.append('model', STT_MODEL);
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 60000);
    try {
      const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { authorization: 'Bearer ' + keyOf('chatgpt') }, body: form, signal: ctl.signal });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error('HTTP ' + r.status + ': ' + ((j.error && j.error.message) || 'transcription failed'));
      return String(j.text || '').trim();
    } finally { clearTimeout(t); }
  }
  async function tts(text, id) {
    if (!voiceOn()) throw new Error('Voice needs an OpenAI key');
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 60000);
    try {
      const r = await fetch('https://api.openai.com/v1/audio/speech', { method: 'POST', headers: { authorization: 'Bearer ' + keyOf('chatgpt'), 'content-type': 'application/json' },
        body: JSON.stringify({ model: TTS_MODEL, voice: VOICES[id] || 'alloy', input: String(text).slice(0, 700), response_format: 'mp3' }), signal: ctl.signal });
      if (!r.ok) throw new Error('tts ' + r.status);
      return await r.blob();
    } finally { clearTimeout(t); }
  }
  function status() {
    const models = {};
    for (const id of Object.keys(MODELS)) models[id] = { name: MODELS[id].name, role: MODELS[id].role, configured: configured(id), model: modelOf(id) };
    return { models, mock: false, voice: { openai: voiceOn() } };
  }
  window.QEngine = { status, turn, stt, tts, MODELS, keyOf, setKey: (id, v) => v ? ls.set('qkey_' + id, v.replace(/[^\x21-\x7e]/g, '')) : ls.del('qkey_' + id), setModel: (id, v) => (v || '').trim() ? ls.set('qmodel_' + id, v.trim()) : ls.del('qmodel_' + id), modelOf, defaults: id => MODELS[id].model };
})();
