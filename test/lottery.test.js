// Test della lotteria a numerino: npm test
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createInitialState, applyAction, viewFor } = require('../lib/state');
const { phoneView } = require('../lib/lottery');
const { sessionSnapshot } = require('../lib/judges');

let now = 1_700_000_000_000;
const run = (s, ...as) => { for (const a of as) s = applyAction(s, a, now += 1000); return s; };
const tok = (i) => 'ab'.repeat(8) + String(i).padStart(4, '0');
function withTickets(n, open = true) {
  let s = run(createInitialState(), { type: 'lot.open' });
  for (let i = 1; i <= n; i++) s = run(s, { type: 'lot.join', tok: tok(i), name: i === 2 ? 'Thomas' : '' });
  if (!open) s = run(s, { type: 'lot.close' });
  return s;
}

test('numeri in ordine di arrivo, uno per telefono', () => {
  let s = withTickets(5);
  assert.deepEqual(s.lottery.tickets.map((t) => t.n), [1, 2, 3, 4, 5]);
  s = run(s, { type: 'lot.join', tok: tok(3) });              // stesso telefono: nessun nuovo numero
  assert.equal(s.lottery.tickets.length, 5);
  assert.equal(s.lottery.tickets[1].name, 'Thomas');
  assert.ok(s.lottery.tickets[0].auto && /^\S+ \S+$/.test(s.lottery.tickets[0].name));   // nickname automatico
  assert.ok(s.lottery.tickets.every((t) => /^[A-Z0-9]{4}$/.test(t.code)));
});

test('iscrizioni chiuse: niente nuovi numeri', () => {
  const s = withTickets(2, false);
  assert.throws(() => run(s, { type: 'lot.join', tok: tok(9) }), /chiuse/);
});

test('nickname doppi diventano unici', () => {
  let s = run(createInitialState(), { type: 'lot.open' });
  s = run(s, { type: 'lot.join', tok: tok(1), name: 'Luca' }, { type: 'lot.join', tok: tok(2), name: 'luca' });
  assert.deepEqual(s.lottery.tickets.map((t) => t.name), ['Luca', 'luca 2']);
});

test('estrazione: il vincitore esce dal gioco ed entra in classifica', () => {
  let s = withTickets(3);
  const seen = new Set();
  for (let k = 0; k < 3; k++) { now += 10000; s = run(s, { type: 'lot.draw', mode: 'envelope' }); seen.add(s.lottery.draw.n); }
  assert.equal(seen.size, 3);                                 // tre estrazioni, tre numeri diversi
  assert.equal(s.leaderboard.entries.length, 3);
  assert.match(s.leaderboard.entries[0].sub, /^Biglietto n\. \d+$/);
  now += 10000;
  assert.throws(() => run(s, { type: 'lot.draw' }), /Nessun biglietto in gioco/);
});

test('biglietto annullato non viene mai estratto', () => {
  let s = withTickets(2);
  s = run(s, { type: 'lot.cancel', n: 1 });
  for (let k = 0; k < 1; k++) { now += 10000; s = run(s, { type: 'lot.draw' }); }
  assert.equal(s.lottery.draw.n, 2);
});

test('ruota solo fino a 40 biglietti in gioco', () => {
  let s = withTickets(41);
  assert.throws(() => run(s, { type: 'lot.draw', mode: 'wheel' }), /illeggibile/);
  s = run(s, { type: 'lot.cancel', n: 41 }, { type: 'lot.draw', mode: 'wheel' });
  assert.equal(s.wheel.items.length, 40);
  assert.equal(s.wheel.spin.itemId, 'lot' + s.lottery.draw.n);   // la ruota si ferma sul numero estratto
});

test('annulla estrazione: il biglietto torna in gioco e lascia la classifica', () => {
  let s = withTickets(3);
  s = run(s, { type: 'lot.draw' });
  const n = s.lottery.draw.n;
  now += 10000;
  s = run(s, { type: 'lot.undo' });
  assert.equal(s.lottery.tickets.find((t) => t.n === n).won, false);
  assert.equal(s.leaderboard.entries.length, 0);
});

test('il telefono non conosce il numero estratto prima della fine dell\'animazione', () => {
  let s = withTickets(3);
  s = run(s, { type: 'lot.draw' });
  const d = s.lottery.draw;
  const during = phoneView(s, tok(1), d.at + 1000);
  assert.equal(during.draw.n, undefined);
  assert.equal(during.ticket.won, false);
  const after = phoneView(s, s.lottery.tickets.find((t) => t.n === d.n).tok, d.at + d.duration + 1);
  assert.equal(after.draw.mine, true);
  assert.equal(after.ticket.won, true);
});

test('le grafiche non ricevono codici né impronte dei telefoni', () => {
  const s = withTickets(3);
  const pub = viewFor(s, null).lottery;
  assert.equal(pub.tickets.length, 0);
  assert.equal(pub.count, 3);
  const adm = viewFor(s, 'admin').lottery;
  assert.ok(adm.tickets[0].code && adm.tickets[0].tok === undefined);
});

test('sessione: nuova sessione riparte da 1, il salvataggio conserva i biglietti', () => {
  let s = withTickets(3);
  s = run(s, { type: 'lot.draw' });
  const snap = JSON.parse(JSON.stringify(sessionSnapshot(s, now)));
  s = run(s, { type: 'session.new', name: 'Altra' });
  assert.equal(s.lottery.tickets.length, 0);
  s = run(s, { type: 'lot.open' }, { type: 'lot.join', tok: tok(7) });
  assert.equal(s.lottery.tickets[0].n, 1);
  const r = run(createInitialState(), { type: 'session.restore', data: snap });
  assert.equal(r.lottery.tickets.length, 3);
  assert.equal(r.lottery.next, 4);
  assert.equal(r.lottery.draws.length, 1);
  assert.equal(phoneView(r, tok(1), now).ticket.n, 1);         // chi torna con lo stesso telefono ritrova il suo numero
});
