// LiveGFX — motore di grafiche live per OBS
// Server locale: file statici + WebSocket (stato in tempo reale) + API HTTP.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { createInitialState, applyAction, OPERATOR_ACTIONS, viewFor } = require('./lib/state');
const { phoneView } = require('./lib/lottery');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const STATE_FILE = path.join(DATA, 'state.json');
const UPLOADS = path.join(DATA, 'uploads');
const themes = require('./lib/themes').createThemes(DATA);
const CONFIG_FILE = path.join(ROOT, 'config.json');
const sessions = require('./lib/sessions').createSessions(DATA);

// ---------- Configurazione (porta + PIN) ----------
function randomPin() { return String(crypto.randomInt(0, 1e6)).padStart(6, '0'); }
function loadConfig() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { /* primo avvio */ }
  let changed = false;
  if (!cfg.port) { cfg.port = 3000; changed = true; }
  if (!cfg.adminPin) { cfg.adminPin = randomPin(); changed = true; }
  if (!cfg.operatorPin) { cfg.operatorPin = randomPin(); changed = true; }
  if (changed) fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
  return cfg;
}
const config = loadConfig();
const PORT = Number(process.env.PORT) || config.port;

// ---------- Stato persistente ----------
fs.mkdirSync(DATA, { recursive: true });
let state;
try {
  const init = createInitialState(), saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  // unione a un livello: i campi aggiunti nelle versioni nuove prendono il valore predefinito
  for (const k of Object.keys(saved)) {
    const d = init[k], v = saved[k];
    init[k] = d && v && typeof d === 'object' && typeof v === 'object' && !Array.isArray(d) && !Array.isArray(v) ? { ...d, ...v } : v;
  }
  state = init;
} catch { state = createInitialState(); }
// all'avvio l'elenco dei temi importati si rilegge dai file (data/themes/)
state = applyAction(state, { type: 'themes.sync', list: themes.list() }, Date.now());

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, STATE_FILE); // scrittura atomica: niente file corrotti se si chiude di colpo
  }, 300);
}

// ---------- OBS (regia a distanza) ----------
const { createObs } = require('./lib/obs');
const obs = createObs(DATA, () => broadcastObs());
let runningMacro = null;
function obsMessage() { return JSON.stringify({ t: 'obs', ...obs.status(), runningMacro }); }
function broadcastObs() {
  const msg = obsMessage();
  for (const c of wss.clients) if (c.readyState === 1 && c.role) c.send(msg);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function runMacro(id) {
  const m = state.macros.find((x) => x.id === id);
  if (!m) throw new Error('Tasto non trovato');
  if (runningMacro) throw new Error('Un\'altra macro è in corso');
  runningMacro = id; broadcastObs();
  try {
    for (const st of m.steps) {
      if (st.k === 'wait') { await sleep(st.s * 1000); continue; }
      if (st.k === 'gfx') { const r = dispatch(st.action, 'admin'); if (r && r.ok === false) throw new Error(`"${st.label || st.action.type}": ${r.error}`); continue; }
      if (st.k === 'scene') await obs.exec({ type: st.to === 'preview' ? 'obs.preview' : 'obs.program', scene: st.scene });
      else if (st.k === 'transition') await obs.exec({ type: 'obs.transition' });
      else if (st.k === 'mute') await obs.exec({ type: 'obs.mute', input: st.input, on: st.mode === 'toggle' ? undefined : st.mode === 'on' });
    }
  } finally { runningMacro = null; broadcastObs(); }
}
// I comandi OBS sono asincroni: restituiscono una Promise con { ok, error }
async function dispatchObs(action, role) {
  try {
    if (action.type === 'obs.config') {
      if (role !== 'admin') return { ok: false, error: 'Permesso negato' };
      obs.configure(action); return { ok: true };
    }
    if (!canDo(role, action.type)) return { ok: false, error: 'Permesso negato per ' + action.type };
    if (action.type === 'obs.macro') await runMacro(String(action.id || ''));
    else await obs.exec(action);
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
}

// ---------- Autenticazione ----------
// Dopo 5 PIN (o codici giudice) sbagliati dallo stesso indirizzo, blocco temporaneo:
// 30 s, poi il doppio a ogni nuovo blocco, fino a 15 minuti. Un PIN giusto azzera il conteggio.
const authFails = new Map();   // ip -> { n, until, blocks }
function clientIp(req) { return (req && req.socket && req.socket.remoteAddress) || '?'; }
function authBlocked(ip) {
  const f = authFails.get(ip);
  return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0;
}
function authResult(ip, ok) {
  if (ok) { authFails.delete(ip); return; }
  const f = authFails.get(ip) || { n: 0, until: 0, blocks: 0 };
  f.n++;
  if (f.n >= 5) { f.blocks++; f.n = 0; f.until = Date.now() + Math.min(15 * 60, 30 * 2 ** (f.blocks - 1)) * 1000; }
  authFails.set(ip, f);
  if (authFails.size > 5000) authFails.clear();
}
// Restituisce 'admin' | 'operator' | null, oppure { blocked: secondi }
function checkPin(pin, ip) {
  if (!pin) return null;
  const wait = authBlocked(ip);
  if (wait) return { blocked: wait };
  const role = String(pin) === String(config.adminPin) ? 'admin' : String(pin) === String(config.operatorPin) ? 'operator' : null;
  authResult(ip, !!role);
  return role;
}
function roleForPin(pin, ip) { const r = checkPin(pin, ip); return typeof r === 'string' ? r : null; }
function blockedMsg(r) { return r && r.blocked ? `Troppi tentativi: riprova tra ${r.blocked} s` : 'PIN errato'; }
// Codice personale di un giudice (6 caratteri) → giudice
function judgeForCode(code, ip) {
  const c = String(code || '').trim().toUpperCase();
  if (!c) return null;
  const wait = authBlocked(ip);
  if (wait) return { blocked: wait };
  const j = state.judges.list.find((x) => x.code === c);
  authResult(ip, !!j);
  return j || null;
}
function canDo(role, type) {
  if (role === 'admin') return true;
  if (role === 'operator') return OPERATOR_ACTIONS.has(type);
  return false;
}

// ---------- Esecuzione azioni ----------
function dispatch(action, role) {
  if (!action || typeof action.type !== 'string') return { ok: false, error: 'Azione non valida' };
  if (action.type === 'vote.cast') return { ok: false, error: 'Il voto passa solo dalla pagina di voto' };
  if (action.type === 'cover.logo') return { ok: false, error: 'Il logo si carica dal pannello' };
  if (action.type === 'themes.sync' || action.type === 'session.restore' || action.type === 'lot.join') return { ok: false, error: 'Azione interna' };
  if ((action.type === 'session.new' || action.type === 'state.reset') && canDo(role, action.type)) {
    // prima di azzerare, la sessione corrente finisce su disco (.json + .xlsx)
    try { saveSession(); } catch (e) { return { ok: false, error: 'Salvataggio della sessione non riuscito: ' + e.message }; }
  }
  if (action.type.startsWith('obs.')) return dispatchObs(action, role);
  if (action.type === 'theme.userDelete') {
    if (!canDo(role, action.type)) return { ok: false, error: 'Permesso negato' };
    themes.remove(String(action.id || ''));
    return applyAndBroadcast({ type: 'themes.sync', list: themes.list() }, false);
  }
  if (!canDo(role, action.type)) return { ok: false, error: 'Permesso negato per ' + action.type };
  if (action.type === 'subs.clear') { relaySubs({ tipo: 'svuota' }); return { ok: true, rev: state.rev }; }
  if (action.type === 'tunnel.start') { tunnel.start(); return { ok: true, rev: state.rev }; }
  if (action.type === 'tunnel.stop') { tunnel.stop(); return { ok: true, rev: state.rev }; }
  const r = applyAndBroadcast(action, false);
  // codice cambiato o giudice rimosso: il suo telefono riceverà 401 e tornerà alla schermata del codice
  if (r.ok && (action.type === 'judges.newCode' || action.type === 'judges.remove')) { judgeSeen.delete(action.id); broadcastJudgesOnline(); }
  return r;
}

function applyAndBroadcast(action, lazy) {
  const prevVoteId = state.vote && state.vote.id;
  try {
    state = applyAction(state, action, Date.now());
  } catch (e) {
    return { ok: false, error: e.message };
  }
  state.rev = (state.rev || 0) + 1;
  sessionDirty = true;
  if (state.vote.id !== prevVoteId) resetBallots(state.vote.id);
  if (action.type.startsWith('judges.')) broadcastJudgesOnline();   // nuova votazione: registro votanti azzerato
  scheduleSave();
  if (lazy) broadcastSoon(); else broadcast();
  return { ok: true, rev: state.rev };
}

// ---------- Registro dei votanti (un voto per telefono) ----------
// Ogni telefono riceve un cookie casuale alla prima visita della pagina di voto.
// Il registro sta in data/ballots.json, così sopravvive a un riavvio del server.
const BALLOTS_FILE = path.join(DATA, 'ballots.json');
let ballots = { voteId: null, voted: {} };
try { ballots = JSON.parse(fs.readFileSync(BALLOTS_FILE, 'utf8')); } catch { /* primo avvio */ }
if (ballots.voteId !== state.vote.id) ballots = { voteId: state.vote.id, voted: {} };
let ballotsTimer = null;
function saveBallots() {
  clearTimeout(ballotsTimer);
  ballotsTimer = setTimeout(() => {
    const tmp = BALLOTS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(ballots));
    fs.renameSync(tmp, BALLOTS_FILE);
  }, 300);
}
function resetBallots(voteId) { ballots = { voteId, voted: {} }; saveBallots(); }

function voterToken(req) {
  const m = /(?:^|;\s*)lgv=([a-f0-9]{32})/.exec(req.headers.cookie || '');
  return m ? m[1] : null;
}
// Impronta del cookie: il server non conserva il cookie vero nello stato
const tokHash = (token) => (token ? crypto.createHash('sha256').update('lgv:' + token).digest('hex').slice(0, 24) : '');
function publicVote(token) {
  const v = state.vote;
  const showResults = v.revealed;
  return {
    lot: phoneView(state, tokHash(token), Date.now()),
    id: v.id, question: v.question, open: v.open, mode: v.mode, full: v.voters >= v.maxVoters,
    options: v.options.map((o) => ({ id: o.id, text: o.text, color: o.color, ...(showResults ? { count: o.count } : {}) })),
    revealed: v.revealed, myVote: token ? ballots.voted[token] || null : null,
  };
}

// ---------- Sottotitoli: il programma Python manda le parole qui ----------
let subsLastSeen = 0, subsConnected = false;
function relaySubs(ev) {
  const msg = JSON.stringify({ t: 'subs', ev });
  for (const c of wss.clients) if (c.readyState === 1) c.send(msg);
}
function isLocal(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

// ---------- HTTP ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.webm': 'video/webm', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8', '.ico': 'image/x-icon', '.webp': 'image/webp', '.jpeg': 'image/jpeg',
};

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req, max = 1e6) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > max) { reject(new Error('troppo grande')); req.destroy(); } });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = decodeURIComponent(url.pathname);

  // API: stato (sola lettura)
  if (p === '/api/state') {
    const role = req.headers['x-pin'] ? roleForPin(req.headers['x-pin'], clientIp(req)) : null;
    return sendJson(res, 200, { state: viewFor(state, role), serverNow: Date.now() });
  }

  // API: comando. Utile per ESP32, Stream Deck, script, giochi esterni.
  //   POST /api/action   body: {"pin":"123456","type":"lb.score","id":"...","delta":1}
  //   GET  /api/action?pin=123456&type=all.hide   (comodo per pulsanti fisici)
  if (p === '/api/action') {
    let action;
    if (req.method === 'POST') {
      try { action = JSON.parse(await readBody(req) || '{}'); } catch { return sendJson(res, 400, { ok: false, error: 'JSON non valido' }); }
    } else {
      action = Object.fromEntries(url.searchParams);
      for (const k of ['delta', 'score', 'value', 'duration', 'speed']) if (k in action) action[k] = Number(action[k]);
      // Il PIN nell'indirizzo finisce nella cronologia e nei log: accettato solo se attivato in config.json
      if (action.pin && !config.allowPinInUrl) return sendJson(res, 401, { ok: false, error: 'PIN nell\'indirizzo disattivato: usa l\'header X-Pin (oppure "allowPinInUrl": true in config.json)' });
    }
    const auth = checkPin(action.pin || req.headers['x-pin'], clientIp(req));
    delete action.pin;
    if (typeof auth !== 'string') return sendJson(res, auth && auth.blocked ? 429 : 401, { ok: false, error: blockedMsg(auth) });
    const role = auth;
    Promise.resolve(dispatch(action, role)).then((r) => sendJson(res, r.ok ? 200 : 400, r));
    return;
  }

  // Indirizzi utili per il pannello
  if (p === '/api/info') {
    return sendJson(res, 200, { port: PORT, addresses: lanAddresses(), subsConnected, tunnel: tunnel.info() });
  }

  // ---- Televoto: pagina pubblica (niente PIN) ----
  if (await handleVote(req, res, p, false)) return;

  // ---- Temi importati ----
  if (p === '/themes/user.css') {
    res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(themes.bundleCss());
  }
  const mExp = /^\/api\/themes\/([a-z0-9-]{2,30})\.json$/.exec(p);
  if (mExp && req.method === 'GET') {
    const t = themes.exportJson(mExp[1]);
    if (!t) return sendJson(res, 404, { ok: false, error: 'Tema non trovato' });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${t.id}.livegfx-theme.json"` });
    return res.end(JSON.stringify(t, null, 2));
  }
  if (p === '/api/themes' && req.method === 'POST') {
    if (roleForPin(req.headers['x-pin'], clientIp(req)) !== 'admin') return sendJson(res, 401, { ok: false, error: 'Serve il PIN regia' });
    let body = '';
    try { body = await readBody(req); } catch { return sendJson(res, 413, { ok: false, error: 'File troppo grande' }); }
    let input = body;
    const trimmed = body.trim();
    if (trimmed.startsWith('{')) {
      try { input = JSON.parse(trimmed); } catch { return sendJson(res, 400, { ok: false, error: 'Il file .json del tema non è leggibile' }); }
      if (input.livegfx && input.livegfx !== 'theme') return sendJson(res, 400, { ok: false, error: 'Questo file non è un tema LiveGFX' });
    }
    try {
      const meta = themes.save(input);
      applyAndBroadcast({ type: 'themes.sync', list: themes.list() }, false);
      return sendJson(res, 200, { ok: true, theme: meta });
    } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
  }

  // ---- Logo della copertura: caricamento (solo PIN regia) ----
  if (p === '/api/upload/logo' && req.method === 'POST') {
    if (roleForPin(req.headers['x-pin'], clientIp(req)) !== 'admin') return sendJson(res, 401, { ok: false, error: 'Serve il PIN regia' });
    const ext = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/svg+xml': '.svg' }[String(req.headers['content-type']).split(';')[0]];
    if (!ext) return sendJson(res, 400, { ok: false, error: 'Formato non supportato: usa PNG, JPG, WebP o SVG' });
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > 5e6) req.destroy(); else chunks.push(c); });
    req.on('end', () => {
      if (size > 5e6) return sendJson(res, 413, { ok: false, error: 'File troppo grande (max 5 MB)' });
      fs.mkdirSync(UPLOADS, { recursive: true });
      for (const f of fs.readdirSync(UPLOADS)) if (f.startsWith('logo.')) fs.unlinkSync(path.join(UPLOADS, f));
      fs.writeFileSync(path.join(UPLOADS, 'logo' + ext), Buffer.concat(chunks));
      const r = applyAndBroadcast({ type: 'cover.logo', url: `/uploads/logo${ext}?v=${Date.now().toString(36)}` }, false);
      sendJson(res, r.ok ? 200 : 400, r);
    });
    return;
  }
  if (p.startsWith('/uploads/')) {
    const full = path.normalize(path.join(UPLOADS, p.slice('/uploads/'.length)));
    if (!full.startsWith(UPLOADS + path.sep)) { res.writeHead(403); return res.end(); }
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    return serveFile(res, full);
  }

  // ---- Giudici: pagina /g e API (stesse risposte anche dal server online, vedi handleJudge) ----
  if (await handleJudge(req, res, p, false)) return;

  // ---- Sessioni (solo PIN regia, nell'header X-Pin) ----
  if (p.startsWith('/api/sessions')) {
    if (roleForPin(req.headers['x-pin'], clientIp(req)) !== 'admin') return sendJson(res, 401, { ok: false, error: 'Serve il PIN regia' });
    try {
      if (p === '/api/sessions' && req.method === 'GET') return sendJson(res, 200, { ok: true, current: state.session, list: sessions.list(), dir: sessions.dir });
      if (p === '/api/sessions/save' && req.method === 'POST') return sendJson(res, 200, { ok: true, ...saveSession() });
      if (p === '/api/sessions/file' && req.method === 'GET') {
        const ext = url.searchParams.get('ext') === 'xlsx' ? 'xlsx' : 'json';
        const full = sessions.filePath(url.searchParams.get('base'), ext);
        if (!full) return sendJson(res, 404, { ok: false, error: 'File non trovato' });
        res.setHeader('Content-Disposition', `attachment; filename="${path.basename(full)}"`);
        return serveFile(res, full);
      }
      if (p === '/api/sessions/load' && req.method === 'POST') {
        // dal disco (?base=...) oppure un file .json caricato dal pannello (corpo della richiesta)
        let data;
        const base = url.searchParams.get('base');
        if (base) data = sessions.read(base);
        else {
          let body;
          try { body = await readBody(req, 8e6); } catch { return sendJson(res, 413, { ok: false, error: 'File troppo grande (max 8 MB)' }); }
          try { data = JSON.parse(body); } catch { return sendJson(res, 400, { ok: false, error: 'Il file non è un .json leggibile' }); }
        }
        const saved = saveSession();   // la sessione corrente non si perde
        const r = applyAndBroadcast({ type: 'session.restore', data }, false);
        if (!r.ok) return sendJson(res, 400, r);
        return sendJson(res, 200, { ok: true, savedBefore: saved.base, session: state.session });
      }
    } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
    return sendJson(res, 404, { ok: false, error: 'Non trovato' });
  }

  // ---- Sottotitoli: solo dal Mac stesso (il programma Python) ----
  if (p === '/api/subs' && req.method === 'POST') {
    if (!isLocal(req)) return sendJson(res, 403, { ok: false, error: 'Solo da questo Mac' });
    let ev;
    try { ev = JSON.parse(await readBody(req) || '{}'); } catch { return sendJson(res, 400, { ok: false }); }
    subsLastSeen = Date.now();
    if (!subsConnected) { subsConnected = true; broadcastSubsStatus(); }
    if (ev.tipo === 'pausa') dispatch({ type: 'subs.pause' }, 'admin');
    else if (ev.tipo === 'riprendi') dispatch({ type: 'subs.resume' }, 'admin');
    else if (ev.tipo === 'svuota') relaySubs({ tipo: 'svuota' });
    else if (ev.tipo === 'parole' && !state.subtitles.paused && Array.isArray(ev.parole)) {
      relaySubs({ tipo: 'parole', id: Number(ev.id) || 0, finale: !!ev.finale, parole: ev.parole.slice(-200).map((w) => String(w).slice(0, 40)) });
    }
    return sendJson(res, 200, { ok: true, paused: state.subtitles.paused });
  }

  // La radice porta al pannello (redirect, così i percorsi relativi di CSS/JS funzionano)
  if (p === '/' || p === '/panel') { res.writeHead(302, { Location: '/panel/' }); return res.end(); }

  // File statici
  let file = p;
  if (file.endsWith('/')) file += 'index.html';
  const full = path.normalize(path.join(PUBLIC, file));
  if (!full.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  serveFile(res, full);
});

// ---------- Televoto: pagina e API, usate sia in rete locale sia online (tunnel) ----------
const VOTE_FILES = {   // gli unici file che la pagina di voto può chiedere
  '/vendor/fonts/inter-latin-400-normal.woff2': true, '/vendor/fonts/inter-latin-800-normal.woff2': true,
};
const postTimes = new Map();   // token -> tempi degli ultimi invii (anti-raffica)
const lotTimes = new Map();    // indirizzo -> richieste di biglietto nell'ultimo minuto (molte persone possono condividere una rete)
async function handleVote(req, res, p, online) {
  if (p === '/v' || p === '/v/' || p === '/vote' || p === '/vote/' || (online && p === '/')) {
    if (!voterToken(req)) {
      res.setHeader('Set-Cookie', `lgv=${crypto.randomBytes(16).toString('hex')}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly${online ? '; Secure' : ''}`);
    }
    serveFile(res, path.join(PUBLIC, 'vote', 'index.html'));
    return true;
  }
  if (online && VOTE_FILES[p]) { serveFile(res, path.join(PUBLIC, p), 'public, max-age=86400'); return true; }
  if (p === '/api/vote' && req.method === 'GET') {
    // ETag: se non è cambiato nulla il telefono riceve "304" senza contenuto (meno traffico)
    const body = JSON.stringify(publicVote(voterToken(req)));
    const tag = '"' + crypto.createHash('sha1').update(body).digest('base64').slice(0, 16) + '"';
    const inm = String(req.headers['if-none-match'] || '').replace(/^W\//, '');
    const sn = { 'X-Server-Now': String(Date.now()) };   // orologio del Mac, per sincronizzare l'animazione dell'estrazione
    if (inm === tag) { res.writeHead(304, { ETag: tag, 'Cache-Control': 'no-cache', ...sn }); res.end(); return true; }
    res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-cache', ETag: tag, ...sn });
    res.end(body);
    return true;
  }
  // Lotteria: prendi il numero (un telefono = un numero)
  if (p === '/api/lot' && req.method === 'POST') {
    const token = voterToken(req);
    if (!token) { sendJson(res, 400, { ok: false, error: 'Ricarica la pagina e riprova' }); return true; }
    const ip = online ? String(req.headers['cf-connecting-ip'] || 'tunnel') : clientIp(req);
    const now = Date.now();
    const times = (lotTimes.get(ip) || []).filter((t) => now - t < 60000);
    if (times.length >= 20) { sendJson(res, 429, { ok: false, error: 'Troppe richieste da questa rete, riprova tra un minuto' }); return true; }
    times.push(now); lotTimes.set(ip, times);
    if (lotTimes.size > 5000) lotTimes.clear();
    let body;
    try { body = JSON.parse(await readBody(req, 2000) || '{}'); } catch { sendJson(res, 400, { ok: false, error: 'Dati non validi' }); return true; }
    const r = applyAndBroadcast({ type: 'lot.join', tok: tokHash(token), name: body.name }, true);
    sendJson(res, r.ok ? 200 : 400, { ...r, vote: publicVote(token) });
    return true;
  }
  if (p === '/api/vote' && req.method === 'POST') {
    const token = voterToken(req);
    if (!token) { sendJson(res, 400, { ok: false, error: 'Ricarica la pagina e riprova' }); return true; }
    const now = Date.now();
    const times = (postTimes.get(token) || []).filter((t) => now - t < 10000);
    if (times.length >= 5) { sendJson(res, 429, { ok: false, error: 'Troppi tentativi, aspetta qualche secondo' }); return true; }
    times.push(now); postTimes.set(token, times);
    if (postTimes.size > 5000) postTimes.clear();
    let body;
    try { body = JSON.parse(await readBody(req) || '{}'); } catch { sendJson(res, 400, { ok: false, error: 'Dati non validi' }); return true; }
    const v = state.vote;
    if (v.mode !== 'phone') { sendJson(res, 400, { ok: false, error: 'In questa votazione si vota per alzata di mano' }); return true; }
    if (body.voteId !== v.id) { sendJson(res, 409, { ok: false, error: 'La votazione è cambiata: ricarica', vote: publicVote(token) }); return true; }
    if (ballots.voted[token]) { sendJson(res, 409, { ok: false, error: 'Hai già votato', vote: publicVote(token) }); return true; }
    const r = applyAndBroadcast({ type: 'vote.cast', id: String(body.optionId || '') }, true);
    if (!r.ok) { sendJson(res, 400, { ...r, vote: publicVote(token) }); return true; }
    ballots.voted[token] = String(body.optionId);
    saveBallots();
    sendJson(res, 200, { ok: true, vote: publicVote(token) });
    return true;
  }
  return false;
}

// ---------- Server pubblico per il voto online ----------
// Ascolta SOLO su questo Mac (127.0.0.1) e risponde SOLO alla pagina di voto e a quella dei giudici:
// il tunnel Cloudflare porta qui i telefoni da internet. Pannello, API e grafiche restano privati.
const PUBLIC_PORT = Number(config.publicPort) || PORT + 1;
const publicServer = http.createServer(async (req, res) => {
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (await handleVote(req, res, p, true)) return;
    if (await handleJudge(req, res, p, true)) return;
    if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Non trovato');
  } catch { res.writeHead(400); res.end(); }
});
publicServer.on('error', (e) => console.error(`✖ Porta del voto online ${PUBLIC_PORT} non disponibile (${e.code}). Cambia "publicPort" in config.json.`));
publicServer.listen(PUBLIC_PORT, '127.0.0.1');

const tunnel = require('./lib/tunnel')({
  root: ROOT, port: PUBLIC_PORT,
  onChange: (t) => {
    const msg = JSON.stringify({ t: 'tunnel', ...t });
    for (const c of wss.clients) if (c.readyState === 1) c.send(msg);
    if (t.status === 'online') console.log(`\n  🌐 Voto online attivo: ${t.url}\n`);
  },
});

function serveFile(res, full, cache = 'no-cache') {
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Non trovato'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': cache,
    });
    fs.createReadStream(full).pipe(res);
  });
}

// ---------- Giudici ----------
// Voto da telefono o pulsantiera: il giudice può votare solo per sé stesso
function judgeVote(judgeId, v) {
  if (!state.judges.list.some((j) => j.id === judgeId)) return { ok: false, error: 'Giudice rimosso' };
  if (v === 'jolly') return applyAndBroadcast({ type: 'judges.jolly', judgeId }, false);
  if (v === 'yes' || v === 'no' || v === null || v === 'clear') return applyAndBroadcast({ type: 'judges.verdict', judgeId, v: v === 'clear' ? null : v }, false);
  return { ok: false, error: 'Voto non valido: usa yes, no o jolly' };
}
// Collegato = il telefono (o la pulsantiera) si è fatto sentire negli ultimi 5 secondi
const judgeSeen = new Map();   // id giudice -> ultimo contatto
function judgesOnlineMessage() {
  const now = Date.now();
  const ids = [...judgeSeen].filter(([, t]) => now - t < 5000).map(([id]) => id).sort();
  return JSON.stringify({ t: 'judgesOnline', ids });
}
setInterval(() => broadcastJudgesOnline(), 2000);

// Quello che il telefono di UN giudice ha bisogno di sapere (niente voti degli altri giudici)
function judgeView(j) {
  const J = state.judges, cur = J.current;
  const jolly = !!(cur && cur.jolly.includes(j.id));
  return {
    ok: true, me: { id: j.id, name: j.name }, title: J.title, round: J.round, roundName: J.roundName,
    jollyScope: J.jollyScope, jollyAsYes: J.jollyAsYes, jollyBonus: J.points.jollyBonus,
    jollyFree: J.jollyScope === 'round' ? j.jollyRound !== J.round : !j.jollyUsed,
    current: cur ? { id: cur.id, name: cur.name, revealed: cur.revealed, jolly,
      v: jolly && J.jollyAsYes ? 'yes' : (cur.verdicts[j.id] || null), total: cur.revealed && cur.score ? cur.score.total : null } : null,
  };
}

// Pagina dei giudici e API, sia in rete locale sia online (tunnel Cloudflare):
//   GET  /g                                    pagina per il telefono
//   GET  /api/judge    header X-Judge: CODICE   stato per quel giudice (il telefono lo chiede ogni secondo)
//   POST /api/judge    header X-Judge: CODICE   body {"v":"yes"} | {"v":"no"} | {"v":"jolly"}   (anche pulsantiere ESP32)
async function handleJudge(req, res, p, online) {
  if (p === '/g' || p === '/g/' || p === '/giudice') { serveFile(res, path.join(PUBLIC, 'judge', 'index.html')); return true; }
  if (p !== '/api/judge') return false;
  // dal tunnel tutte le richieste arrivano da 127.0.0.1: l'indirizzo vero lo passa Cloudflare
  const ip = online ? String(req.headers['cf-connecting-ip'] || 'tunnel') : clientIp(req);
  const j = judgeForCode(req.headers['x-judge'], ip);
  if (!j || j.blocked) { sendJson(res, j && j.blocked ? 429 : 401, { ok: false, error: j && j.blocked ? blockedMsg(j) : 'Codice giudice errato' }); return true; }
  const wasOnline = judgeSeen.has(j.id) && Date.now() - judgeSeen.get(j.id) < 5000;
  judgeSeen.set(j.id, Date.now());
  if (!wasOnline) broadcastJudgesOnline();
  if (req.method === 'GET') {
    const body = JSON.stringify(judgeView(j));
    const tag = '"' + crypto.createHash('sha1').update(body).digest('base64').slice(0, 16) + '"';
    if (String(req.headers['if-none-match'] || '').replace(/^W\//, '') === tag) { res.writeHead(304, { ETag: tag, 'Cache-Control': 'no-store' }); res.end(); return true; }
    res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store', ETag: tag });
    res.end(body);
    return true;
  }
  if (req.method === 'POST') {
    let body;
    try { body = JSON.parse(await readBody(req, 2000) || '{}'); } catch { sendJson(res, 400, { ok: false, error: 'JSON non valido' }); return true; }
    const r = judgeVote(j.id, body.v);
    sendJson(res, r.ok ? 200 : 400, r.ok ? judgeView(j) : r);
    return true;
  }
  sendJson(res, 405, { ok: false, error: 'Metodo non ammesso' });
  return true;
}
let lastOnline = '';
function broadcastJudgesOnline() {
  const msg = judgesOnlineMessage();
  if (msg === lastOnline) return;
  lastOnline = msg;
  for (const c of wss.clients) if (c.readyState === 1 && c.role) c.send(msg);
}

// ---------- Sessioni: .json + .xlsx in data/sessioni/ ----------
let sessionDirty = false;
function saveSession() { const r = sessions.save(state); sessionDirty = false; return r; }
// copia automatica ogni 5 minuti, solo se qualcosa è cambiato
setInterval(() => { if (sessionDirty) { try { saveSession(); } catch (e) { console.error('Salvataggio sessione:', e.message); } } }, 5 * 60 * 1000);

// ---------- WebSocket ----------
const wss = new WebSocketServer({ server, path: '/ws' });

// Ogni client riceve la vista adatta al suo ruolo (vedi viewFor in lib/state.js)
function stateMessage(role) {
  return JSON.stringify({ t: 'state', state: viewFor(state, role || null), serverNow: Date.now() });
}
function broadcast() {
  clearTimeout(soonTimer); soonTimer = null;
  const cache = {};
  for (const c of wss.clients) {
    if (c.readyState !== 1) continue;
    const r = c.role === 'admin' || c.role === 'operator' ? c.role : 'public';
    c.send(cache[r] || (cache[r] = stateMessage(r === 'public' ? null : r)));
  }
}
// Con tanti voti al secondo, raggruppa gli aggiornamenti (max ~6 al secondo)
let soonTimer = null;
function broadcastSoon() { if (!soonTimer) soonTimer = setTimeout(broadcast, 160); }
function broadcastSubsStatus() {
  const msg = JSON.stringify({ t: 'subsStatus', connected: subsConnected });
  for (const c of wss.clients) if (c.readyState === 1) c.send(msg);
}
setInterval(() => {
  const now = subsLastSeen && Date.now() - subsLastSeen < 6000;
  if (now !== subsConnected) { subsConnected = !!now; broadcastSubsStatus(); }
}, 1000);

wss.on('connection', (ws, req) => {
  ws.role = null; // le grafiche ricevono lo stato senza PIN; i comandi richiedono il login
  ws.ip = clientIp(req);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.send(stateMessage());
  ws.send(JSON.stringify({ t: 'subsStatus', connected: subsConnected }));
  ws.send(JSON.stringify({ t: 'tunnel', ...tunnel.info() }));

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.t === 'login') {
      const auth = checkPin(msg.pin, ws.ip);
      ws.role = typeof auth === 'string' ? auth : null;
      ws.send(JSON.stringify({ t: 'login', ok: !!ws.role, role: ws.role, error: ws.role ? undefined : blockedMsg(auth) }));
      if (ws.role) { ws.send(stateMessage(ws.role)); ws.send(obsMessage()); ws.send(judgesOnlineMessage()); }
      return;
    }
    if (msg.t === 'thumbs') { ws.wantThumbs = !!msg.on && !!ws.role; return; }
    if (msg.t === 'ping') { ws.send(JSON.stringify({ t: 'pong', id: msg.id, serverNow: Date.now() })); return; }
    if (msg.t === 'action') {
      Promise.resolve(ws.role ? dispatch(msg.action, ws.role) : { ok: false, error: 'Non autenticato' })
        .then((r) => { if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'ack', id: msg.id, ...r })); });
    }
  });
});

obs.connect();   // si ricollega da solo se OBS viene aperto dopo

// Miniature delle scene OBS: solo se qualcuno ha aperto la scheda OBS del pannello.
// In onda e anteprima ogni secondo, le altre scene a rotazione (2 al secondo).
(async function thumbLoop() {
  let rr = 0;
  for (;;) {
    await sleep(1000);
    const viewers = [...wss.clients].filter((c) => c.readyState === 1 && c.wantThumbs);
    if (!viewers.length || !obs.isReady()) continue;
    const S = obs.status(), list = S.scenes;
    if (!list.length) continue;
    const pick = new Set([S.program, S.preview].filter(Boolean));
    for (let k = 0; k < 2 && list.length; k++) pick.add(list[rr++ % list.length]);
    const thumbs = {};
    for (const name of pick) { try { thumbs[name] = await obs.screenshot(name, 240); } catch { /* scena sparita */ } }
    const msg = JSON.stringify({ t: 'obsThumbs', thumbs });
    for (const c of viewers) if (c.readyState === 1) c.send(msg);
  }
})();

// Rileva connessioni morte (es. telefono che perde il Wi‑Fi)
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 10000);

// Tick per il timer: quando un countdown arriva a zero, lo stato viene aggiornato
setInterval(() => {
  const t = state.timer;
  if (t && t.running && t.mode === 'countdown') {
    const elapsed = t.elapsedBefore + (Date.now() - t.startedAt);
    if (elapsed >= t.duration) dispatch({ type: 'timer.finish' }, 'admin');
  }
}, 250);

function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push({ name, ip: a.address, tailscale: a.address.startsWith('100.') });
    }
  }
  return out;
}

server.listen(PORT, '0.0.0.0', () => {
  const line = '─'.repeat(58);
  console.log(`\n${line}\n  LiveGFX attivo\n${line}`);
  console.log(`  Pannello (su questo Mac):  http://localhost:${PORT}/`);
  for (const a of lanAddresses()) {
    console.log(`  Pannello ${a.tailscale ? '(Tailscale)    ' : '(rete locale)  '}:  http://${a.ip}:${PORT}/`);
  }
  console.log(`\n  Overlay unico per OBS:    http://localhost:${PORT}/gfx/overlay.html`);
  const lan = lanAddresses().find((a) => !a.tailscale);
  if (lan) console.log(`  Pagina di voto (pubblico): http://${lan.ip}:${PORT}/v`);
  if (lan) console.log(`  Pagina dei giudici:        http://${lan.ip}:${PORT}/g`);
  console.log(`\n  PIN REGIA     : ${config.adminPin}`);
  console.log(`  PIN OPERATORE : ${config.operatorPin}   (solo punteggi e dati, niente "in onda")`);
  console.log(`  (li cambi in config.json)\n${line}\n  Per chiudere: Ctrl+C oppure chiudi questa finestra\n`);
});

// Alla chiusura (Ctrl+C o finestra chiusa) salva subito, senza aspettare il ritardo di 300 ms
function flushAndExit() {
  tunnel.stop();
  try { fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); } catch { /* */ }
  try { fs.writeFileSync(BALLOTS_FILE, JSON.stringify(ballots)); } catch { /* */ }
  try { if (sessionDirty) saveSession(); } catch { /* */ }
  process.exit(0);
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, flushAndExit);

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`\n✖ La porta ${PORT} è già occupata. LiveGFX è già aperto in un'altra finestra?\n`);
  else console.error(e);
  process.exit(1);
});
