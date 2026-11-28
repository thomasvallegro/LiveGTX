// Registro dei punti: ogni variazione di punteggio lascia una riga, così l'export
// della sessione può dire da dove arrivano i punti (manuali, quiz, giudici, jolly…).
'use strict';

const LEDGER_MAX = 5000;
const SOURCES = ['manuale', 'quiz', 'giudici', 'jolly', 'azzeramento', 'correzione'];

// kind: 'entry' (partecipante in classifica) | 'team' (squadra)
function addPoints(s, now, kind, target, delta, src) {
  const d = Number(delta) || 0;
  if (!target) return;
  target.score = (Number(target.score) || 0) + d;
  logPoints(s, now, kind, target, d, src);
}
function logPoints(s, now, kind, target, delta, src) {
  const d = Number(delta) || 0;
  if (!d || !target) return;
  if (!Array.isArray(s.ledger)) s.ledger = [];
  s.ledger.push({ at: now, kind, id: target.id, name: String(target.name || ''), delta: d, src: SOURCES.includes(src) ? src : 'manuale' });
  if (s.ledger.length > LEDGER_MAX) s.ledger.splice(0, s.ledger.length - LEDGER_MAX);
}

module.exports = { addPoints, logPoints, LEDGER_MAX, SOURCES };
