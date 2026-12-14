// Lotteria "a numerino": chi inquadra il QR (anche da internet) riceve il numero successivo,
// un nickname (scelto o automatico) e un codice di controllo. La regia estrae con il popup del numero o con la ruota.
'use strict';

const crypto = require('crypto');

const uid = () => crypto.randomBytes(4).toString('hex');
const str = (v, max = 80) => String(v ?? '').replace(/[\u0000-\u001F\u007F]/g, '').slice(0, max).trim();
const yes = (v) => v === true || v === 'true';

const TICKETS_MAX = 3000;
const WHEEL_SLICES = 40;          // come la ruota normale
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
// Nickname automatici "alla Kahoot": animale + aggettivo concordato (m/f)
const ADJ = [['Rapido', 'Rapida'], ['Felice'], ['Audace'], ['Curioso', 'Curiosa'], ['Brillante'], ['Furbo', 'Furba'], ['Gentile'],
  ['Saggio', 'Saggia'], ['Allegro', 'Allegra'], ['Coraggioso', 'Coraggiosa'], ['Magico', 'Magica'], ['Elettrico', 'Elettrica'],
  ['Cosmico', 'Cosmica'], ['Lucente'], ['Vivace'], ['Tenace'], ['Sereno', 'Serena'], ['Fulmineo', 'Fulminea'], ['Gigante'], ['Stellare']];
const ANIMALS = [['Panda', 'm'], ['Koala', 'm'], ['Delfino', 'm'], ['Falco', 'm'], ['Lupo', 'm'], ['Gatto', 'm'], ['Riccio', 'm'],
  ['Polpo', 'm'], ['Pinguino', 'm'], ['Tigre', 'f'], ['Volpe', 'f'], ['Civetta', 'f'], ['Lama', 'm'], ['Giraffa', 'f'],
  ['Fenicottero', 'm'], ['Castoro', 'm'], ['Lontra', 'f'], ['Leone', 'm'], ['Balena', 'f'], ['Canguro', 'm'], ['Farfalla', 'f'], ['Zebra', 'f']];

function createLotteryState() {
  return {
    open: false, visible: false, title: 'ESTRAZIONE', mode: 'envelope',   // 'envelope' (popup del numero; nome storico) | 'wheel' (ruota)
    showQr: true,             // QR in onda nella grafica dell'estrazione mentre le iscrizioni sono aperte
    toLeaderboard: true,      // il vincitore entra in classifica (verso le fasi successive)
    next: 1, tickets: [],     // { n, name, auto, code, at, tok, won, off }
    draws: [],                // { id, at, n, name, mode, entryId }
    draw: null,               // estrazione in corso / ultima: { id, at, duration, mode, n, name }
  };
}

function code4() { let c = ''; for (let i = 0; i < 4; i++) c += CODE_CHARS[crypto.randomInt(0, CODE_CHARS.length)]; return c; }
function autoName(L) {
  for (let i = 0; i < 30; i++) {
    const [animal, g] = ANIMALS[crypto.randomInt(0, ANIMALS.length)];
    const adj = ADJ[crypto.randomInt(0, ADJ.length)];
    const n = animal + ' ' + (g === 'f' && adj[1] ? adj[1] : adj[0]);
    if (!L.tickets.some((t) => t.name.toLowerCase() === n.toLowerCase())) return n;
  }
  return 'Ospite ' + L.next;
}
function uniqueName(L, name) {
  let n = name, k = 2;
  while (L.tickets.some((t) => t.name.toLowerCase() === n.toLowerCase())) n = `${name} ${k++}`;
  return n;
}
const eligible = (L) => L.tickets.filter((t) => !t.won && !t.off);
const drawRunning = (L, now) => L.draw && now < L.draw.at + L.draw.duration;

function applyLottery(s, a, now) {
  if (!s.lottery) s.lottery = createLotteryState();
  const L = s.lottery, lb = s.leaderboard;
  switch (a.type) {
    case 'lot.open': L.open = true; return true;
    case 'lot.close': L.open = false; return true;
    case 'lot.show': L.visible = true; return true;
    case 'lot.hide': L.visible = false; return true;
    case 'lot.config':
      if ('title' in a) L.title = str(a.title, 40) || 'ESTRAZIONE';
      if ('mode' in a) L.mode = a.mode === 'wheel' ? 'wheel' : 'envelope';
      if ('toLeaderboard' in a) L.toLeaderboard = yes(a.toLeaderboard);
      if ('showQr' in a) L.showQr = yes(a.showQr);
      return true;

    // Solo dal server (pagina pubblica): tok = impronta del cookie del telefono
    case 'lot.join': {
      const tok = str(a.tok, 64);
      if (!tok) throw new Error('Telefono non riconosciuto: ricarica la pagina');
      const had = L.tickets.find((t) => t.tok === tok);
      if (had) return true;                                   // un telefono = un numero
      if (!L.open) throw new Error('Le iscrizioni sono chiuse');
      if (L.tickets.length >= TICKETS_MAX) throw new Error('Numeri esauriti');
      const wanted = str(a.name, 20);
      const name = wanted ? uniqueName(L, wanted) : autoName(L);
      L.tickets.push({ n: L.next++, name, auto: !wanted, code: code4(), at: now, tok, won: false, off: false });
      return true;
    }
    case 'lot.cancel': case 'lot.restore': {   // annulla un biglietto (es. doppione) o lo rimette in gioco
      const t = L.tickets.find((x) => x.n === Number(a.n));
      if (!t) throw new Error('Biglietto non trovato');
      t.off = a.type === 'lot.cancel';
      return true;
    }
    case 'lot.rename': {
      const t = L.tickets.find((x) => x.n === Number(a.n));
      if (!t) throw new Error('Biglietto non trovato');
      const nm = str(a.name, 20); if (nm) { t.name = uniqueName({ tickets: L.tickets.filter((x) => x !== t) }, nm); t.auto = false; }
      return true;
    }

    case 'lot.draw': {
      if (drawRunning(L, now)) throw new Error('Estrazione già in corso');
      if (s.wheel.spin && now < s.wheel.spin.at + s.wheel.spin.duration) throw new Error('Aspetta che la ruota si fermi');
      const mode = a.mode === 'wheel' || a.mode === 'envelope' ? a.mode : L.mode;
      const pool = eligible(L);
      if (!pool.length) throw new Error('Nessun biglietto in gioco');
      if (mode === 'wheel') {
        if (pool.length < 2) throw new Error('Per la ruota servono almeno 2 biglietti: usa il popup del numero');
        if (pool.length > WHEEL_SLICES) throw new Error(`Con ${pool.length} biglietti la ruota diventa illeggibile (massimo ${WHEEL_SLICES}): usa il popup del numero`);
      }
      const index = crypto.randomInt(0, pool.length);   // estratto sul server, tra TUTTI i biglietti in gioco
      const w = pool[index];
      w.won = true;
      let entryId = '';
      if (L.toLeaderboard) {
        const e = { id: uid(), name: str(w.name, 40), sub: 'Biglietto n. ' + w.n, score: 0 };
        lb.entries.push(e); entryId = e.id;
      }
      const duration = mode === 'wheel' ? 7000 : 1600;   // popup: breve suspense, poi il numero
      L.draw = { id: uid(), at: now + 150, duration, mode, n: w.n, name: w.name };
      L.draws.push({ id: L.draw.id, at: now, n: w.n, name: w.name, mode, entryId });
      if (mode === 'wheel') {
        // la ruota normale viene riempita con i biglietti in gioco e si ferma sul numero estratto
        const W = s.wheel, n = pool.length, seg = 360 / n;
        W.items = pool.map((t) => ({ id: 'lot' + t.n, text: str(`${t.n} · ${t.name}`, 40) }));
        const from = W.spin && W.spin.to !== undefined && W.spin.n === n ? W.spin.to % 360 : 0;
        const target = (360 - ((index + crypto.randomInt(15, 85) / 100) * seg) % 360) % 360;
        const to = from + (5 + crypto.randomInt(0, 3)) * 360 + ((target - from) % 360 + 360) % 360;
        W.spin = { id: uid(), index, n, itemId: W.items[index].id, text: W.items[index].text, at: now + 150, duration, from, to };
        W.visible = true; L.visible = false;
        W.history = [{ text: W.items[index].text, at: now }, ...(W.history || [])].slice(0, 20);
      } else {
        L.visible = true; s.wheel.visible = false;
      }
      return true;
    }
    case 'lot.undo': {   // annulla l'ultima estrazione: il biglietto torna in gioco
      if (drawRunning(L, now)) throw new Error('Aspetta la fine dell\'estrazione');
      const d = L.draws.pop();
      if (!d) throw new Error('Nessuna estrazione da annullare');
      const t = L.tickets.find((x) => x.n === d.n);
      if (t) t.won = false;
      if (d.entryId) {
        const e = lb.entries.find((x) => x.id === d.entryId);
        if (e && !Number(e.score)) lb.entries = lb.entries.filter((x) => x.id !== d.entryId);
      }
      if (L.draw && L.draw.id === d.id) L.draw = null;
      return true;
    }
    case 'lot.clearDraw': L.draw = null; return true;
    case 'lot.reset':
      Object.assign(L, createLotteryState(), { title: L.title, mode: L.mode, toLeaderboard: L.toLeaderboard });
      return true;
  }
  return false;
}

// Cosa vede il telefono: il suo biglietto e l'estrazione. Il numero estratto arriva
// solo a fine animazione, così il telefono non anticipa il risultato.
function phoneView(s, tok, now) {
  const L = s.lottery || createLotteryState();
  const t = tok ? L.tickets.find((x) => x.tok === tok) : null;
  const d = L.draw;
  let draw = null;
  if (d) {
    const done = now >= d.at + d.duration;
    draw = done ? { id: d.id, done: true, n: d.n, name: d.name, mine: !!t && t.n === d.n }
      : { id: d.id, done: false, at: d.at, duration: d.duration };
  }
  return {
    open: L.open, title: L.title, count: L.tickets.filter((x) => !x.off).length,
    ticket: t ? { n: t.n, name: t.name, code: t.code, won: t.won && (!d || d.n !== t.n || now >= d.at + d.duration), off: t.off } : null,
    draw,
  };
}

// Vista per grafiche/pannello: niente impronte dei cookie; codici solo per la regia
function lotteryView(L, role, now) {
  if (!L) return L;
  const v = { ...L, count: L.tickets.filter((x) => !x.off).length, inPlay: eligible(L).length };
  if (role === 'admin' || role === 'operator') { v.tickets = L.tickets.map(({ tok, ...t }) => t); return v; }
  v.tickets = [];
  v.draws = L.draws.slice(-5).map(({ entryId, ...d }) => d);
  // la grafica riceve il nome dell'estratto subito (serve per l'animazione): è la stessa informazione che andrà in onda
  return v;
}

function cleanLottery(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const L = createLotteryState();
  L.title = str(d.title, 40) || L.title;
  L.mode = d.mode === 'wheel' ? 'wheel' : 'envelope';
  L.showQr = d.showQr !== false;
  L.toLeaderboard = d.toLeaderboard !== false;
  L.tickets = (Array.isArray(d.tickets) ? d.tickets.slice(0, TICKETS_MAX) : []).map((t) => ({
    n: Math.max(1, Math.round(Number(t.n) || 0)), name: str(t.name, 20) || 'Ospite', auto: !!t.auto,
    code: /^[A-Z0-9]{4}$/.test(String(t.code)) ? String(t.code) : code4(), at: Number(t.at) || 0,
    tok: /^[a-f0-9]{16,64}$/.test(String(t.tok)) ? String(t.tok) : '', won: !!t.won, off: !!t.off,
  })).filter((t, i, arr) => arr.findIndex((x) => x.n === t.n) === i);
  L.next = Math.max(1, ...L.tickets.map((t) => t.n + 1));
  L.draws = (Array.isArray(d.draws) ? d.draws.slice(0, TICKETS_MAX) : []).map((x) => ({
    id: str(x.id, 20) || uid(), at: Number(x.at) || 0, n: Math.round(Number(x.n) || 0), name: str(x.name, 20),
    mode: x.mode === 'wheel' ? 'wheel' : 'envelope', entryId: str(x.entryId, 20) }));
  return L;
}

module.exports = { createLotteryState, applyLottery, phoneView, lotteryView, cleanLottery, WHEEL_SLICES };
