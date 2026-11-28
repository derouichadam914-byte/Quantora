'use strict';
const AIS = [
  { id: 'chatgpt',  name: 'ChatGPT',  role: 'Planner',    mono: 'GP', color: 'var(--gpt)',      pitch: 1.0 },
  { id: 'gemini',   name: 'Gemini',   role: 'Researcher', mono: 'GM', color: 'var(--gemini)',   pitch: 1.3 },
  { id: 'claude',   name: 'Claude',   role: 'Reviewer',   mono: 'CL', color: 'var(--claude)',   pitch: 0.8 },
  { id: 'deepseek', name: 'DeepSeek', role: 'Engineer',   mono: 'DS', color: 'var(--deepseek)', pitch: 0.6 }
];
const ai = id => AIS.find(a => a.id === id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const ic = n => `<svg class="i"><use href="#${n}"/></svg>`;
const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* storage full or blocked */ } };
const lsDel = k => { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } };
const logoSrc = a => lsGet('qlogo_' + a.id) || a.id + '.png';
const mono = (a, cls = '') => `<span class="mono ${cls}" style="--c:${a.color}"><b>${a.mono}</b><img src="${logoSrc(a)}" alt="" onerror="this.remove()"></span>`;
const ICON = 'quantora-icon.png';

/* ---------- state ---------- */
let saved = null;
try { saved = JSON.parse(lsGet('q_state2') || 'null'); } catch (e) { saved = null; }
const newChatObj = () => ({ id: 'c' + Date.now() + Math.floor(Math.random() * 1000), name: 'New chat', auto: true, members: AIS.map(a => a.id), unread: false, msgs: [] });
const state = {
  cur: null, mode: 'council', task: false, call: false, rail: false, side: false, busy: false,
  avail: {}, models: {}, mock: false, voiceServer: false,
  speaking: null, thinking: {}, caption: '', secs: 0, timer: null, token: 0, callHist: [], aiMuted: {}, camOff: true,
  listening: false, finishRec: null, stop: null, armed: null,
  chats: (saved && saved.chats && saved.chats.length) ? saved.chats : [newChatObj()],
  tasks: (saved && saved.tasks) || [],
  log: (saved && saved.log) || []
};
state.cur = (saved && saved.cur && state.chats.some(c => c.id === saved.cur)) ? saved.cur : state.chats[0].id;
const chan = () => state.chats.find(c => c.id === state.cur) || state.chats[0];
const avail = id => !!state.avail[id];
function save() {
  const chats = state.chats.map(c => ({ ...c, msgs: c.msgs.filter(m => m.t !== 'run').slice(-200) }));
  lsSet('q_state2', JSON.stringify({ chats, cur: state.cur, tasks: state.tasks.slice(-50), log: state.log.slice(0, 40) }));
}

/* ---------- api ---------- */
async function api(path, body) {
  if (path === '/api/status') return QEngine.status();
  if (path === '/api/turn') return QEngine.turn(body);
  if (path === '/api/stt') return { text: await QEngine.stt(body.blob) };
  throw new Error('unknown call');
}
async function boot() {
  try {
    const st = await api('/api/status');
    state.models = st.models; state.mock = st.mock; state.voiceServer = !!(st.voice && st.voice.openai);
    state.avail = {}; Object.keys(st.models).forEach(id => state.avail[id] = st.models[id].configured);
    render();
    if (!connected() && !lsGet('q_seen_keys')) { lsSet('q_seen_keys', '1'); openSettings(); }
  } catch (e) { render(); }
}

/* ---------- rendering ---------- */
const connected = () => AIS.filter(a => avail(a.id)).length;
function renderRail() {
  $('chlist').innerHTML = state.chats.slice().reverse().map(c => `<div class="chat ${c.id === state.cur && !state.call ? 'on' : ''}" data-ch="${c.id}" role="button" tabindex="0"><span class="t" dir="auto">${esc(c.name)}</span>${c.unread ? '<span class="dot"></span>' : ''}<button class="x" data-del="${c.id}" aria-label="Delete chat">${state.armed === c.id ? '<span style="font-size:11px;color:var(--bad)">Delete?</span>' : ic('close')}</button></div>`).join('');
  $('callsub').textContent = state.call ? 'In call · tap to open' : 'Voice call';
  $('joincall').classList.toggle('on', state.call);
  document.querySelectorAll('[data-ch]').forEach(b => {
    const open = () => { state.cur = b.dataset.ch; chan().unread = false; if (state.call) endCall(); state.rail = false; save(); render(); };
    b.onclick = e => { if (e.target.closest('[data-del]')) return; open(); };
    b.onkeydown = e => { if (e.key === 'Enter') open(); };
  });
  document.querySelectorAll('[data-del]').forEach(b => b.onclick = e => {
    e.stopPropagation(); const id = b.dataset.del;
    if (state.armed !== id) { state.armed = id; renderRail(); setTimeout(() => { if (state.armed === id) { state.armed = null; renderRail(); } }, 2500); return; }
    state.armed = null; state.chats = state.chats.filter(c => c.id !== id);
    if (!state.chats.length) state.chats.push(newChatObj());
    if (state.cur === id) state.cur = state.chats[state.chats.length - 1].id;
    save(); render();
  });
}
function msgHTML(m) {
  if (m.t === 'sys') return `<div class="sys">${esc(m.text)}</div>`;
  if (m.t === 'user') return `<div class="um"><div class="b" dir="auto">${esc(m.text)}</div></div>`;
  if (m.t === 'ai') { const a = ai(m.id); return `<div class="am"><div class="h">${mono(a, 'sm')}${a.name}<span class="badge">${a.role}</span><span>${m.time || ''}</span></div><div class="text" dir="auto">${esc(m.text)}</div></div>`; }
  if (m.t === 'run') return `<div class="run">${esc(m.label)} ${m.steps.map(s => `<span class="step ${s.s}">${esc(s.n)}</span>`).join('')}</div>`;
  if (m.t === 'council') {
    const takes = Object.keys(m.takes || {}).map(id => { const a = ai(id); return `<div class="take">${mono(a, 'sm')}<div><b>${a.name}</b> <span class="badge">${a.role}</span><div class="text" dir="auto">${esc(m.takes[id])}</div></div></div>`; }).join('');
    return `<div class="am"><div class="h"><img src="${ICON}" alt="" style="width:22px;height:22px;object-fit:contain">Quantora Council<span class="stack">${m.who.map(i => mono(ai(i), 'sm')).join('')}</span><span>${m.time || ''}</span></div><div class="text" dir="auto">${esc(m.text)}</div>${takes ? `<details><summary>View the debate (${Object.keys(m.takes).length} models)</summary>${takes}</details>` : ''}</div>`;
  }
  return '';
}
const SUGGEST = ['Plan a product launch', 'Compare two ideas for me', 'Review my plan for risks', 'شنو نبدا اليوم؟'];
function hello() {
  const h = new Date().getHours();
  const g = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  return `<div class="hello"><img src="${ICON}" alt=""><h1>${g}</h1><p>${connected() ? 'Ask your AI team anything. They discuss, then answer together.' : 'No model is connected yet. Add an API key on the server, then reload.'}</p><div class="sugs">${SUGGEST.map(s => `<button data-sug="${esc(s)}">${esc(s)}</button>`).join('')}</div></div>`;
}
function renderMain() {
  if (state.call) { renderCall(); return; }
  const c = chan();
  const pending = state.tasks.filter(t => t.status === 'awaiting').length;
  const has = c.msgs.some(m => m.t !== 'sys');
  $('main').innerHTML = `<header class="top"><button class="icon-btn" id="railbtn" aria-label="Open menu">${ic('menu')}</button><div class="title" dir="auto">${esc(c.name)}</div><div class="seg" role="group" aria-label="Answer mode"><button data-mode="council" class="${state.mode === 'council' ? 'on' : ''}">Council</button><button data-mode="single" class="${state.mode === 'single' ? 'on' : ''}">Single</button></div><button class="btn ghost" id="tasksbtn">${ic('list')}Tasks${pending ? ` <span class="count">${pending}</span>` : ''}</button></header>
 <div class="thread" id="thread"><div class="col">${has ? c.msgs.map(msgHTML).join('') : hello()}</div></div>
 <div class="composer"><div class="col"><div class="box"><textarea id="composer" rows="1" placeholder="Ask, discuss or give an order. Use @Claude to ask one model." aria-label="Message"></textarea><div class="tools">${AIS.map(a => { const on = c.members.includes(a.id), off = !avail(a.id); return `<button class="mchip ${on && !off ? 'on' : ''}" style="--c:${a.color}" data-m="${a.id}" ${off ? 'disabled title="No API key"' : ''} aria-pressed="${on}">${mono(a, 'sm')}<span class="n">${a.name}</span></button>`; }).join('')}<button class="tchip ${state.task ? 'on' : ''}" id="taskchip" aria-pressed="${state.task}">${ic('list')}<span class="n">Task</span></button><span class="grow"></span><button class="round" id="callbtn" aria-label="Voice call">${ic('phone')}</button><button class="round send" id="sendbtn" aria-label="Send">${ic('send')}</button></div></div><div class="fine">Answers come from the models you select. They can make mistakes.</div></div></div>`;
  const th = $('thread'); th.scrollTop = th.scrollHeight;
  document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => { state.mode = b.dataset.mode; renderMain(); });
  document.querySelectorAll('[data-m]').forEach(b => b.onclick = () => {
    const id = b.dataset.m, i = c.members.indexOf(id);
    if (i >= 0) { if (c.members.length > 1) c.members.splice(i, 1); } else c.members.push(id);
    save(); renderMain();
  });
  document.querySelectorAll('[data-sug]').forEach(b => b.onclick = () => { const t = $('composer'); t.value = b.dataset.sug; t.focus(); });
  $('tasksbtn').onclick = () => { state.side = true; syncDrawers(); };
  $('taskchip').onclick = () => { state.task = !state.task; renderMain(); };
  $('callbtn').onclick = startCall; $('sendbtn').onclick = send;
  const ta = $('composer'); ta.oninput = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 180) + 'px'; };
  ta.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
  bindDrawers();
}
const TASK_LABEL = { awaiting: 'Needs approval', running: 'Running', done: 'Done', rejected: 'Rejected', failed: 'Failed' };
function renderSide() {
  const t = state.tasks.slice().reverse().map(k => `<div class="card"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><h3 dir="auto">${esc(k.title)}</h3><span class="pill ${k.status === 'failed' ? 'rejected' : k.status}">${TASK_LABEL[k.status]}</span></div><div class="hint">${esc(k.detail)}</div>${k.status === 'awaiting' ? `<div class="acts"><button class="btn good" data-ok="${k.id}">Approve</button><button class="btn bad" data-no="${k.id}">Reject</button></div>` : ''}${k.result ? `<details><summary>View result</summary><div class="result" dir="auto">${esc(k.result)}</div></details>` : ''}</div>`).join('') || '<div class="empty">No tasks yet. Turn on "Task" under the message box and send a request. It will wait here for your approval.</div>';
  const l = state.log.slice(0, 12).map(x => `<li><time>${x.time}</time><span>${esc(x.text)}</span></li>`).join('');
  $('side').innerHTML = `<h2>Tasks <button class="icon-btn" style="display:flex" id="closeside" aria-label="Close">${ic('close')}</button></h2>${t}<h2 style="margin-top:20px">Activity</h2><ul class="log">${l || '<li><span>Nothing yet</span></li>'}</ul>`;
  $('closeside').onclick = () => { state.side = false; syncDrawers(); };
  document.querySelectorAll('[data-ok]').forEach(b => b.onclick = () => decide(+b.dataset.ok, true));
  document.querySelectorAll('[data-no]').forEach(b => b.onclick = () => decide(+b.dataset.no, false));
}
function bindDrawers() { const rb = $('railbtn'); if (rb) rb.onclick = () => { state.rail = true; syncDrawers(); }; }
function syncDrawers() { $('app').classList.toggle('show-rail', state.rail); $('app').classList.toggle('show-side', state.side); }
$('scrim').onclick = () => { state.rail = state.side = false; syncDrawers(); };
$('closerail').onclick = () => { state.rail = false; syncDrawers(); };
function render() { renderRail(); renderMain(); renderSide(); syncDrawers(); }
const addLog = t => { state.log.unshift({ time: now(), text: t }); renderSide(); save(); };

/* ---------- chat ---------- */
function pickTargets(text, c) {
  const m = text.match(/@(chatgpt|gemini|claude|deepseek)/i);
  if (m) return [m[1].toLowerCase()];
  let t = c.members.slice();
  if (state.mode === 'single') t = t.slice(0, 1);
  return t;
}
function histFor(c) {
  return c.msgs.filter(m => m.t === 'user' || m.t === 'council' || m.t === 'ai').slice(-15, -1)
    .map(m => ({ role: m.t === 'user' ? 'user' : 'assistant', content: m.t === 'user' ? m.text : (m.t === 'ai' ? ai(m.id).name : 'Council') + ': ' + m.text }));
}
async function send() {
  const ta = $('composer'); const text = ta.value.trim();
  if (!text || state.busy) return;
  const c = chan();
  c.msgs.push({ t: 'user', time: now(), text }); ta.value = '';
  if (c.auto) { c.name = text.length > 34 ? text.slice(0, 32) + '…' : text; c.auto = false; }
  const wanted = pickTargets(text, c);
  const targets = wanted.filter(avail);
  const missing = wanted.filter(id => !avail(id));
  if (missing.length) c.msgs.push({ t: 'sys', text: missing.map(id => ai(id).name).join(', ') + ' has no API key yet' });
  if (!targets.length) { c.msgs.push({ t: 'sys', text: 'No model available here. Add an API key on the server.' }); save(); render(); return; }
  state.busy = true;
  const asTask = state.task;
  const names = asTask ? ['Route', 'Debate', 'Synthesize', 'Wait for approval'] : ['Route', 'Debate', 'Synthesize'];
  const run = { t: 'run', label: targets.length > 1 ? 'Council of ' + targets.length + ' models' : 'Routed to ' + ai(targets[0]).name, steps: names.map(n => ({ n, s: '' })) };
  c.msgs.push(run); addLog('Routed request to ' + targets.length + ' model' + (targets.length > 1 ? 's' : ''));
  const step = i => { run.steps.forEach((s, j) => s.s = j < i ? 'done' : j === i ? 'active' : ''); if (state.cur === c.id && !state.call) renderMain(); };
  renderRail(); step(0); await sleep(300); step(1);
  let out = null, err = null;
  try { out = await api('/api/turn', { kind: 'chat', targets, text, history: histFor(c) }); } catch (e) { err = e; }
  c.msgs.splice(c.msgs.indexOf(run), 1);
  if (err) { if (err.code !== 'auth') c.msgs.push({ t: 'sys', text: 'Request failed: ' + err.message }); }
  else {
    Object.keys(out.errors || {}).forEach(k => { const id = k.replace('_synth', ''); if (ai(id)) c.msgs.push({ t: 'sys', text: ai(id).name + (k.endsWith('_synth') ? ' could not merge the answers: ' : ' could not answer: ') + out.errors[k] }); });
    if (targets.length === 1) c.msgs.push({ t: 'ai', id: targets[0], time: now(), text: out.answer });
    else c.msgs.push({ t: 'council', who: Object.keys(out.takes || {}), time: now(), text: out.answer, takes: out.takes || {} });
    addLog('Answered in "' + c.name + '"');
    if (asTask) {
      state.task = false;
      state.tasks.push({ id: Date.now(), title: text.length > 38 ? text.slice(0, 35) + '…' : text, chat: c.id, ctx: text, status: 'awaiting', detail: 'Waiting for your approval' });
      c.msgs.push({ t: 'sys', text: 'Task created. Approve it from the Tasks panel' });
      addLog('Task waiting for approval');
    }
  }
  state.busy = false; save();
  if (state.cur === c.id && !state.call) renderMain(); else { c.unread = true; renderRail(); }
  renderSide();
}
async function decide(id, ok) {
  const k = state.tasks.find(t => t.id === id); if (!k) return;
  const c = state.chats.find(x => x.id === k.chat) || chan();
  if (!ok) { k.status = 'rejected'; k.detail = 'Rejected by you'; addLog('Task rejected'); }
  else {
    const who = ['deepseek', 'claude', 'chatgpt', 'gemini'].find(avail);
    k.status = 'running'; k.detail = who ? ai(who).name + ' is working on it' : 'No model available'; renderSide();
    try {
      const r = await api('/api/turn', { kind: 'task', targets: [who], text: 'Approved task: ' + k.ctx, history: histFor(c) });
      k.status = 'done'; k.detail = 'Done by ' + ai(who).name; k.result = r.answer;
      c.msgs.push({ t: 'sys', text: 'Task done: "' + k.title + '". Open the result in the Tasks panel' }); addLog('Task completed');
    } catch (e) { k.status = 'failed'; k.detail = e.message; addLog('Task failed'); }
  }
  save(); renderSide(); if (state.cur === c.id && !state.call) renderMain();
}
$('newchat').onclick = () => {
  const cur = chan();
  if (!cur.msgs.some(m => m.t !== 'sys')) { state.rail = false; if (state.call) endCall(); render(); return; }
  const c = newChatObj(); state.chats.push(c); state.cur = c.id; state.rail = false;
  if (state.call) endCall(); save(); render();
};

/* ---------- call (voice) ---------- */
$('joincall').onclick = () => state.call ? (state.rail = false, render()) : startCall();
const clock = () => String(Math.floor(state.secs / 60)).padStart(2, '0') + ':' + String(state.secs % 60).padStart(2, '0');
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
function startCall() {
  state.call = true; state.secs = 0; state.caption = ''; state.speaking = null; state.thinking = {}; state.callHist = [];
  clearInterval(state.timer); state.timer = setInterval(() => { state.secs++; const e = $('clock'); if (e) e.textContent = clock(); }, 1000);
  state.rail = false; render(); addLog('Call started');
}
function stopSpeaking() {
  state.token++;
  if (state.stop) { try { state.stop(); } catch (e) { /* ignore */ } state.stop = null; }
  try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) { /* ignore */ }
  state.speaking = null;
}
function endCall() {
  stopSpeaking(); if (state.finishRec) { try { state.finishRec(); } catch (e) { /* ignore */ } }
  state.call = false; state.listening = false; clearInterval(state.timer); state.thinking = {}; render(); addLog('Call ended');
}
function tile(a) {
  const off = !avail(a.id), sp = state.speaking === a.id, th = state.thinking[a.id], mu = state.aiMuted[a.id] || off;
  const status = sp ? '<div class="wave"><i></i><i></i><i></i><i></i></div>' : th ? '<div class="spin" aria-label="thinking"></div>' : '<div style="height:18px"></div>';
  return `<div class="tile ${sp ? 'speaking' : ''}" style="--c:${a.color};${off ? 'opacity:.55' : ''}">${mono(a, 'lg')}${status}<div class="nm">${a.name}<small>${off ? 'no API key' : a.role}</small></div><div class="ic ${mu ? 'bad' : ''}"><button data-mute="${a.id}" ${off ? 'disabled' : ''} aria-label="${mu ? 'Unmute' : 'Mute'} ${a.name}">${ic(mu ? 'micoff' : 'mic')}</button></div></div>`;
}
function renderCall() {
  const prev = $('sayin'), val = prev ? prev.value : '', had = prev && document.activeElement === prev;
  const how = state.voiceServer ? 'Tap the mic and talk. Natural voices.' : (SR ? 'Tap the mic and talk. Browser voices (add an OpenAI key for natural ones).' : 'Type below. This browser has no voice input.');
  $('main').innerHTML = `<div class="call"><div class="call-top"><button class="icon-btn" id="railbtn" aria-label="Open menu">${ic('menu')}</button><h1>Voice call</h1><span class="live">LIVE</span><span class="hint" id="clock">${clock()}</span></div>
 <div class="grid"><div class="tile you ${state.listening ? 'listening' : ''}"><span class="mono lg" style="--c:var(--accent2)">Y</span>${state.listening ? '<div class="wave" style="--c:var(--bad)"><i></i><i></i><i></i><i></i></div>' : '<div style="height:18px"></div>'}<div class="nm">You (CEO)${state.listening ? '<small>listening…</small>' : ''}</div></div>${AIS.map(tile).join('')}</div>
 <div class="caption" id="cap">${state.caption || how}</div>
 <div class="say"><input id="sayin" type="text" placeholder="Or type to the team…" aria-label="Type to the team"><button class="btn" id="saybtn">${ic('send')}</button></div>
 <div class="dock"><button class="rnd" id="camb" aria-label="Camera">${ic(state.camOff ? 'videooff' : 'video')}</button><button class="rnd talk ${state.listening ? 'rec' : ''}" id="talkb" aria-label="${state.listening ? 'Stop talking' : 'Talk'}">${ic('mic')}</button><button class="rnd end" id="endb" aria-label="Leave call">${ic('hangup')}</button></div></div>`;
  const si = $('sayin'); si.value = val; if (had) si.focus();
  $('camb').onclick = () => { state.camOff = !state.camOff; renderCall(); };
  $('talkb').onclick = toggleTalk;
  $('endb').onclick = endCall;
  $('saybtn').onclick = () => { const t = si.value.trim(); if (t) { si.value = ''; callTurn(t); } };
  si.onkeydown = e => { if (e.key === 'Enter') $('saybtn').click(); };
  document.querySelectorAll('[data-mute]').forEach(b => b.onclick = () => { state.aiMuted[b.dataset.mute] = !state.aiMuted[b.dataset.mute]; renderCall(); });
  bindDrawers();
}
const setCap = html => { state.caption = html; const e = $('cap'); if (e) e.innerHTML = html; };
const blobToB64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = () => rej(new Error('read failed')); r.readAsDataURL(blob); });

function toggleTalk() {
  if (state.listening) { if (state.finishRec) state.finishRec(); return; }
  stopSpeaking();
  if (state.voiceServer && navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder) return serverRecord();
  if (SR) return browserRecognize();
  setCap('This browser has no voice input. Type below instead.');
}
async function serverRecord() {
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) { setCap('Microphone blocked. Allow it in the browser (it needs https or localhost).'); return; }
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(t => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || '';
  const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined); const chunks = [];
  mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  const Ctx = window.AudioContext || window.webkitAudioContext; let ctx = null, iv = null, spoke = false, done = false;
  const finish = () => { if (done) return; done = true; clearInterval(iv); try { mr.stop(); } catch (e) { /* ignore */ } };
  if (Ctx) { // stop by itself after a pause in speech
    ctx = new Ctx(); if (ctx.state === 'suspended') ctx.resume().catch(() => {}); const an = ctx.createAnalyser(); an.fftSize = 1024; ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize); let last = Date.now(); const t0 = last;
    iv = setInterval(() => {
      an.getByteTimeDomainData(buf); let s = 0; for (const v of buf) { const d = (v - 128) / 128; s += d * d; }
      const t = Date.now(); if (Math.sqrt(s / buf.length) > 0.02) { spoke = true; last = t; }
      if ((spoke && t - last > 1400) || t - t0 > 25000) finish();
    }, 100);
  } else spoke = true;
  state.finishRec = finish; state.listening = true; renderCall(); setCap('Listening…');
  mr.onstop = async () => {
    stream.getTracks().forEach(t => t.stop()); if (ctx) ctx.close().catch(() => {});
    state.listening = false; state.finishRec = null;
    const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
    if (!state.call) return;
    if (blob.size < 1500) { renderCall(); setCap('I did not hear anything. Tap the mic and try again.'); return; }
    renderCall(); setCap('Transcribing…');
    try {
      const r = await api('/api/stt', { blob });
      const text = (r.text || '').trim();
      if (!text) { setCap('I could not understand. Try again.'); return; }
      callTurn(text);
    } catch (e) { setCap('Speech-to-text failed: ' + esc(e.message)); }
  };
  mr.start();
}
function browserRecognize() {
  const rec = new SR(); rec.lang = lsGet('q_lang') || 'ar-MA'; rec.interimResults = false; rec.maxAlternatives = 1;
  let got = false;
  rec.onresult = e => { got = true; const t = e.results[0][0].transcript; callTurn(t); };
  rec.onerror = e => { state.listening = false; state.finishRec = null; if (state.call) { renderCall(); setCap('Voice input error: ' + esc(e.error || 'unknown') + '. Type below if it keeps failing.'); } };
  rec.onend = () => { state.listening = false; state.finishRec = null; if (state.call) { renderCall(); if (!got) setCap('I did not catch that. Tap the mic and try again.'); } };
  state.finishRec = () => rec.stop(); state.listening = true; renderCall(); setCap('Listening…');
  try { rec.start(); } catch (e) { state.listening = false; renderCall(); }
}

function browserSpeak(a, text) {
  return new Promise(res => {
    let finished = false; const end = () => { if (!finished) { finished = true; clearTimeout(tm); res(); } };
    const tm = setTimeout(end, Math.min(15000, 2500 + text.length * 80));
    state.stop = end;
    try {
      if (!('speechSynthesis' in window)) return;
      const u = new SpeechSynthesisUtterance(text);
      u.lang = /[؀-ۿ]/.test(text) ? 'ar-SA' : (lsGet('q_lang') || 'en-US').startsWith('fr') ? 'fr-FR' : 'en-US';
      u.pitch = a.pitch; u.onend = end; u.onerror = end;
      window.speechSynthesis.speak(u);
    } catch (e) { end(); }
  });
}
async function playLine(a, text) {
  if (state.voiceServer) {
    try {
      const url = URL.createObjectURL(await QEngine.tts(text, a.id));
      await new Promise(res => {
        const au = new Audio(url);
        const end = () => { try { au.pause(); } catch (e) { /* ignore */ } URL.revokeObjectURL(url); res(); };
        au.onended = end; au.onerror = end; state.stop = end;
        au.play().catch(end);
      });
      return;
    } catch (e) { /* server voice failed: use the browser voice */ }
  }
  await browserSpeak(a, text);
}
async function callTurn(text) {
  stopSpeaking(); const my = ++state.token;
  setCap('<b>You:</b> ' + esc(text));
  const live = AIS.filter(a => avail(a.id) && !state.aiMuted[a.id]);
  if (!live.length) { setCap('No model is available. Unmute one or add an API key.'); return; }
  const order = live.slice().sort(() => Math.random() - .5).slice(0, 3);
  order.forEach(a => state.thinking[a.id] = true); renderCall(); setCap('<b>You:</b> ' + esc(text));
  let lines = {}, errors = {};
  try { const r = await api('/api/turn', { kind: 'call', targets: order.map(a => a.id), text, history: state.callHist.slice(-8) }); lines = r.lines || {}; errors = r.errors || {}; }
  catch (e) { order.forEach(a => state.thinking[a.id] = false); if (state.call) { renderCall(); setCap('Call request failed: ' + esc(e.message)); } return; }
  state.callHist.push({ role: 'user', content: text });
  for (const a of order) {
    if (my !== state.token || !state.call) return;
    state.thinking[a.id] = false;
    if (!lines[a.id]) { if (errors[a.id]) setCap('<b>' + a.name + ':</b> <span class="nokey">' + esc(errors[a.id]) + '</span>'); renderCall(); continue; }
    const line = String(lines[a.id]);
    state.callHist.push({ role: 'assistant', content: a.name + ': ' + line });
    state.speaking = a.id; renderCall(); setCap('<b>' + a.name + ':</b> ' + esc(line));
    await playLine(a, line);
    if (my !== state.token || !state.call) return;
    state.speaking = null;
  }
  Object.keys(state.thinking).forEach(k => state.thinking[k] = false); state.speaking = null;
  if (state.call) renderCall();
  addLog('Call turn finished');
}

/* ---------- settings ---------- */
function resizeLogo(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('read failed'));
    fr.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('not an image'));
      img.onload = () => {
        const s = 160, cv = document.createElement('canvas'); cv.width = cv.height = s;
        const k = Math.min(s / img.width, s / img.height), w = img.width * k, h = img.height * k;
        cv.getContext('2d').drawImage(img, (s - w) / 2, (s - h) / 2, w, h);
        resolve(cv.toDataURL('image/png'));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}
function openSettings() {
  const m = $('modal'); m.hidden = false;
  const rows = AIS.map(a => {
    const info = state.models[a.id] || {};
    return `<div class="mrow">${mono(a, 'lg')}<div class="grow"><b>${a.name}</b> <span class="badge">${a.role}</span><div class="hint">${avail(a.id) ? 'Connected' + (info.model ? ' · ' + esc(info.model) : '') : '<span class="nokey">Paste an API key below</span>'}</div><input class="keyin" type="password" data-key="${a.id}" placeholder="${a.name} API key" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="${a.name} API key" value="${esc(QEngine.keyOf(a.id))}"><input class="keyin" type="text" data-model="${a.id}" placeholder="Model: ${esc(QEngine.defaults(a.id))}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="${a.name} model name" value="${esc(lsGet('qmodel_' + a.id) || '')}"></div><label class="btn ghost" style="cursor:pointer">Logo<input type="file" accept="image/*" data-logo="${a.id}" hidden></label><button class="btn ghost" data-reset="${a.id}" aria-label="Reset ${a.name} logo">Reset</button></div>`;
  }).join('');
  const lang = lsGet('q_lang') || 'ar-MA';
  m.innerHTML = `<div class="dlg" role="dialog" aria-label="Settings"><h2>Settings</h2><div class="hint" style="margin-bottom:6px">Logos are saved in this browser. Your API keys are saved only in this browser (never uploaded anywhere except to each AI company when you send a message).</div>${rows}<div class="mrow"><div class="grow"><b>Voice</b><div class="hint">${state.voiceServer ? 'Natural voices through OpenAI (a different voice per model).' : 'Browser voices. Add an OpenAI key (ChatGPT) for natural voices.'}</div></div><label class="hint">Browser voice language <select id="langsel"><option value="ar-MA">Arabic (Morocco)</option><option value="ar-SA">Arabic (Saudi)</option><option value="en-US">English</option><option value="fr-FR">French</option></select></label></div><div class="mrow"><div class="grow hint">History is stored in this browser only.</div><button class="btn bad" id="clearh">Clear history</button><button class="btn ghost" id="clearkeys">Remove keys</button></div><div class="acts" style="justify-content:flex-end"><button class="btn" id="closeset">Done</button></div></div>`;
  $('langsel').value = lang; $('langsel').onchange = e => lsSet('q_lang', e.target.value);
  m.querySelectorAll('[data-logo]').forEach(inp => inp.onchange = async () => { if (!inp.files[0]) return; try { lsSet('qlogo_' + inp.dataset.logo, await resizeLogo(inp.files[0])); } catch (e) { /* unreadable image: keep the old logo */ } openSettings(); render(); });
  m.querySelectorAll('[data-reset]').forEach(b => b.onclick = () => { lsDel('qlogo_' + b.dataset.reset); openSettings(); render(); });
  $('closeset').onclick = () => { m.hidden = true; };
  m.querySelectorAll('[data-key]').forEach(inp => inp.onchange = async () => { QEngine.setKey(inp.dataset.key, inp.value); await boot(); openSettings(); });
  m.querySelectorAll('[data-model]').forEach(inp => inp.onchange = async () => { QEngine.setModel(inp.dataset.model, inp.value); await boot(); openSettings(); });
  $('clearkeys').onclick = async () => { Object.keys(QEngine.MODELS).forEach(id => QEngine.setKey(id, '')); await boot(); openSettings(); };
  $('clearh').onclick = () => { lsDel('q_state2'); location.reload(); };
}
$('settingsbtn').onclick = openSettings;
$('modal').onclick = e => { if (e.target.id === 'modal') $('modal').hidden = true; };
document.addEventListener('keydown', e => { if (e.key === 'Escape') { $('modal').hidden = true; state.side = false; syncDrawers(); } });

boot();
