// Giudici (SÌ/NO + jolly), finale ponderata giudici/televoto e sessioni.
// Stesse regole di lib/state.js: ogni azione riceve una copia dello stato e la modifica.
'use strict';

const crypto = require('crypto');
const { addPoints } = require('./points');
const LOT = require('./lottery');

const uid = () => crypto.randomBytes(4).toString('hex');
const str = (v, max = 80) => String(v ?? '').slice(0, max).trim();
const num = (v, def = 0) => (Number.isFinite(Number(v)) ? Number(v) : def);
const yes = (v) => v === true || v === 'true';
const clampInt = (v, lo, hi, def) => Math.max(lo, Math.min(hi, Math.round(num(v, def))));

const JUDGES_MAX = 6;
const FINAL_MIN = 2, FINAL_MAX = 6;     // il televoto ha al massimo 6 opzioni
const HISTORY_MAX = 1000;
const VOTE_HISTORY_MAX = 200;
// Codici giudice: niente caratteri che si confondono (0/O, 1/I/L)
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newCode() {
  let c = '';
  for (let i = 0; i < 6; i++) c += CODE_CHARS[crypto.randomInt(0, CODE_CHARS.length)];
  return c;
}

function createJudgesState() {
  return {
    visible: false, title: 'GIUDIZIO DEI GIUDICI',
    round: 1, roundName: '',
    list: [],                           // { id, name, code, jollyUsed, jollyRound }
    points: { yes: 10, noPenalty: 0, jollyBonus: 20 },
    jollyScope: 'session',              // 'session' = un jolly per tutta la sessione · 'round' = uno per manche
    jollyAsYes: true,                   // il jolly conta anche come SÌ
    teamSum: false,                     // i punti del candidato vanno anche alla sua squadra
    current: null,                      // esibizione in giudizio
    history: [],                        // giudizi rivelati
    jollyAt: 0, jollyBy: '',            // ultimo jolly (per l'animazione)
  };
}
function createFinalState() {
  return {
    visible: false, title: 'FINALE', weightJudges: 65,   // televoto = 100 - weightJudges
    entries: [], round: 0, voteId: '', results: null, computedAt: 0,
  };
}
function createSession(now, name) {
  return { id: uid(), name: str(name, 60) || 'Sessione', startedAt: now };
}

function findJudge(J, id) {
  const j = J.list.find((x) => x.id === id);
  if (!j) throw new Error('Giudice non trovato');
  return j;
}
function jollyAvailable(J, j) {
  return J.jollyScope === 'round' ? j.jollyRound !== J.round : !j.jollyUsed;
}

// Punteggio dell'esibizione in corso.
// SÌ = points.yes · NO = 0 (meno points.noPenalty, se impostata) · jolly = + points.jollyBonus
function computeScore(J, cur) {
  let ys = 0, ns = 0, missing = 0;
  const judges = J.list.map((j) => {
    const jolly = cur.jolly.includes(j.id);
    let v = cur.verdicts[j.id] || null;
    if (jolly && J.jollyAsYes) v = 'yes';
    if (v === 'yes') ys++; else if (v === 'no') ns++; else missing++;
    return { id: j.id, name: j.name, v, jolly };
  });
  const base = ys * J.points.yes - ns * J.points.noPenalty;
  const bonus = cur.jolly.length * J.points.jollyBonus;
  return { judges, yes: ys, no: ns, missing, base, bonus, total: base + bonus };
}

// Restituisce true se l'azione è stata gestita qui
function applyJudges(s, a, now) {
  if (!s.judges) s.judges = createJudgesState();
  if (!s.final) s.final = createFinalState();
  const J = s.judges, F = s.final, lb = s.leaderboard;

  switch (a.type) {
    // ---------- Giudici: elenco e regole ----------
    case 'judges.show': J.visible = true; F.visible = false; return true;   // giudizio e finale non vanno in onda insieme
    case 'judges.hide': J.visible = false; return true;
    case 'judges.add': {
      const name = str(a.name, 30);
      if (!name) throw new Error('Nome del giudice mancante');
      if (J.list.length >= JUDGES_MAX) throw new Error(`Massimo ${JUDGES_MAX} giudici`);
      let code = newCode();
      while (J.list.some((j) => j.code === code)) code = newCode();
      J.list.push({ id: uid(), name, code, jollyUsed: false, jollyRound: 0 });
      return true;
    }
    case 'judges.rename': { const j = findJudge(J, a.id); j.name = str(a.name, 30) || j.name; return true; }
    case 'judges.newCode': { const j = findJudge(J, a.id); j.code = newCode(); return true; }
    case 'judges.remove': {
      if (J.current && !J.current.revealed && Object.values(J.current.verdicts).some(Boolean)) throw new Error('C\'è un giudizio in corso: rivelalo o annullalo prima');
      J.list = J.list.filter((j) => j.id !== a.id);
      if (J.current) { delete J.current.verdicts[a.id]; J.current.jolly = J.current.jolly.filter((x) => x !== a.id); }
      return true;
    }
    case 'judges.move': {
      const L = J.list, i = L.findIndex((x) => x.id === a.id), k = i + (a.dir === 'up' ? -1 : 1);
      if (i >= 0 && k >= 0 && k < L.length) [L[i], L[k]] = [L[k], L[i]];
      return true;
    }
    case 'judges.config': {
      if ('title' in a) J.title = str(a.title, 40);
      if ('yes' in a) J.points.yes = clampInt(a.yes, 0, 10000, 10);
      if ('noPenalty' in a) J.points.noPenalty = clampInt(a.noPenalty, 0, 10000, 0);
      if ('jollyBonus' in a) J.points.jollyBonus = clampInt(a.jollyBonus, 0, 10000, 20);
      if ('jollyScope' in a) J.jollyScope = a.jollyScope === 'round' ? 'round' : 'session';
      if ('jollyAsYes' in a) J.jollyAsYes = yes(a.jollyAsYes);
      if ('teamSum' in a) J.teamSum = yes(a.teamSum);
      return true;
    }
    case 'judges.round': {   // nuova manche (o correzione del numero)
      if (J.current && !J.current.revealed) throw new Error('Chiudi prima il giudizio in corso');
      J.round = 'value' in a ? clampInt(a.value, 1, 999, J.round) : clampInt(J.round + 1, 1, 999, 1);
      if ('name' in a) J.roundName = str(a.name, 30); else J.roundName = '';
      return true;
    }
    case 'judges.resetJolly': J.list.forEach((j) => { j.jollyUsed = false; j.jollyRound = 0; }); return true;

    // ---------- Giudizio di un'esibizione ----------
    case 'judges.start': {
      const e = lb.entries.find((x) => x.id === a.entryId);
      if (!e) throw new Error('Scegli un partecipante della classifica');
      if (!J.list.length) throw new Error('Aggiungi prima i giudici');
      if (J.current && !J.current.revealed && !yes(a.force)
        && (Object.values(J.current.verdicts).some(Boolean) || J.current.jolly.length)) {
        throw new Error('Il giudizio di ' + J.current.name + ' non è stato rivelato');
      }
      if (J.current && !J.current.revealed) releaseJolly(J);   // giudizio abbandonato: i jolly tornano disponibili
      J.current = { id: uid(), entryId: e.id, name: e.name, teamId: e.teamId || '', round: J.round,
        verdicts: Object.fromEntries(J.list.map((j) => [j.id, null])), jolly: [], revealed: false,
        awarded: null, startedAt: now, revealedAt: 0 };
      return true;
    }
    case 'judges.verdict': {   // da regia, operatore, telefono del giudice o pulsantiera
      const cur = J.current;
      if (!cur) throw new Error('Nessun candidato in giudizio');
      if (cur.revealed) throw new Error('Giudizio già rivelato');
      const j = findJudge(J, a.judgeId);
      const v = a.v === 'yes' || a.v === 'no' ? a.v : null;
      if (cur.jolly.includes(j.id) && J.jollyAsYes && v === 'no') throw new Error('Questo giudice ha già dato il jolly');
      cur.verdicts[j.id] = v;
      return true;
    }
    case 'judges.jolly': {
      const cur = J.current;
      if (!cur) throw new Error('Nessun candidato in giudizio');
      if (cur.revealed) throw new Error('Giudizio già rivelato');
      const j = findJudge(J, a.judgeId);
      if (cur.jolly.includes(j.id)) throw new Error('Jolly già dato a questo candidato');
      if (!jollyAvailable(J, j)) throw new Error(`${j.name} ha già usato il jolly ${J.jollyScope === 'round' ? 'in questa manche' : 'in questa sessione'}`);
      cur.jolly.push(j.id);
      j.jollyUsed = true; j.jollyRound = J.round;
      if (J.jollyAsYes) cur.verdicts[j.id] = 'yes';
      J.jollyAt = now; J.jollyBy = j.id;
      return true;
    }
    case 'judges.jollyCancel': {   // solo regia: annulla un jolly dato per errore
      const cur = J.current;
      if (!cur || cur.revealed) throw new Error('Si annulla solo prima della rivelazione');
      const j = findJudge(J, a.judgeId);
      if (!cur.jolly.includes(j.id)) throw new Error('Nessun jolly da annullare');
      cur.jolly = cur.jolly.filter((x) => x !== j.id);
      j.jollyUsed = false; j.jollyRound = 0;
      if (J.jollyBy === j.id) { J.jollyAt = 0; J.jollyBy = ''; }
      return true;
    }
    case 'judges.reveal': {
      const cur = J.current;
      if (!cur) throw new Error('Nessun candidato in giudizio');
      if (cur.revealed) return true;
      const e = lb.entries.find((x) => x.id === cur.entryId);
      if (!e) throw new Error('Il partecipante non è più in classifica');
      const sc = computeScore(J, cur);
      const team = J.teamSum && e.teamId ? s.scoreboard.teams.find((t) => t.id === e.teamId) : null;
      addPoints(s, now, 'entry', e, sc.base, 'giudici');
      addPoints(s, now, 'entry', e, sc.bonus, 'jolly');
      if (team) { addPoints(s, now, 'team', team, sc.base, 'giudici'); addPoints(s, now, 'team', team, sc.bonus, 'jolly'); }
      cur.revealed = true; cur.revealedAt = now;
      cur.awarded = { base: sc.base, bonus: sc.bonus, teamId: team ? team.id : '' };
      cur.score = sc;
      J.history = J.history.filter((h) => h.id !== cur.id);
      J.history.push({ id: cur.id, at: now, round: cur.round, roundName: J.roundName, entryId: e.id, name: e.name,
        teamId: team ? team.id : (e.teamId || ''), teamName: team ? team.name : '',
        judges: sc.judges, yes: sc.yes, no: sc.no, base: sc.base, bonus: sc.bonus, points: sc.total });
      if (J.history.length > HISTORY_MAX) J.history.splice(0, J.history.length - HISTORY_MAX);
      return true;
    }
    case 'judges.redo': {   // toglie i punti assegnati e riapre il giudizio
      const cur = J.current;
      if (!cur || !cur.revealed) throw new Error('Niente da rifare');
      const e = lb.entries.find((x) => x.id === cur.entryId);
      const team = cur.awarded.teamId ? s.scoreboard.teams.find((t) => t.id === cur.awarded.teamId) : null;
      if (e) { addPoints(s, now, 'entry', e, -cur.awarded.base, 'giudici'); addPoints(s, now, 'entry', e, -cur.awarded.bonus, 'jolly'); }
      if (team) { addPoints(s, now, 'team', team, -cur.awarded.base, 'giudici'); addPoints(s, now, 'team', team, -cur.awarded.bonus, 'jolly'); }
      J.history = J.history.filter((h) => h.id !== cur.id);
      cur.revealed = false; cur.revealedAt = 0; cur.awarded = null; delete cur.score;
      return true;
    }
    case 'judges.clear':   // chiude il pannello del candidato (i punti già dati restano)
      if (J.current && !J.current.revealed) releaseJolly(J);
      J.current = null;
      return true;

    // ---------- Finale: giudici 65% · televoto 35% (pesi modificabili) ----------
    case 'final.setup': {
      const ids = (Array.isArray(a.entryIds) ? a.entryIds : []).map(String);
      const entries = [...new Set(ids)].filter((id) => lb.entries.some((e) => e.id === id));
      if (entries.length < FINAL_MIN || entries.length > FINAL_MAX) throw new Error(`Scegli da ${FINAL_MIN} a ${FINAL_MAX} finalisti`);
      Object.assign(F, { entries, round: J.round, voteId: '', results: null, computedAt: 0, visible: false });
      if ('title' in a && str(a.title, 40)) F.title = str(a.title, 40);
      return true;
    }
    case 'final.config':
      if ('title' in a) F.title = str(a.title, 40) || 'FINALE';
      if ('weightJudges' in a) F.weightJudges = clampInt(a.weightJudges, 0, 100, 65);
      if ('round' in a) F.round = clampInt(a.round, 1, 999, F.round);
      F.results = null;
      return true;
    case 'final.vote': {   // prepara il televoto con i finalisti (non lo apre)
      if (F.entries.length < FINAL_MIN) throw new Error('Prepara prima i finalisti');
      archiveVote(s);
      const opts = F.entries.map((id) => lb.entries.find((e) => e.id === id)).filter(Boolean);
      const colors = ['yellow', 'cyan', 'green', 'magenta', 'orange', 'white'];
      Object.assign(s.vote, {
        id: uid(), question: str(a.question, 90) || 'Chi vince la ' + F.title.toLowerCase() + '?', open: false, revealed: false,
        voters: 0, openedAt: 0, closedAt: 0, mode: 'phone',
        options: opts.map((e, i) => ({ id: uid(), text: str(e.name, 40), color: colors[i], count: 0, entryId: e.id })),
      });
      F.voteId = s.vote.id; F.results = null;
      return true;
    }
    case 'final.compute': F.results = computeFinal(s); F.computedAt = now; return true;
    case 'final.show':
      if (!F.results) F.results = computeFinal(s), F.computedAt = now;
      F.visible = true; J.visible = false; return true;
    case 'final.hide': F.visible = false; return true;
    case 'final.clear': Object.assign(s.final, createFinalState(), { title: F.title, weightJudges: F.weightJudges }); return true;

    // ---------- Sessioni ----------
    case 'session.rename': s.session.name = str(a.name, 60) || s.session.name; return true;
    case 'session.new': {   // il server salva la sessione precedente PRIMA di questa azione
      archiveVote(s);
      const keep = a.keep === 'people';
      s.session = createSession(now, a.name);
      s.ledger = []; s.voteHistory = [];
      s.judges = Object.assign(createJudgesState(), {
        list: J.list.map((j) => ({ ...j, jollyUsed: false, jollyRound: 0 })),
        points: { ...J.points }, jollyScope: J.jollyScope, jollyAsYes: J.jollyAsYes, teamSum: J.teamSum, title: J.title,
      });
      s.final = Object.assign(createFinalState(), { weightJudges: F.weightJudges, title: F.title });
      const L0 = s.lottery || LOT.createLotteryState();   // biglietti: si riparte dal numero 1
      s.lottery = Object.assign(LOT.createLotteryState(), { title: L0.title, mode: L0.mode, toLeaderboard: L0.toLeaderboard });
      if (keep) { lb.entries.forEach((e) => { e.score = 0; }); s.scoreboard.teams.forEach((t) => { t.score = 0; }); }
      else { lb.entries = []; s.scoreboard.teams.forEach((t) => { t.score = 0; }); }
      return true;
    }
    case 'session.restore': {   // arriva SOLO dal server, con dati già letti da un file .json
      const d = cleanSession(a.data);
      s.session = d.session; s.ledger = d.ledger; s.voteHistory = d.voteHistory;
      Object.assign(lb, d.leaderboard);
      s.scoreboard.teams = d.teams; if (d.scoreboardTitle !== undefined) s.scoreboard.title = d.scoreboardTitle;
      s.judges = Object.assign(createJudgesState(), d.judges);
      s.final = Object.assign(createFinalState(), d.final);
      s.lottery = d.lottery;
      return true;
    }
  }
  return false;
}

function releaseJolly(J) {
  for (const id of J.current.jolly) { const j = J.list.find((x) => x.id === id); if (j) { j.jollyUsed = false; j.jollyRound = 0; } }
}

// Salva i risultati della votazione corrente nello storico (aggiorna se c'è già)
function archiveVote(s) {
  const v = s.vote;
  if (!v || !v.options || !v.options.length) return;
  if (!Array.isArray(s.voteHistory)) s.voteHistory = [];
  if (!v.voters && !v.options.some((o) => o.count) && !v.openedAt) return;   // mai aperta, nessun voto
  const snap = { id: v.id, question: v.question, mode: v.mode, voters: v.voters, openedAt: v.openedAt, closedAt: v.closedAt,
    revealed: v.revealed, options: v.options.map((o) => ({ id: o.id, text: o.text, count: o.count, ...(o.entryId ? { entryId: o.entryId } : {}) })) };
  const i = s.voteHistory.findIndex((h) => h.id === v.id);
  if (i >= 0) s.voteHistory[i] = snap; else s.voteHistory.push(snap);
  if (s.voteHistory.length > VOTE_HISTORY_MAX) s.voteHistory.splice(0, s.voteHistory.length - VOTE_HISTORY_MAX);
}

// Finale: ogni componente diventa una quota percentuale tra i finalisti, poi si pesa.
// totale = pesoGiudici · (G / ΣG) + pesoTelevoto · (V / ΣV)
function computeFinal(s) {
  const F = s.final, J = s.judges;
  if (F.entries.length < FINAL_MIN) throw new Error('Prepara prima i finalisti');
  const vote = s.vote.id === F.voteId ? s.vote : (s.voteHistory || []).find((h) => h.id === F.voteId);
  const wj = F.weightJudges, wv = 100 - wj;
  const rows = F.entries.map((id) => {
    const e = s.leaderboard.entries.find((x) => x.id === id);
    const judgePts = J.history.filter((h) => h.round === F.round && h.entryId === id).reduce((t, h) => t + h.points, 0);
    const opt = vote ? vote.options.find((o) => o.entryId === id) : null;
    return { entryId: id, name: e ? e.name : '?', judgePts, votes: opt ? opt.count : 0 };
  });
  const sumJ = rows.reduce((t, r) => t + Math.max(0, r.judgePts), 0);
  const sumV = rows.reduce((t, r) => t + r.votes, 0);
  const r2 = (x) => Math.round(x * 100) / 100;
  for (const r of rows) {
    r.judgePct = sumJ > 0 ? r2(Math.max(0, r.judgePts) / sumJ * 100) : 0;
    r.votePct = sumV > 0 ? r2(r.votes / sumV * 100) : 0;
    r.total = r2((wj * (sumJ > 0 ? Math.max(0, r.judgePts) / sumJ : 0) + wv * (sumV > 0 ? r.votes / sumV : 0)));
  }
  rows.sort((x, y) => y.total - x.total || y.judgePts - x.judgePts);
  let rank = 0;
  rows.forEach((r, i) => { if (i === 0 || r.total !== rows[i - 1].total) rank = i + 1; r.rank = rank; });
  return { rows, weightJudges: wj, weightVote: wv, round: F.round, voteFound: !!vote, sumJudges: sumJ, sumVotes: sumV };
}

// ---------- Lettura sicura di una sessione salvata (.json) ----------
const ID = (v) => (/^[a-z0-9]{4,20}$/i.test(String(v ?? '')) ? String(v) : uid());
const arr = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
const COLORS = ['yellow', 'green', 'cyan', 'magenta', 'orange', 'white'];
function cleanSession(raw) {
  const d = raw && typeof raw === 'object' ? raw : null;
  if (!d || d.livegfx !== 'session') throw new Error('Questo file non è una sessione LiveGFX');
  const lbIn = d.leaderboard || {};
  const entries = arr(lbIn.entries, 500).map((e) => ({ id: ID(e.id), name: str(e.name, 40) || '?', sub: str(e.sub, 40),
    score: num(e.score), ...(e.teamId ? { teamId: ID(e.teamId) } : {}) }));
  const teams = arr(d.teams, 4).map((t, i) => ({ id: ID(t.id), name: str(t.name, 24) || 'SQUADRA ' + 'ABCD'[i],
    score: num(t.score), color: COLORS.includes(t.color) ? t.color : COLORS[i % 4] }));
  if (teams.length < 2) throw new Error('Il file non contiene le squadre');
  const Jin = d.judges || {};
  const P = Jin.points || {};
  const judges = {
    title: str(Jin.title, 40) || 'GIUDIZIO DEI GIUDICI', round: clampInt(Jin.round, 1, 999, 1), roundName: str(Jin.roundName, 30),
    list: arr(Jin.list, JUDGES_MAX).map((j) => ({ id: ID(j.id), name: str(j.name, 30) || 'Giudice',
      code: /^[A-Z0-9]{6}$/.test(String(j.code)) ? String(j.code) : newCode(), jollyUsed: !!j.jollyUsed, jollyRound: clampInt(j.jollyRound, 0, 999, 0) })),
    points: { yes: clampInt(P.yes, 0, 10000, 10), noPenalty: clampInt(P.noPenalty, 0, 10000, 0), jollyBonus: clampInt(P.jollyBonus, 0, 10000, 20) },
    jollyScope: Jin.jollyScope === 'round' ? 'round' : 'session', jollyAsYes: Jin.jollyAsYes !== false, teamSum: !!Jin.teamSum,
    history: arr(Jin.history, HISTORY_MAX).map((h) => ({ id: ID(h.id), at: num(h.at), round: clampInt(h.round, 1, 999, 1), roundName: str(h.roundName, 30),
      entryId: ID(h.entryId), name: str(h.name, 40), teamId: h.teamId ? ID(h.teamId) : '', teamName: str(h.teamName, 24),
      judges: arr(h.judges, JUDGES_MAX).map((x) => ({ id: ID(x.id), name: str(x.name, 30), v: x.v === 'yes' || x.v === 'no' ? x.v : null, jolly: !!x.jolly })),
      yes: clampInt(h.yes, 0, 6, 0), no: clampInt(h.no, 0, 6, 0), base: num(h.base), bonus: num(h.bonus), points: num(h.points) })),
    current: null, visible: false,
  };
  const Fin = d.final || {};
  const final = { title: str(Fin.title, 40) || 'FINALE', weightJudges: clampInt(Fin.weightJudges, 0, 100, 65),
    entries: arr(Fin.entries, FINAL_MAX).map(String).filter((id) => entries.some((e) => e.id === id)),
    round: clampInt(Fin.round, 0, 999, 0), voteId: str(Fin.voteId, 20), results: null, computedAt: 0, visible: false };
  const voteHistory = arr(d.voteHistory, VOTE_HISTORY_MAX).map((v) => ({ id: str(v.id, 20) || uid(), question: str(v.question, 90),
    mode: v.mode === 'hands' ? 'hands' : 'phone', voters: clampInt(v.voters, 0, 1e6, 0), openedAt: num(v.openedAt), closedAt: num(v.closedAt), revealed: !!v.revealed,
    options: arr(v.options, 6).map((o) => ({ id: str(o.id, 20) || uid(), text: str(o.text, 40), count: clampInt(o.count, 0, 1e6, 0), ...(o.entryId ? { entryId: ID(o.entryId) } : {}) })) }));
  const ledger = arr(d.ledger, 5000).map((l) => ({ at: num(l.at), kind: l.kind === 'team' ? 'team' : 'entry', id: ID(l.id), name: str(l.name, 40),
    delta: num(l.delta), src: str(l.src, 20) || 'manuale' })).filter((l) => l.delta);
  const S = d.session || {};
  return {
    session: { id: ID(S.id), name: str(S.name, 60) || 'Sessione', startedAt: num(S.startedAt, Date.now()) },
    leaderboard: { entries, ...(lbIn.title ? { title: str(lbIn.title, 40) } : {}), ...(lbIn.unit ? { unit: str(lbIn.unit, 8) } : {}) },
    teams, scoreboardTitle: d.scoreboardTitle !== undefined ? str(d.scoreboardTitle, 40) : undefined,
    judges, final, voteHistory, ledger,
    lottery: LOT.cleanLottery(d.lottery),
  };
}

// Contenuto del file .json di una sessione (lo legge cleanSession)
function sessionSnapshot(s, now) {
  const tmp = { vote: s.vote, voteHistory: [...(s.voteHistory || [])] };
  archiveVote(tmp);
  const J = s.judges;
  return {
    livegfx: 'session', version: 1, exportedAt: now,
    session: s.session,
    leaderboard: { title: s.leaderboard.title, unit: s.leaderboard.unit, entries: s.leaderboard.entries },
    teams: s.scoreboard.teams, scoreboardTitle: s.scoreboard.title,
    judges: { title: J.title, round: J.round, roundName: J.roundName, list: J.list, points: J.points, jollyScope: J.jollyScope,
      jollyAsYes: J.jollyAsYes, teamSum: J.teamSum, history: J.history },
    final: { title: s.final.title, weightJudges: s.final.weightJudges, entries: s.final.entries, round: s.final.round, voteId: s.final.voteId,
      results: (() => { try { return s.final.entries.length >= FINAL_MIN ? computeFinal(s) : null; } catch { return null; } })() },
    voteHistory: tmp.voteHistory, ledger: s.ledger || [],
    lottery: s.lottery ? { ...s.lottery, draw: null, visible: false } : null,   // include le impronte dei telefoni: chi ricarica la sessione ritrova il suo numero
  };
}

module.exports = { createJudgesState, createFinalState, createSession, applyJudges, computeScore, computeFinal,
  archiveVote, cleanSession, sessionSnapshot, JUDGES_MAX };
