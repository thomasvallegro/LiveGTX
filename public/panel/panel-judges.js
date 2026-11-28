// Pannello: scheda Giudici (giudizio, jolly, manche, finale) e scheda Sessione (salva, carica, .xlsx)
(function () {
  const L = window.LG;
  const { $, esc, send, toast } = L;
  let online = new Set(), lanBase = '', lastQr = '', fnPicked = null, fnKey = '', sessList = null;

  fetch('/api/info').then((r) => r.json()).then((info) => {
    const lan = info.addresses.find((a) => !a.tailscale) || info.addresses[0];
    lanBase = lan ? `http://${lan.ip}:${info.port}/g` : `${location.origin}/g`;
    render();
  }).catch(() => { lanBase = `${location.origin}/g`; });
  // Con il voto online attivo i giudici entrano da internet (qualsiasi rete); altrimenti solo dalla rete locale
  const tunnelOn = () => L.tunnel && L.tunnel.status === 'online' && L.tunnel.url;
  const judgeBase = () => (tunnelOn() ? L.tunnel.url.replace(/\/$/, '') + '/g' : lanBase);

  // Stesso calcolo del server (lib/judges.js → computeScore), solo per l'anteprima
  function preview(J, cur) {
    let y = 0, n = 0, miss = 0;
    for (const j of J.list) {
      let v = cur.verdicts[j.id] || null;
      if (cur.jolly.includes(j.id) && J.jollyAsYes) v = 'yes';
      if (v === 'yes') y++; else if (v === 'no') n++; else miss++;
    }
    const base = y * J.points.yes - n * J.points.noPenalty, bonus = cur.jolly.length * J.points.jollyBonus;
    return { y, n, miss, base, bonus, total: base + bonus };
  }
  const jollyFree = (J, j) => (J.jollyScope === 'round' ? j.jollyRound !== J.round : !j.jollyUsed);

  function setCfg(sel, value) {
    const el = document.querySelector(sel);
    if (el && document.activeElement !== el && value !== undefined) el.value = String(value);
  }

  function render() {
    const S = L.S; if (!S || !S.judges) return;
    const J = S.judges, F = S.final, cur = J.current, admin = L.role === 'admin';

    // regole e campi
    setCfg('[data-cfg="judges.config:yes"]', J.points.yes);
    setCfg('[data-cfg="judges.config:noPenalty"]', J.points.noPenalty);
    setCfg('[data-cfg="judges.config:jollyBonus"]', J.points.jollyBonus);
    setCfg('[data-cfg="judges.config:jollyScope"]', J.jollyScope);
    setCfg('[data-cfg="judges.config:jollyAsYes"]', J.jollyAsYes);
    setCfg('[data-cfg="judges.config:teamSum"]', J.teamSum);
    setCfg('[data-cfg="judges.config:title"]', J.title);
    setCfg('[data-cfg="final.config:weightJudges"]', F.weightJudges);
    setCfg('[data-cfg="final.config:title"]', F.title);
    setCfg('[data-cfg="session.rename:name"]', S.session.name);
    $('#jdRound').textContent = J.round + (J.roundName ? ' · ' + J.roundName : '');

    // scelta del candidato
    const sel = $('#jdEntry'), keep = sel.value || (cur && cur.entryId) || '';
    const teamOf = (e) => (S.scoreboard.teams.find((t) => t.id === e.teamId) || {}).name;
    sel.innerHTML = S.leaderboard.entries.length
      ? S.leaderboard.entries.map((e) => `<option value="${e.id}">${esc(e.name)}${teamOf(e) ? ' · ' + esc(teamOf(e)) : ''}</option>`).join('')
      : '<option value="">Aggiungi prima i partecipanti nella scheda Classifica</option>';
    if (keep && S.leaderboard.entries.some((e) => e.id === keep)) sel.value = keep;

    // giudizio in corso
    const live = $('#jdLive');
    if (!J.list.length) live.innerHTML = '<div class="empty">Nessun giudice. Aggiungili qui sotto: ognuno riceve un codice personale.</div>';
    else if (!cur) live.innerHTML = '<div class="empty">Nessun candidato in giudizio. Sceglilo qui sotto e premi “Inizia”.</div>';
    else {
      const p = cur.revealed && cur.score ? { y: cur.score.yes, n: cur.score.no, miss: cur.score.missing, base: cur.score.base, bonus: cur.score.bonus, total: cur.score.total } : preview(J, cur);
      live.innerHTML = `<div class="jd-head"><div><div class="sub">${cur.revealed ? 'RIVELATO' : 'IN GIUDIZIO'} · manche ${cur.round}</div>
          <div class="jd-name">${esc(cur.name)}</div></div>
          <div class="jd-pts num">${p.total}<small> pt${cur.revealed ? '' : ' (anteprima)'}</small></div></div>
        <div class="sub" style="margin:4px 0 10px">${p.y} SÌ × ${J.points.yes}${J.points.noPenalty ? ` − ${p.n} NO × ${J.points.noPenalty}` : ` · ${p.n} NO (0 punti)`}${p.bonus ? ` + jolly ${p.bonus}` : ''}${p.miss ? ` · <b style="color:var(--yellow)">${p.miss} ancora da votare</b>` : ''}</div>
        <div class="jd-grid">${J.list.map((j) => {
          const v = cur.jolly.includes(j.id) && J.jollyAsYes ? 'yes' : cur.verdicts[j.id];
          const hasJ = cur.jolly.includes(j.id), free = jollyFree(J, j);
          return `<div class="jd-j ${v || ''}${hasJ ? ' jolly' : ''}">
            <div class="jd-jn"><i class="dot ${online.has(j.id) ? 'on' : ''}" title="${online.has(j.id) ? 'Telefono collegato' : 'Telefono non collegato'}"></i>${esc(j.name)}${hasJ ? ' ★' : ''}</div>
            <div class="jd-jv">${v === 'yes' ? 'SÌ' : v === 'no' ? 'NO' : '—'}</div>
            ${cur.revealed ? '' : `<div class="row-btns">
              <button class="btn sm" data-a="judges.verdict" data-judge-id="${j.id}" data-v="yes">SÌ</button>
              <button class="btn sm" data-a="judges.verdict" data-judge-id="${j.id}" data-v="no">NO</button>
              ${hasJ ? (admin ? `<button class="btn sm" data-a="judges.jollyCancel" data-judge-id="${j.id}" data-confirm="Annullare il jolly di ${esc(j.name)}?">✕ jolly</button>` : '')
                : `<button class="btn sm" data-a="judges.jolly" data-judge-id="${j.id}" ${free ? '' : 'disabled'} data-confirm="Jolly di ${esc(j.name)} per ${esc(cur.name)}?">★</button>`}
            </div>`}</div>`;
        }).join('')}</div>`;
    }
    $('#jdReveal').disabled = !cur || cur.revealed;

    // elenco giudici
    $('#jdList').innerHTML = J.list.map((j, i) => `<div class="item jd-item">
        <div class="rank">${i + 1}</div>
        <div><div class="name"><i class="dot ${online.has(j.id) ? 'on' : ''}"></i>${esc(j.name)}</div>
          <div class="sub">Codice <b class="code">${esc(j.code || '······')}</b> · jolly ${jollyFree(J, j) ? 'disponibile' : 'usato'}</div></div>
        <div class="actions">
          <button class="btn sm" data-jqr="${j.id}">QR</button>
          <button class="btn sm" data-jren="${j.id}">✎</button>
          <button class="btn sm" data-a="judges.move" data-id="${j.id}" data-dir="up">↑</button>
          <button class="btn sm" data-a="judges.move" data-id="${j.id}" data-dir="down">↓</button>
          <button class="btn sm" data-a="judges.newCode" data-id="${j.id}" data-confirm="Nuovo codice per ${esc(j.name)}? Il telefono collegato dovrà rientrare.">Nuovo codice</button>
          <span class="spacer"></span>
          <button class="btn sm danger" data-a="judges.remove" data-id="${j.id}" data-confirm="Rimuovere ${esc(j.name)}?">✕</button>
        </div></div>`).join('') || '<div class="empty">Nessun giudice</div>';
    $('#jdUrl').innerHTML = tunnelOn()
      ? `<b>${esc(judgeBase())}</b> — online, da qualsiasi rete`
      : `<b>${esc(lanBase || '…')}</b> — solo dalla rete del Mac. Per farli votare da qualsiasi rete <button class="btn sm" data-a="tunnel.start">🌐 Attiva il collegamento online</button> (lo stesso del televoto)`;
    if (lastQr) { const j = J.list.find((x) => x.id === lastQr); if (j && j.code) drawQr(j); }

    // finale
    const ids = S.leaderboard.entries.map((e) => e.id).join('|') + '#' + F.entries.join('|');
    if (ids !== fnKey) { fnKey = ids; fnPicked = new Set(F.entries); }
    $('#fnPick').innerHTML = S.leaderboard.entries.map((e) => `<label class="chk"><input type="checkbox" data-fn="${e.id}" ${fnPicked.has(e.id) ? 'checked' : ''}>${esc(e.name)}</label>`).join('')
      || '<div class="empty">Nessun partecipante</div>';
    const vOk = F.voteId && (S.vote.id === F.voteId || (S.voteHistory || []).some((h) => h.id === F.voteId));
    $('#fnInfo').innerHTML = F.entries.length
      ? `Finalisti: <b>${F.entries.length}</b> · giudizi contati: manche <b>${F.round}</b> · televoto: ${F.voteId ? (vOk ? (S.vote.id === F.voteId ? `pronto nella scheda Televoto (${S.vote.open ? 'aperto' : S.vote.closedAt ? 'chiuso' : 'da aprire'})` : 'chiuso e salvato') : 'non trovato') : 'non ancora preparato'}`
        + `<br>Formula: totale = ${F.weightJudges}% × quota punti giudici + ${100 - F.weightJudges}% × quota voti (quote calcolate tra i finalisti).`
      : 'Scegli i finalisti e confermali. I punti dei giudici contati sono quelli della manche in corso al momento della conferma.';
    const R = F.results;
    $('#fnRes').innerHTML = R ? `<table class="fn-table"><tr><th>#</th><th>Finalista</th><th>Pt giudici</th><th>% giudici</th><th>Voti</th><th>% televoto</th><th>Totale</th></tr>
      ${R.rows.map((r) => `<tr${r.rank === 1 ? ' class="win"' : ''}><td>${r.rank}</td><td>${esc(r.name)}</td><td>${r.judgePts}</td><td>${r.judgePct}</td><td>${r.votes}</td><td>${r.votePct}</td><td><b>${r.total}</b></td></tr>`).join('')}</table>` : '';

    // storico
    $('#jdHist').innerHTML = [...J.history].reverse().slice(0, 12).map((h) => `<div class="item">
      <div class="rank">${h.round}</div>
      <div><div class="name">${esc(h.name)}</div><div class="sub">${h.judges.map((x) => esc(x.name) + ' ' + (x.v === 'yes' ? 'SÌ' : x.v === 'no' ? 'NO' : '—') + (x.jolly ? '★' : '')).join(' · ')}</div></div>
      <div class="score num">${h.points}</div></div>`).join('') || '<div class="empty">Ancora nessun giudizio</div>';

    // sessione
    $('#ssInfo').textContent = `Iniziata il ${new Date(S.session.startedAt).toLocaleString('it-IT')} · ${S.ledgerCount || 0} variazioni di punteggio registrate · ${J.history.length} giudizi`;
  }

  function showQr(j) {
    if (lastQr === j.id) { $('#jdQr').innerHTML = ''; lastQr = ''; qrDrawn = ''; return; }
    lastQr = j.id;
    drawQr(j);
  }
  let qrDrawn = '';
  function drawQr(j) {
    const url = judgeBase() + '?c=' + encodeURIComponent(j.code);
    if (qrDrawn === url) return;
    qrDrawn = url;
    const q = qrcode(0, 'M'); q.addData(url); q.make();
    $('#jdQr').innerHTML = `<div class="qr">${q.createSvgTag({ cellSize: 5, margin: 2, scalable: true })}</div>
      <div><b>${esc(j.name)}</b><div class="sub" style="color:var(--dim);font-size:13px">Il giudice inquadra il QR ed entra subito${tunnelOn() ? ', da qualsiasi rete' : ' (deve essere sulla rete del Mac)'}.<br>${esc(url)}</div></div>`;
  }

  // ---------- Eventi ----------
  document.addEventListener('click', async (e) => {
    const S = L.S; if (!S) return;
    const qr = e.target.closest('[data-jqr]');
    if (qr) { const j = S.judges.list.find((x) => x.id === qr.dataset.jqr); if (j) showQr(j); return; }
    const ren = e.target.closest('[data-jren]');
    if (ren) {
      const j = S.judges.list.find((x) => x.id === ren.dataset.jren); if (!j) return;
      const d = await L.dialog('Nome del giudice', [{ name: 'name', label: 'Nome', value: j.name }]);
      if (d) send({ type: 'judges.rename', id: j.id, name: d.name });
    }
  });
  document.addEventListener('change', (e) => {
    const c = e.target.closest('[data-fn]'); if (!c) return;
    if (c.checked) fnPicked.add(c.dataset.fn); else fnPicked.delete(c.dataset.fn);
  });
  $('#jdStart').addEventListener('click', async () => {
    const id = $('#jdEntry').value; if (!id) return;
    let r = await send({ type: 'judges.start', entryId: id });
    if (!r.ok && /non è stato rivelato/.test(r.error || '') && confirm(r.error + '. Passare comunque al nuovo candidato? I voti non rivelati si perdono.')) {
      r = await send({ type: 'judges.start', entryId: id, force: true });
    }
  });
  $('#jdNextRound').addEventListener('click', async () => {
    const r = await send({ type: 'judges.round', name: $('#jdRoundName').value });
    if (r.ok) $('#jdRoundName').value = '';
  });
  $('#jdAdd').addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await send({ type: 'judges.add', name: e.target.name.value });
    if (r.ok) e.target.reset();
  });
  $('#fnSetup').addEventListener('click', () => send({ type: 'final.setup', entryIds: [...fnPicked] }));

  // ---------- Sessioni (HTTP con il PIN regia nell'header) ----------
  async function api(path, opts = {}) {
    const r = await fetch(path, { ...opts, headers: { 'X-Pin': L.pin || '', ...(opts.headers || {}) } });
    const ct = r.headers.get('content-type') || '';
    if (!ct.includes('json')) return { ok: r.ok, blob: await r.blob() };
    const j = await r.json(); if (!j.ok) toast(j.error || 'Errore', true);
    return j;
  }
  async function loadList() {
    if (L.role !== 'admin') return;
    const r = await api('/api/sessions');
    if (!r.ok) return;
    sessList = r.list;
    $('#ssList').innerHTML = r.list.map((x) => `<div class="item">
      <div class="rank">${x.id === r.current.id ? '●' : ''}</div>
      <div><div class="name">${esc(x.name || x.base)}${x.id === r.current.id ? ' <span class="sub">(in corso)</span>' : ''}</div>
        <div class="sub">${x.startedAt ? new Date(x.startedAt).toLocaleString('it-IT') : ''} · salvata ${x.exportedAt ? new Date(x.exportedAt).toLocaleTimeString('it-IT') : '?'} · ${x.entries ?? 0} partecipanti · ${x.judgments ?? 0} giudizi</div></div>
      <div class="actions">
        <button class="btn sm" data-ssdl="${x.base}" data-ext="xlsx" ${x.xlsx ? '' : 'disabled'}>⬇ .xlsx</button>
        <button class="btn sm" data-ssdl="${x.base}" data-ext="json">⬇ .json</button>
        <span class="spacer"></span>
        ${x.id === r.current.id ? '' : `<button class="btn sm primary" data-ssload="${x.base}">Carica</button>`}
      </div></div>`).join('') || '<div class="empty">Nessuna sessione salvata</div>';
    $('#ssList').insertAdjacentHTML('beforeend', `<div class="sub" style="color:var(--dim);font-size:13px">Cartella sul Mac: <code>${esc(r.dir)}</code></div>`);
  }
  $('#tabs').addEventListener('click', (e) => { if (e.target.closest('[data-tab="ss"]')) loadList(); });
  try { if (localStorage.getItem('livegfx.tab') === 'ss') setTimeout(loadList, 800); } catch { /* */ }
  $('#ssSave').addEventListener('click', async () => { const r = await api('/api/sessions/save', { method: 'POST' }); if (r.ok) { toast('Salvata: ' + r.xlsx); loadList(); } });
  $('#ssNew').addEventListener('click', async () => {
    const d = await L.dialog('Nuova sessione', [{ name: 'name', label: 'Nome', value: '' },
      { name: 'keep', label: 'Partecipanti', value: 'people', options: [['people', 'Tieni i partecipanti (punti a zero)'], ['none', 'Classifica vuota']] }]);
    if (!d) return;
    const r = await send({ type: 'session.new', name: d.name, keep: d.keep });
    if (r.ok) { toast('Sessione precedente salvata, nuova sessione iniziata'); loadList(); }
  });
  $('#ssList').addEventListener('click', async (e) => {
    const dl = e.target.closest('[data-ssdl]');
    if (dl) {
      const r = await api(`/api/sessions/file?base=${encodeURIComponent(dl.dataset.ssdl)}&ext=${dl.dataset.ext}`);
      if (r.blob) { const a = document.createElement('a'); a.href = URL.createObjectURL(r.blob); a.download = dl.dataset.ssdl + '.' + dl.dataset.ext; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
      return;
    }
    const ld = e.target.closest('[data-ssload]');
    if (ld && confirm('Caricare questa sessione? Quella in corso viene salvata prima, poi classifica, squadre, giudici e storico vengono sostituiti.')) {
      const r = await api('/api/sessions/load?base=' + encodeURIComponent(ld.dataset.ssload), { method: 'POST' });
      if (r.ok) { toast('Sessione caricata'); loadList(); }
    }
  });
  $('#ssImport').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    if (!confirm(`Caricare "${f.name}"? La sessione in corso viene salvata prima.`)) return;
    const r = await api('/api/sessions/load', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: await f.text() });
    if (r.ok) { toast('Sessione caricata'); loadList(); }
  });

  window.LGJudges = { render, online(ids) { online = new Set(ids); render(); } };
})();
