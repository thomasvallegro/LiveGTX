// Sessioni: ogni gara viene salvata in data/sessioni/ come coppia di file
//   AAAA-MM-GG_nome_id.json  → copia completa, è quella che LiveGFX ricarica
//   AAAA-MM-GG_nome_id.xlsx  → stessi dati in fogli leggibili, per lavorarci in Excel o Numbers
'use strict';

const fs = require('fs');
const path = require('path');
const { buildXlsx } = require('./xlsx');
const { sessionSnapshot } = require('./judges');

const SRC_LABEL = { manuale: 'Manuali', quiz: 'Quiz', giudici: 'Giudici', jolly: 'Jolly', azzeramento: 'Azzeramenti', correzione: 'Correzioni' };
const FILE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}_[a-z0-9-]{1,40}_[a-z0-9]{4,20}$/;

const pad = (n) => String(n).padStart(2, '0');
function fmtTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function slug(s) {
  return String(s || 'sessione').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'sessione';
}
function baseName(session) {
  const d = new Date(session.startedAt || Date.now());
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${slug(session.name)}_${session.id}`;
}

// ---------- Fogli dell'export ----------
function buildSheets(snap) {
  const teams = snap.teams || [];
  const teamName = (id) => (teams.find((t) => t.id === id) || {}).name || '';
  const ledger = snap.ledger || [];
  const bySrc = (kind, id) => {
    const o = {};
    for (const l of ledger) if (l.kind === kind && l.id === id) o[l.src] = (o[l.src] || 0) + l.delta;
    return o;
  };
  const J = snap.judges;
  const S = snap.session;

  const riepilogo = {
    name: 'Riepilogo', columns: [{ header: 'Voce', width: 30, bold: true }, { header: 'Valore', width: 60 }],
    rows: [
      ['Sessione', S.name], ['Inizio', fmtTime(S.startedAt)], ['Esportata', fmtTime(snap.exportedAt)],
      ['Giudici', J.list.map((j) => j.name).join(', ')],
      ['Punti per SÌ', J.points.yes], ['Penalità per NO', J.points.noPenalty], ['Bonus jolly', J.points.jollyBonus],
      ['Jolly', J.jollyScope === 'round' ? 'Uno per giudice per manche' : 'Uno per giudice per tutta la sessione'],
      ['Il jolly vale anche come SÌ', J.jollyAsYes ? 'Sì' : 'No'],
      ['Punti dei giudici anche alla squadra', J.teamSum ? 'Sì' : 'No'],
      ['Finale: peso giudici / televoto', `${snap.final.weightJudges}% / ${100 - snap.final.weightJudges}%`],
      ['Partecipanti', snap.leaderboard.entries.length], ['Giudizi', J.history.length], ['Votazioni', snap.voteHistory.length],
      ['Variazioni di punteggio registrate', ledger.length],
      ['Biglietti della lotteria', snap.lottery ? snap.lottery.tickets.length : 0], ['Estrazioni', snap.lottery ? snap.lottery.draws.length : 0],
      ['File da ricaricare in LiveGFX', baseName(S) + '.json'],
    ],
  };

  const entries = [...snap.leaderboard.entries].sort((a, b) => b.score - a.score);
  let rank = 0;
  const classifica = {
    name: 'Classifica',
    columns: [{ header: 'Pos.', width: 6 }, { header: 'Nome', width: 28 }, { header: 'Dettaglio', width: 20 }, { header: 'Squadra', width: 18 },
      { header: 'Totale', width: 10, bold: true }, { header: 'Giudici', width: 10 }, { header: 'Jolly', width: 9 }, { header: 'Quiz', width: 9 },
      { header: 'Manuali', width: 10 }, { header: 'Azzeramenti e correzioni', width: 14 }, { header: 'Non registrati', width: 14 }],
    rows: entries.map((e, i) => {
      if (i === 0 || e.score !== entries[i - 1].score) rank = i + 1;
      const b = bySrc('entry', e.id);
      const known = Object.values(b).reduce((t, x) => t + x, 0);
      return [rank, e.name, e.sub || '', teamName(e.teamId), e.score, b.giudici || 0, b.jolly || 0, b.quiz || 0, b.manuale || 0,
        (b.azzeramento || 0) + (b.correzione || 0), e.score - known];
    }),
  };

  const squadre = {
    name: 'Squadre',
    columns: [{ header: 'Squadra', width: 20 }, { header: 'Colore', width: 10 }, { header: 'Totale', width: 10, bold: true }, { header: 'Membri', width: 9 },
      { header: 'Da giudici e jolly', width: 16 }, { header: 'Manuali', width: 10 }, { header: 'Altro / non registrati', width: 18 }],
    rows: teams.map((t) => {
      const b = bySrc('team', t.id);
      const fromJ = (b.giudici || 0) + (b.jolly || 0);
      return [t.name, t.color, t.score, snap.leaderboard.entries.filter((e) => e.teamId === t.id).length, fromJ, b.manuale || 0, t.score - fromJ - (b.manuale || 0)];
    }),
  };

  // Una colonna per ogni giudice che compare nei giudizi (anche se poi è stato rimosso)
  const judgeCols = [];
  for (const j of J.list) judgeCols.push({ id: j.id, name: j.name });
  for (const h of J.history) for (const x of h.judges) if (!judgeCols.some((c) => c.id === x.id)) judgeCols.push({ id: x.id, name: x.name });
  const giudizi = {
    name: 'Giudizi',
    columns: [{ header: 'Orario', width: 20 }, { header: 'Manche', width: 8 }, { header: 'Nome manche', width: 14 }, { header: 'Candidato', width: 26 },
      { header: 'Squadra', width: 16 }, ...judgeCols.map((c) => ({ header: c.name, width: 14 })),
      { header: 'SÌ', width: 6 }, { header: 'NO', width: 6 }, { header: 'Jolly da', width: 18 }, { header: 'Punti base', width: 10 },
      { header: 'Bonus jolly', width: 11 }, { header: 'Totale', width: 9, bold: true }],
    rows: J.history.map((h) => {
      const cells = judgeCols.map((c) => {
        const x = h.judges.find((y) => y.id === c.id);
        if (!x) return '';
        return (x.v === 'yes' ? 'SÌ' : x.v === 'no' ? 'NO' : '—') + (x.jolly ? ' + JOLLY' : '');
      });
      return [fmtTime(h.at), h.round, h.roundName || '', h.name, h.teamName || teamName(h.teamId), ...cells, h.yes, h.no,
        h.judges.filter((x) => x.jolly).map((x) => x.name).join(', '), h.base, h.bonus, h.points];
    }),
  };

  const tvRows = [];
  for (const v of snap.voteHistory) {
    const tot = v.options.reduce((t, o) => t + o.count, 0);
    for (const o of v.options) {
      tvRows.push([fmtTime(v.openedAt), fmtTime(v.closedAt), v.question, v.mode === 'hands' ? 'Alzata di mano' : 'Telefono', o.text, o.count,
        tot ? Math.round(o.count / tot * 10000) / 100 : 0, v.mode === 'hands' ? tot : v.voters, v.id === snap.final.voteId ? 'Sì' : '']);
    }
  }
  const televoti = {
    name: 'Televoti',
    columns: [{ header: 'Apertura', width: 20 }, { header: 'Chiusura', width: 20 }, { header: 'Domanda', width: 34 }, { header: 'Modalità', width: 14 },
      { header: 'Opzione', width: 24 }, { header: 'Voti', width: 8, bold: true }, { header: '%', width: 8, decimals: true }, { header: 'Votanti totali', width: 13 },
      { header: 'Televoto della finale', width: 12 }],
    rows: tvRows,
  };

  const res = snap.final.results;
  const finale = {
    name: 'Finale',
    columns: [{ header: 'Pos.', width: 6 }, { header: 'Finalista', width: 26 }, { header: 'Punti giudici', width: 13 }, { header: '% giudici', width: 10, decimals: true },
      { header: 'Voti', width: 8 }, { header: '% televoto', width: 11, decimals: true }, { header: 'Peso giudici', width: 11 },
      { header: 'Peso televoto', width: 12 }, { header: 'Totale ponderato', width: 15, decimals: true, bold: true }],
    rows: res ? res.rows.map((r) => [r.rank, r.name, r.judgePts, r.judgePct, r.votes, r.votePct, res.weightJudges + '%', res.weightVote + '%', r.total]) : [],
  };

  const registro = {
    name: 'Registro punti',
    columns: [{ header: 'Orario', width: 20 }, { header: 'Tipo', width: 12 }, { header: 'Nome', width: 26 }, { header: 'Variazione', width: 11, bold: true },
      { header: 'Origine', width: 14 }],
    rows: ledger.map((l) => [fmtTime(l.at), l.kind === 'team' ? 'Squadra' : 'Candidato', l.name, l.delta, SRC_LABEL[l.src] || l.src]),
  };

  const LT = snap.lottery || { tickets: [], draws: [] };
  const biglietti = {
    name: 'Biglietti',
    columns: [{ header: 'Numero', width: 9, bold: true }, { header: 'Nickname', width: 24 }, { header: 'Nickname automatico', width: 12 },
      { header: 'Orario', width: 20 }, { header: 'Codice di controllo', width: 12 }, { header: 'Estratto', width: 9 }, { header: 'Annullato', width: 10 }],
    rows: LT.tickets.map((t) => [t.n, t.name, t.auto ? 'Sì' : '', fmtTime(t.at), t.code, t.won ? 'Sì' : '', t.off ? 'Sì' : '']),
  };
  const estrazioni = {
    name: 'Estrazioni',
    columns: [{ header: '#', width: 5 }, { header: 'Orario', width: 20 }, { header: 'Numero', width: 9, bold: true }, { header: 'Nickname', width: 24 },
      { header: 'Animazione', width: 11 }, { header: 'Aggiunto in classifica', width: 12 }],
    rows: LT.draws.map((d, i) => [i + 1, fmtTime(d.at), d.n, d.name, d.mode === 'wheel' ? 'Ruota' : 'Busta', d.entryId ? 'Sì' : '']),
  };

  return [riepilogo, classifica, squadre, giudizi, televoti, finale, biglietti, estrazioni, registro];
}

function createSessions(dataDir) {
  const dir = path.join(dataDir, 'sessioni');
  fs.mkdirSync(dir, { recursive: true });

  function writeAtomic(file, buf) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
  }
  // Salva .json e .xlsx della sessione corrente
  function save(state) {
    const snap = sessionSnapshot(state, Date.now());
    const base = baseName(snap.session);
    // se la sessione è stata rinominata, il file con il vecchio nome (stesso id) viene sostituito
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('_' + snap.session.id + '.json') || f.endsWith('_' + snap.session.id + '.xlsx')) {
        if (!f.startsWith(base + '.')) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* */ } }
      }
    }
    writeAtomic(path.join(dir, base + '.json'), JSON.stringify(snap, null, 1));
    writeAtomic(path.join(dir, base + '.xlsx'), buildXlsx(buildSheets(snap)));
    return { base, json: base + '.json', xlsx: base + '.xlsx' };
  }
  function list() {
    const out = [];
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const base = f.slice(0, -5);
      if (!FILE_RE.test(base)) continue;
      try {
        const st = fs.statSync(path.join(dir, f));
        let meta = {};
        try { const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); meta = { name: j.session && j.session.name, startedAt: j.session && j.session.startedAt, id: j.session && j.session.id, exportedAt: j.exportedAt, entries: j.leaderboard && j.leaderboard.entries.length, judgments: j.judges && j.judges.history.length }; } catch { meta = { broken: true }; }
        out.push({ base, size: st.size, xlsx: fs.existsSync(path.join(dir, base + '.xlsx')), ...meta });
      } catch { /* file sparito */ }
    }
    return out.sort((a, b) => (b.exportedAt || 0) - (a.exportedAt || 0));
  }
  function filePath(base, ext) {
    if (!FILE_RE.test(String(base)) || !['json', 'xlsx'].includes(ext)) return null;
    const full = path.join(dir, base + '.' + ext);
    return fs.existsSync(full) ? full : null;
  }
  function read(base) {
    const f = filePath(base, 'json');
    if (!f) throw new Error('Sessione non trovata');
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  }
  return { dir, save, list, filePath, read };
}

module.exports = { createSessions, buildSheets, baseName, fmtTime };
