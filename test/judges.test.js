// Test del motore di stato: giudici, jolly, finale, registro punti, sessioni, filtro per ruolo.
// Si lanciano con:  npm test   (usa node:test, già incluso in Node: nessuna dipendenza)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createInitialState, applyAction, viewFor } = require('../lib/state');
const { cleanSession, sessionSnapshot } = require('../lib/judges');

let now = 1_700_000_000_000;
function run(s, ...actions) { for (const a of actions) s = applyAction(s, a, now += 1000); return s; }

// Evento tipo: 4 giudici, 3 candidati, 2 squadre
function setup(extra = []) {
  let s = createInitialState();
  const [tA, tB] = s.scoreboard.teams;
  s = run(s, { type: 'lb.add', name: 'Anna', teamId: tA.id }, { type: 'lb.add', name: 'Bruno', teamId: tB.id }, { type: 'lb.add', name: 'Carla' });
  for (const n of ['G1', 'G2', 'G3', 'G4']) s = run(s, { type: 'judges.add', name: n });
  s = run(s, ...extra);
  const ent = Object.fromEntries(s.leaderboard.entries.map((e) => [e.name, e]));
  const jd = s.judges.list.map((j) => j.id);
  return { s, ent, jd, tA, tB };
}
function judge(s, entryId, verdicts, jollyBy = []) {
  s = run(s, { type: 'judges.start', entryId });
  s.judges.list.forEach((j, i) => { if (verdicts[i]) s = run(s, { type: 'judges.verdict', judgeId: j.id, v: verdicts[i] }); });
  for (const i of jollyBy) s = run(s, { type: 'judges.jolly', judgeId: s.judges.list[i].id });
  return run(s, { type: 'judges.reveal' });
}
const score = (s, name) => s.leaderboard.entries.find((e) => e.name === name).score;

test('ogni SÌ vale gli stessi punti, il NO azzera i punti di quel giudice', () => {
  let { s, ent } = setup();
  s = judge(s, ent.Anna.id, ['yes', 'yes', 'yes', 'no']);
  assert.equal(score(s, 'Anna'), 30);              // 3 × 10, il NO vale 0
  assert.equal(s.judges.history.at(-1).points, 30);
});

test('penalità del NO (opzione): ogni NO toglie n punti', () => {
  let { s, ent } = setup([{ type: 'judges.config', noPenalty: 5 }]);
  s = judge(s, ent.Anna.id, ['yes', 'yes', 'yes', 'no']);
  assert.equal(score(s, 'Anna'), 25);              // 30 − 5
});

test('il jolly dà il bonus e conta come SÌ; una sola volta per sessione', () => {
  let { s, ent } = setup();
  s = judge(s, ent.Anna.id, ['yes', 'no', 'no', 'no'], [1]);   // G2 dice NO ma poi usa il jolly
  assert.equal(score(s, 'Anna'), 2 * 10 + 20);
  s = run(s, { type: 'judges.start', entryId: ent.Bruno.id });
  assert.throws(() => run(s, { type: 'judges.jolly', judgeId: s.judges.list[1].id }), /già usato il jolly/);
});

test('jolly per manche (opzione): torna disponibile alla manche successiva', () => {
  let { s, ent } = setup([{ type: 'judges.config', jollyScope: 'round' }]);
  s = judge(s, ent.Anna.id, ['yes', 'yes', 'yes', 'yes'], [0]);
  s = run(s, { type: 'judges.start', entryId: ent.Bruno.id });
  assert.throws(() => run(s, { type: 'judges.jolly', judgeId: s.judges.list[0].id }), /in questa manche/);
  s = run(s, { type: 'judges.clear' }, { type: 'judges.round' });
  s = judge(s, ent.Bruno.id, ['no', 'no', 'no', 'no'], [0]);
  assert.equal(score(s, 'Bruno'), 10 + 20);
});

test('rifare il giudizio toglie esattamente i punti dati', () => {
  let { s, ent } = setup();
  s = judge(s, ent.Anna.id, ['yes', 'yes', 'no', 'no'], [0]);
  assert.equal(score(s, 'Anna'), 40);
  s = run(s, { type: 'judges.redo' });
  assert.equal(score(s, 'Anna'), 0);
  assert.equal(s.judges.history.length, 0);
  s = run(s, { type: 'judges.verdict', judgeId: s.judges.list[2].id, v: 'yes' }, { type: 'judges.reveal' });
  assert.equal(score(s, 'Anna'), 50);
});

test('i punti vanno alla squadra solo con l\'opzione attiva', () => {
  let { s, ent, tA } = setup();
  s = judge(s, ent.Anna.id, ['yes', 'yes', 'yes', 'yes']);
  assert.equal(s.scoreboard.teams.find((t) => t.id === tA.id).score, 0);
  s = run(s, { type: 'judges.clear' }, { type: 'judges.config', teamSum: true });
  s = judge(s, ent.Anna.id, ['yes', 'yes', 'no', 'no']);
  assert.equal(s.scoreboard.teams.find((t) => t.id === tA.id).score, 20);
});

test('abbandonare un giudizio non rivelato restituisce il jolly', () => {
  let { s, ent } = setup();
  s = run(s, { type: 'judges.start', entryId: ent.Anna.id }, { type: 'judges.jolly', judgeId: s.judges.list[0].id }, { type: 'judges.clear' });
  assert.equal(s.judges.list[0].jollyUsed, false);
});

test('finale: 65% giudici e 35% televoto, come quote tra i finalisti', () => {
  let { s, ent } = setup();
  s = run(s, { type: 'judges.round', name: 'Finale' });
  s = run(s, { type: 'final.setup', entryIds: [ent.Anna.id, ent.Bruno.id] }, { type: 'final.vote' });
  s = judge(s, ent.Anna.id, ['yes', 'yes', 'yes', 'no']);   // 30
  s = run(s, { type: 'judges.clear' });
  s = judge(s, ent.Bruno.id, ['yes', 'no', 'no', 'no']);    // 10
  // 40 voti: Anna 10, Bruno 30
  const optA = s.vote.options.find((o) => o.entryId === ent.Anna.id), optB = s.vote.options.find((o) => o.entryId === ent.Bruno.id);
  s = run(s, { type: 'vote.open' });
  for (let i = 0; i < 10; i++) s = run(s, { type: 'vote.cast', id: optA.id });
  for (let i = 0; i < 30; i++) s = run(s, { type: 'vote.cast', id: optB.id });
  s = run(s, { type: 'vote.close' }, { type: 'final.compute' });
  const r = Object.fromEntries(s.final.results.rows.map((x) => [x.name, x]));
  assert.equal(r.Anna.judgePct, 75); assert.equal(r.Anna.votePct, 25);
  assert.equal(r.Anna.total, 57.5);                 // 0,65·75 + 0,35·25
  assert.equal(r.Bruno.total, 42.5);                // 0,65·25 + 0,35·75
  assert.equal(s.final.results.rows[0].name, 'Anna');
  assert.equal(r.Anna.total + r.Bruno.total, 100);
});

test('registro punti: ogni origine è separata', () => {
  let { s, ent } = setup();
  s = run(s, { type: 'lb.score', id: ent.Carla.id, delta: 5 });
  s = judge(s, ent.Carla.id, ['yes', 'yes', 'no', 'no'], [3]);
  const srcs = s.ledger.filter((l) => l.id === ent.Carla.id).map((l) => l.src + ':' + l.delta);
  assert.deepEqual(srcs, ['manuale:5', 'giudici:30', 'jolly:20']);   // il jolly di G4 conta come SÌ: 3 SÌ
});

test('le grafiche senza PIN non vedono codici dei giudici né risposte del quiz', () => {
  let { s } = setup([{ type: 'quiz.set', questions: [{ q: 'Capitale?', answers: ['A', 'B', 'C', 'D'], correct: 2 }] }]);
  const pub = viewFor(s, null);
  assert.equal(pub.judges.list[0].code, undefined);
  assert.equal(pub.quiz.questions[0].correct, undefined);
  assert.equal(pub.ledger, undefined);
  assert.ok(viewFor(s, 'admin').judges.list[0].code);
  assert.equal(viewFor(s, 'operator').judges.list[0].code, undefined);
  s = run(s, { type: 'quiz.show' }, { type: 'quiz.select', answer: 2 }, { type: 'quiz.reveal' });
  assert.equal(viewFor(s, null).quiz.questions[0].correct, 2);
});

test('sessione: salvataggio e ricaricamento danno lo stesso risultato', () => {
  let { s, ent } = setup([{ type: 'session.rename', name: 'Talent 2026' }]);
  s = judge(s, ent.Anna.id, ['yes', 'yes', 'no', 'yes'], [0]);
  const snap = JSON.parse(JSON.stringify(sessionSnapshot(s, now)));
  let r = run(createInitialState(), { type: 'session.restore', data: snap });
  assert.equal(r.session.name, 'Talent 2026');
  assert.equal(score(r, 'Anna'), 50);
  assert.equal(r.judges.list[0].jollyUsed, true);
  assert.equal(r.judges.history.length, 1);
  assert.equal(r.ledger.length, s.ledger.length);
  assert.throws(() => cleanSession({ hello: 1 }), /non è una sessione/);
});

test('nuova sessione: azzera punti e jolly, tiene giudici e regole', () => {
  let { s, ent } = setup([{ type: 'judges.config', jollyBonus: 50 }]);
  s = judge(s, ent.Anna.id, ['yes', 'yes', 'yes', 'yes'], [0]);
  s = run(s, { type: 'session.new', name: 'Serata 2', keep: 'people' });
  assert.equal(score(s, 'Anna'), 0);
  assert.equal(s.judges.list.length, 4);
  assert.equal(s.judges.list[0].jollyUsed, false);
  assert.equal(s.judges.points.jollyBonus, 50);
  assert.equal(s.ledger.length, 0);
});
