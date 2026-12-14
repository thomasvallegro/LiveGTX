// Pannello: scheda Lotteria (biglietti numerati, QR, estrazione con popup del numero o ruota)
(function () {
  const L = window.LG;
  const { $, esc, send } = L;
  let search = '', qrUrl = '';

  function setCfg(sel, value) {
    const el = document.querySelector(sel);
    if (el && document.activeElement !== el && value !== undefined) el.value = String(value);
  }
  const time = (ms) => new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  function render() {
    const S = L.S; if (!S || !S.lottery) return;
    const T = S.lottery, admin = L.role === 'admin';
    setCfg('[data-cfg="lot.config:mode"]', T.mode);
    setCfg('[data-cfg="lot.config:title"]', T.title);
    setCfg('[data-cfg="lot.config:toLeaderboard"]', T.toLeaderboard);
    setCfg('[data-cfg="lot.config:showQr"]', T.showQr !== false);
    $('#ltCount').textContent = T.count;
    $('#ltPlay').textContent = T.inPlay;
    $('#ltDrawn').textContent = T.draws.length;
    $('#ltOpen').hidden = T.open; $('#ltClose').hidden = !T.open;
    const url = L.joinUrl ? L.joinUrl() : '';
    const online = L.tunnel && L.tunnel.status === 'online';
    // QR del pubblico (è lo stesso indirizzo del televoto: una sola pagina per voto, biglietto ed estrazioni)
    if (url && url !== qrUrl && window.qrcode) {
      qrUrl = url;
      const q = qrcode(0, 'M'); q.addData(url); q.make();
      $('#ltQr').innerHTML = q.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
    }
    $('#ltUrl').innerHTML = `<b>${esc(url)}</b><br>${online ? '🌐 Online: funziona da qualsiasi rete.' : '<b style="color:var(--yellow)">Collegamento online spento:</b> il QR funziona solo per chi è sulla tua rete.'}<br>Stessa pagina del televoto: il pubblico vede solo ciò che è attivo.`;
    $('#ltTunnel').hidden = online || L.role !== 'admin';
    const wheelOk = T.inPlay >= 2 && T.inPlay <= 40;
    const sel = document.querySelector('[data-cfg="lot.config:mode"]');
    if (sel) sel.options[1].text = `🎡 Ruota (fino a 40 biglietti in gioco${wheelOk ? '' : ' — ora non disponibile'})`;
    const running = T.draw && L.S && (Date.now() < T.draw.at + T.draw.duration + 500);
    $('#ltDraw').disabled = !T.inPlay || running;

    // ultimo estratto: numero, nickname e codice da controllare sul telefono del vincitore
    const d = T.draws[T.draws.length - 1];
    const tk = d && T.tickets.find((t) => t.n === d.n);
    $('#ltWin').innerHTML = d ? `<div class="lt-win">
        <div class="lt-n num">${d.n}</div>
        <div style="flex:1"><div class="sub">ULTIMO ESTRATTO · ${time(d.at)} · ${d.mode === 'wheel' ? 'ruota' : 'popup'}</div>
          <div class="lt-nm">${esc(d.name)}</div>
          ${tk && tk.code ? `<div class="sub">Codice da controllare sul suo telefono: <b class="code">${esc(tk.code)}</b></div>` : ''}
          ${d.entryId ? '<div class="sub">Aggiunto in classifica</div>' : ''}</div>
        ${T.draw ? '<button class="btn sm" data-a="lot.clearDraw" title="Toglie il numero estratto e torna a titolo, iscritti e QR">↩ Torna al QR</button>' : ''}
        ${admin ? `<button class="btn sm" data-a="lot.undo" data-confirm="Annullare l'estrazione del n. ${d.n}? Il biglietto torna in gioco${d.entryId ? ' e viene tolto dalla classifica (se ha 0 punti)' : ''}.">↺ Annulla</button>` : ''}
      </div>` : '<div class="empty">Nessuna estrazione ancora</div>';

    // elenco biglietti
    const q = search.trim().toLowerCase();
    const list = [...T.tickets].reverse().filter((t) => !q || String(t.n) === q || t.name.toLowerCase().includes(q) || (t.code || '').toLowerCase() === q);
    $('#ltList').innerHTML = list.slice(0, 200).map((t) => `<div class="item${t.off ? ' lt-off' : ''}">
        <div class="rank">${t.n}</div>
        <div><div class="name">${esc(t.name)}${t.won ? ' 🏆' : ''}${t.auto ? ' <span class="sub">(automatico)</span>' : ''}</div>
          <div class="sub">${time(t.at)}${t.code ? ' · codice <b class="code">' + esc(t.code) + '</b>' : ''}${t.off ? ' · ANNULLATO' : ''}</div></div>
        <div class="actions">${admin ? (t.off ? `<button class="btn sm" data-a="lot.restore" data-n="${t.n}">Rimetti in gioco</button>`
          : `<button class="btn sm danger" data-a="lot.cancel" data-n="${t.n}" data-confirm="Annullare il biglietto n. ${t.n} (${esc(t.name)})?">Annulla</button>`) : ''}</div>
      </div>`).join('') + (list.length > 200 ? `<div class="empty">… e altri ${list.length - 200}: usa la ricerca</div>` : '')
      || `<div class="empty">${T.tickets.length ? 'Nessun risultato' : 'Nessun biglietto. Apri le iscrizioni: il pubblico prende il numero dalla pagina del televoto.'}</div>`;
  }

  $('#ltCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(qrUrl); L.toast('Link copiato'); } catch { prompt('Copia il link:', qrUrl); }
  });
  $('#ltSearch').addEventListener('input', (e) => { search = e.target.value; render(); });
  $('#ltDraw').addEventListener('click', async () => {
    const S = L.S; if (!S) return;
    const mode = document.querySelector('[data-cfg="lot.config:mode"]').value;
    await send({ type: 'lot.draw', mode });
  });
  setInterval(render, 1000);   // riabilita "Estrai" a fine animazione
  window.LGLottery = { render };
})();
