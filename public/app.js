// Front end for the Fantasy Football Assistant. Plain JS, no build step.
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n) => (n == null ? '—' : Number(n).toFixed(1));

const state = { teams: [], selectedId: null, week: null, nfl: null, editing: false, dashboard: null };
const PLATFORM = { manual: 'Manual', sleeper: 'Sleeper', espn: 'ESPN', yahoo: 'Yahoo' };
const SCORING = { ppr: 'PPR', half: 'Half PPR', std: 'Standard' };
const SLOT_FIELDS = [['QB', 'QB'], ['RB', 'RB'], ['WR', 'WR'], ['TE', 'TE'], ['FLEX', 'FLEX'], ['SUPER_FLEX', 'SFLEX'], ['K', 'K'], ['DEF', 'DEF']];

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json' },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function spinner() {
  return $('#spinnerTpl').content.cloneNode(true);
}

// ---------------- Sidebar ----------------
function renderTeamList() {
  const list = $('#teamList');
  list.innerHTML = state.teams
    .map(
      (t) => `<li><button data-id="${esc(t.id)}" class="${t.id === state.selectedId ? 'active' : ''}">
        <span class="t-name">${esc(t.name)}</span>
        <span class="t-meta">${PLATFORM[t.platform] || t.platform} · ${SCORING[t.scoring] || ''} · ${t.playerIds.length} players</span>
      </button></li>`,
    )
    .join('');
  $$('button', list).forEach((b) => b.addEventListener('click', () => selectTeam(b.dataset.id)));
  $('#emptyState').hidden = state.teams.length > 0;
  $('#dashboard').hidden = state.teams.length === 0;
}

async function loadTeams() {
  state.teams = await api('/api/teams');
  if (!state.teams.find((t) => t.id === state.selectedId)) state.selectedId = state.teams[0]?.id || null;
  renderTeamList();
}

async function selectTeam(id) {
  state.selectedId = id;
  state.editing = false;
  renderTeamList();
  await loadDashboard();
}

// ---------------- Dashboard ----------------
async function loadDashboard() {
  const el = $('#dashboard');
  if (!state.selectedId) return;
  el.hidden = false;
  el.replaceChildren(spinner());
  try {
    const qs = state.week ? `?week=${state.week}` : '';
    state.dashboard = await api(`/api/teams/${state.selectedId}/dashboard${qs}`);
    renderDashboard();
  } catch (err) {
    el.innerHTML = `<div class="card"><h3>Couldn't build the dashboard</h3><p class="muted">${esc(err.message)}</p></div>`;
  }
}

function playerCell(p, { showOpp = true } = {}) {
  if (!p) return '<span class="muted">Empty</span>';
  return `<span class="pos ${esc(p.pos)}">${esc(p.pos)}</span>
    <span class="pname">${esc(p.name)}</span>${p.injury ? `<span class="inj">${esc(p.injury)}</span>` : ''}${p.bye ? '<span class="inj">BYE</span>' : ''}
    <div class="pmeta">${esc(p.team || 'FA')}${showOpp && p.opponent ? ` vs ${esc(p.opponent)}` : ''}${p.percentOwned != null && !showOpp ? ` · ${Math.round(p.percentOwned)}% owned` : ''}</div>`;
}

function projCells(p) {
  if (!p) return '<td class="num">—</td><td class="num">—</td><td class="num hide-sm">—</td><td class="num blend">—</td>';
  const s = p.sources || {};
  return `<td class="num">${fmt(s.sleeper)}</td><td class="num">${fmt(s.espn)}</td><td class="num hide-sm">${fmt(s.yahoo)}</td>
    <td class="num blend" title="Spread between sites: ${fmt(p.spread)} pts">${p.out || p.bye ? '0.0' : fmt(p.projection)}
      <div class="conf ${esc(p.confidence)}">${esc(p.confidence)} conf.</div></td>`;
}

const tableHead = (first) => `<thead><tr>${first}<th>Player</th><th class="num">Sleeper</th><th class="num">ESPN</th><th class="num hide-sm">Yahoo</th><th class="num">Blended</th></tr></thead>`;

function renderDashboard() {
  const d = state.dashboard;
  const t = d.team;
  if (t.platform === 'manual' && t.playerIds.length === 0) state.editing = true;
  const weeks = Array.from({ length: 18 }, (_, i) => i + 1);
  const gainIfOptimized = d.currentTotal != null ? Math.round((d.projectedTotal - d.currentTotal) * 10) / 10 : null;

  const sourcePills = Object.entries(d.sources)
    .map(([name, s]) => `<span class="source" title="${esc(s.error || `${s.count} players`)}"><span class="dot ${s.ok ? 'ok' : ''}"></span>${esc({ sleeper: 'Sleeper', espn: 'ESPN', yahoo: 'Yahoo' }[name] || name)}${s.experimental ? ' (beta)' : ''}: ${s.ok ? `${s.count} players` : 'unavailable'}</span>`)
    .join('');

  const lineupRows = d.lineup.map((s) => `<tr><td class="slot">${esc(s.slotLabel)}</td><td>${playerCell(s.player)}</td>${projCells(s.player)}</tr>`).join('');
  const benchRows = d.bench.map((p) => `<tr><td class="slot">BN</td><td>${playerCell(p)}</td>${projCells(p)}</tr>`).join('');

  const grades = Object.entries(d.grades)
    .map(([pos, g]) => `<div class="grade" title="Your ${pos} starters: ${fmt(g.points)} pts vs avg ${fmt(g.leagueAvg)}"><div class="gl">${pos}</div><div class="g ${g.grade}">${g.grade}</div><div class="gl">${g.rank ? `#${g.rank} of ${g.of}` : `${fmt(g.points)} pts`}</div></div>`)
    .join('');

  const advice = d.advice.length
    ? `<ul class="advice">${d.advice.map((a) => `<li class="${esc(a.type)}">${esc(a.text)}</li>`).join('')}</ul>`
    : '<p class="muted">Your lineup is already the best one you can set. 👍</p>';

  const waivers = d.waivers.length
    ? d.waivers
        .map(
          (w) => `<div class="rec"><div class="rec-top"><div class="rec-move"><span class="plus">+</span>${playerCell(w.add, { showOpp: false })}
            ${w.drop ? `<span class="muted">drop</span><span class="minus">−</span>${playerCell(w.drop, { showOpp: false })}` : '<span class="muted">(open roster spot)</span>'}</div>
            <span class="gain">${w.weeklyGain > 0 ? `+${fmt(w.weeklyGain)} pts this wk` : w.drop ? `+${fmt(w.valueGain)} value/gm` : 'depth'}</span></div>
            <p>${esc(w.reason)} Blended projection ${fmt(w.add.projection)} (Sleeper ${fmt(w.add.sources.sleeper)}, ESPN ${fmt(w.add.sources.espn)}).</p></div>`,
        )
        .join('')
    : '<p class="muted">No available player would clearly improve your team right now.</p>';

  const trades = d.trades.length
    ? d.trades
        .map(
          (tr) => `<div class="rec"><div class="rec-top"><div class="rec-move">
            <span class="minus">Give</span>${tr.giveRows.map((p) => playerCell(p, { showOpp: false })).join('<span class="muted">+</span>')}
            <span class="plus">Get</span>${tr.getRows.map((p) => playerCell(p, { showOpp: false })).join('<span class="muted">+</span>')}</div>
            <span class="gain">+${fmt(tr.myGain)}/wk</span></div>
            <p>${tr.partner ? `<b>${esc(tr.partner.name)}</b> · ` : ''}${esc(tr.reason)}</p></div>`,
        )
        .join('')
    : `<p class="muted">${d.mode === 'league' ? 'No trades found that help you and look fair to the other team.' : 'No fair-value upgrades found. Add more players or check back after projections update.'}</p>`;

  $('#dashboard').innerHTML = `
    <div class="dash-head">
      <div>
        <h1>${esc(t.name)}</h1>
        <div class="dash-sub"><span class="badge">${PLATFORM[t.platform]}</span>
          ${t.league ? `<span>${esc(t.league.name)}</span>` : ''}
          ${t.lastSynced ? `<span>Synced ${new Date(t.lastSynced).toLocaleString()}</span>` : ''}</div>
      </div>
      <div class="dash-actions">
        <label class="muted">Week <select id="weekSel">${weeks.map((w) => `<option ${w === d.week ? 'selected' : ''}>${w}</option>`).join('')}</select></label>
        <select id="scoringSel" title="Scoring format">${Object.entries(SCORING).map(([k, v]) => `<option value="${k}" ${k === t.scoring ? 'selected' : ''}>${v}</option>`).join('')}</select>
        ${t.platform === 'manual' ? `<button class="btn" id="editBtn">${state.editing ? 'Done editing' : 'Edit roster'}</button>` : '<button class="btn" id="syncBtn">↻ Sync league</button>'}
        <button class="btn danger" id="deleteBtn">Remove</button>
      </div>
    </div>
    ${d.unmatched.length ? `<div class="banner">Couldn't match ${d.unmatched.length} player(s) to the projection database: ${esc(d.unmatched.join(', '))}</div>` : ''}
    <div id="editorSlot"></div>
    <div class="kpis">
      <div class="kpi"><div class="label">Projected points (best lineup)</div><div class="value good">${fmt(d.projectedTotal)}</div><div class="note">Week ${d.week}, ${SCORING[t.scoring]}</div></div>
      ${d.currentTotal != null ? `<div class="kpi"><div class="label">Your current lineup</div><div class="value">${fmt(d.currentTotal)}</div><div class="note">${gainIfOptimized > 0 ? `+${fmt(gainIfOptimized)} available by optimizing` : 'Already optimal'}</div></div>` : ''}
      <div class="kpi"><div class="label">Waiver upgrades found</div><div class="value">${d.waivers.length}</div><div class="note">${d.mode === 'league' ? 'Unrostered in your league' : 'From the full player pool'}</div></div>
      <div class="kpi"><div class="label">Trade ideas</div><div class="value">${d.trades.length}</div><div class="note">${d.mode === 'league' ? `Across ${t.league.teams.length - 1} other teams` : 'Fair-value targets'}</div></div>
    </div>
    <div class="sources">${sourcePills}</div>
    <div class="grid">
      <div>
        <div class="card"><h3>Recommended starting lineup</h3><div class="card-sub">Blended = weighted average of every site that projects the player. Players ruled out count as 0.</div>
          <table>${tableHead('<th>Slot</th>')}<tbody>${lineupRows}</tbody></table>
          ${benchRows ? `<div class="subhead">Bench</div><table><tbody>${benchRows}</tbody></table>` : ''}
        </div>
      </div>
      <div>
        <div class="card"><h3>Position grades</h3><div class="card-sub">${d.mode === 'league' ? 'Your starters ranked against every team in your league' : 'Your starters vs. an average 12-team league starter'}</div><div class="grades">${grades}</div></div>
        <div class="card"><h3>Lineup advice</h3>${advice}</div>
        <div class="card"><h3>Waiver wire pickups</h3><div class="card-sub">Ranked by points added to this week's lineup, then rest-of-season value</div>${waivers}</div>
        <div class="card"><h3>Trade ideas</h3><div class="card-sub">${d.mode === 'league' ? 'Swaps that improve your lineup without hurting your partner' : 'Fair-value targets from any team (link a league for partner-aware trades)'}</div>${trades}</div>
      </div>
    </div>`;

  $('#weekSel').addEventListener('change', (e) => {
    state.week = Number(e.target.value);
    loadDashboard();
  });
  $('#scoringSel').addEventListener('change', async (e) => {
    await api('/api/teams', { method: 'POST', body: { id: t.id, name: t.name, scoring: e.target.value } });
    await loadTeams();
    loadDashboard();
  });
  $('#deleteBtn').addEventListener('click', async () => {
    if (!confirm(`Remove "${t.name}" from this app? (This doesn't change anything on ${PLATFORM[t.platform]}.)`)) return;
    await api(`/api/teams/${t.id}`, { method: 'DELETE' });
    state.selectedId = null;
    await loadTeams();
    if (state.selectedId) loadDashboard();
  });
  $('#syncBtn')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Syncing…';
    try {
      await api(`/api/teams/${t.id}/sync`, { method: 'POST' });
      await loadTeams();
      await loadDashboard();
    } catch (err) {
      alert(err.message);
      e.target.disabled = false;
      e.target.textContent = '↻ Sync league';
    }
  });
  $('#editBtn')?.addEventListener('click', () => {
    state.editing = !state.editing;
    if (!state.editing) loadDashboard();
    else renderDashboard();
  });
  if (t.platform === 'manual' && state.editing) renderEditor(t);
}

// ---------------- Manual roster editor ----------------
function renderEditor(team) {
  const slot = $('#editorSlot');
  const players = new Map((state.dashboard.lineup.map((s) => s.player).filter(Boolean).concat(state.dashboard.bench)).map((p) => [p.id, p]));
  let ids = [...team.playerIds];
  let slots = { ...team.rosterSlots };
  let bench = team.benchSize ?? 6;

  const draw = () => {
    slot.innerHTML = `<div class="card editor">
      <div><h3>Your roster</h3><div class="card-sub">Search for players to add. Changes save automatically.</div></div>
      <div class="search-wrap"><input id="pSearch" placeholder="Search players, e.g. Bijan Robinson" autocomplete="off" /><div class="suggest" id="suggest" hidden></div></div>
      <div class="chips">${ids.map((id) => {
        const p = players.get(id);
        return `<span class="chip">${p ? `<span class="pos ${esc(p.pos)}">${esc(p.pos)}</span>${esc(p.name)}` : esc(id)}<button data-remove="${esc(id)}" aria-label="Remove">✕</button></span>`;
      }).join('') || '<span class="muted">No players yet.</span>'}</div>
      <div class="subhead">Lineup slots</div>
      <div class="slots-row">${SLOT_FIELDS.map(([k, label]) => `<label>${label}<input type="number" min="0" max="4" data-slot="${k}" value="${slots[k] || 0}" /></label>`).join('')}
        <label>Bench<input type="number" min="0" max="15" id="benchInput" value="${bench}" /></label></div>
    </div>`;

    $$('[data-remove]', slot).forEach((b) => b.addEventListener('click', () => {
      ids = ids.filter((x) => x !== b.dataset.remove);
      save();
    }));
    $$('[data-slot]', slot).forEach((inp) => inp.addEventListener('change', () => {
      slots[inp.dataset.slot] = Math.max(0, Number(inp.value) || 0);
      save();
    }));
    $('#benchInput').addEventListener('change', (e) => {
      bench = Math.max(0, Number(e.target.value) || 0);
      save();
    });

    const input = $('#pSearch');
    const box = $('#suggest');
    let timer;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const q = input.value.trim();
        if (q.length < 2) return (box.hidden = true);
        const results = await api(`/api/players/search?q=${encodeURIComponent(q)}`);
        box.innerHTML = results.length
          ? results.map((p) => `<button data-add="${esc(p.id)}"><span class="pos ${esc(p.pos)}">${esc(p.pos)}</span><span>${esc(p.name)}</span><span class="muted">${esc(p.team || 'FA')}${ids.includes(p.id) ? ' · on roster' : ''}</span></button>`).join('')
          : '<div class="muted" style="padding:10px">No players found</div>';
        box.hidden = false;
        $$('[data-add]', box).forEach((b) => b.addEventListener('click', () => {
          const p = results.find((r) => r.id === b.dataset.add);
          if (!ids.includes(p.id)) ids.push(p.id);
          players.set(p.id, p);
          save(true);
        }));
      }, 200);
    });
  };

  const save = async (refocus) => {
    const updated = await api('/api/teams', { method: 'POST', body: { id: team.id, name: team.name, scoring: team.scoring, rosterSlots: slots, benchSize: bench, playerIds: ids } });
    Object.assign(team, updated);
    const idx = state.teams.findIndex((x) => x.id === team.id);
    state.teams[idx] = updated;
    renderTeamList();
    draw();
    if (refocus) $('#pSearch').focus();
  };

  draw();
}

// ---------------- Add team dialog ----------------
const dialog = $('#addDialog');
function showError(msg) {
  const e = $('#addError');
  e.textContent = msg || '';
  e.hidden = !msg;
}
async function busy(btn, fn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Working…';
  showError('');
  try {
    await fn();
  } catch (err) {
    showError(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}
async function finishImport(team) {
  dialog.close();
  await loadTeams();
  await selectTeam(team.id);
}

function openAddDialog() {
  showError('');
  $$('.choice-list').forEach((c) => (c.innerHTML = ''));
  dialog.showModal();
}
$('#addTeamBtn').addEventListener('click', openAddDialog);
$('#emptyAddBtn').addEventListener('click', openAddDialog);

$$('.tab').forEach((tab) => tab.addEventListener('click', () => {
  $$('.tab').forEach((t) => t.classList.toggle('active', t === tab));
  $$('.tab-panel').forEach((p) => (p.hidden = p.dataset.panel !== tab.dataset.tab));
  showError('');
  if (tab.dataset.tab === 'yahoo') renderYahoo();
}));

$('#manualCreate').addEventListener('click', (e) => busy(e.target, async () => {
  const name = $('#manualName').value.trim();
  if (!name) throw new Error('Give your team a name');
  const team = await api('/api/teams', { method: 'POST', body: { name, scoring: $('#manualScoring').value } });
  $('#manualName').value = '';
  await finishImport(team);
}));

$('#sleeperFind').addEventListener('click', (e) => busy(e.target, async () => {
  const username = $('#sleeperUser').value.trim();
  if (!username) throw new Error('Enter your Sleeper username');
  const res = await api('/api/sleeper/leagues', { method: 'POST', body: { username, season: state.nfl.season } });
  const box = $('#sleeperResults');
  if (!res.leagues.length) return (box.innerHTML = `<p class="hint">No ${state.nfl.season} leagues found for ${esc(username)}.</p>`);
  box.innerHTML = res.leagues.map((l) => `<button data-id="${esc(l.id)}"><b>${esc(l.name)}</b> <span class="muted">${l.size} teams · ${esc(l.season)}</span></button>`).join('');
  $$('button', box).forEach((b) => b.addEventListener('click', () => busy(b, async () => {
    finishImport(await api('/api/sleeper/import', { method: 'POST', body: { username, leagueId: b.dataset.id } }));
  })));
}));

$('#espnFind').addEventListener('click', (e) => busy(e.target, async () => {
  const body = { leagueId: $('#espnLeague').value.trim(), season: state.nfl.season, espnS2: $('#espnS2').value.trim(), swid: $('#espnSwid').value.trim() };
  if (!body.leagueId) throw new Error('Enter your ESPN league ID');
  const res = await api('/api/espn/teams', { method: 'POST', body });
  const box = $('#espnResults');
  box.innerHTML = `<p class="hint">${esc(res.leagueName)} — which team is yours?</p>` + res.teams.map((t) => `<button data-id="${esc(t.id)}"><b>${esc(t.name)}</b> <span class="muted">${esc(t.abbrev || '')}</span></button>`).join('');
  $$('button', box).forEach((b) => b.addEventListener('click', () => busy(b, async () => {
    finishImport(await api('/api/espn/import', { method: 'POST', body: { ...body, teamId: b.dataset.id } }));
  })));
}));

async function renderYahoo() {
  const body = $('#yahooBody');
  body.replaceChildren(spinner());
  const st = await api('/api/yahoo/status');
  if (!st.configured) {
    body.innerHTML = `<p class="hint"><b>Yahoo needs a one-time setup.</b> Yahoo only allows access through OAuth:</p>
      <ol class="hint"><li>Create a free app at <a href="https://developer.yahoo.com/apps/create/" target="_blank" rel="noopener">developer.yahoo.com/apps/create</a> with <i>Fantasy Sports → Read</i> permission and redirect URI <code>oob</code>.</li>
      <li>Put its Client ID and Secret in <code>.env</code> as <code>YAHOO_CLIENT_ID</code> and <code>YAHOO_CLIENT_SECRET</code>.</li>
      <li>Restart the app and come back to this tab.</li></ol>`;
    return;
  }
  if (!st.authorized) {
    const { url } = await api('/api/yahoo/auth-url');
    body.innerHTML = `<p class="hint">1. <a href="${esc(url)}" target="_blank" rel="noopener">Authorize this app on Yahoo</a> (opens a new tab).<br/>2. Paste the code Yahoo shows you:</p>
      <label>Yahoo code <input id="yahooCode" autocomplete="off" /></label><button class="btn primary" id="yahooLink">Link Yahoo</button>`;
    $('#yahooLink').addEventListener('click', (e) => busy(e.target, async () => {
      await api('/api/yahoo/token', { method: 'POST', body: { code: $('#yahooCode').value } });
      renderYahoo();
    }));
    return;
  }
  const leagues = await api('/api/yahoo/leagues');
  body.innerHTML = `<p class="hint">Pick a league:</p><div class="choice-list" id="yahooLeagues">${leagues.map((l) => `<button data-key="${esc(l.key)}"><b>${esc(l.name)}</b> <span class="muted">${esc(l.season)} · ${esc(l.size)} teams</span></button>`).join('') || '<p class="hint">No Yahoo football leagues found on this account.</p>'}</div>`;
  $$('#yahooLeagues button').forEach((b) => b.addEventListener('click', () => busy(b, async () => {
    const teams = await api(`/api/yahoo/teams?leagueKey=${encodeURIComponent(b.dataset.key)}`);
    body.innerHTML = `<p class="hint">Which team is yours?</p><div class="choice-list" id="yahooTeams">${teams.map((t) => `<button data-key="${esc(t.key)}"><b>${esc(t.name)}</b>${t.mine ? '<span class="mine">your team</span>' : ''}</button>`).join('')}</div>`;
    $$('#yahooTeams button').forEach((tb) => tb.addEventListener('click', () => busy(tb, async () => {
      finishImport(await api('/api/yahoo/import', { method: 'POST', body: { leagueKey: b.dataset.key, teamKey: tb.dataset.key } }));
    })));
  })));
}

// ---------------- Light / dark mode ----------------
// index.html sets the starting theme; this button flips it and remembers the choice.
function renderThemeToggle() {
  const light = document.documentElement.dataset.theme === 'light';
  const btn = $('#themeToggle');
  btn.textContent = light ? '🌙 Dark mode' : '☀️ Light mode';
  btn.setAttribute('aria-label', `Switch to ${light ? 'dark' : 'light'} mode`);
}
$('#themeToggle').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('theme', next);
  renderThemeToggle();
});
// Follow OS theme changes until the user picks one themselves.
matchMedia('(prefers-color-scheme: light)').addEventListener('change', (e) => {
  if (localStorage.getItem('theme')) return;
  document.documentElement.dataset.theme = e.matches ? 'light' : 'dark';
  renderThemeToggle();
});
renderThemeToggle();

// ---------------- Boot ----------------
(async function init() {
  try {
    state.nfl = await api('/api/state');
    $('#weekInfo').textContent = `${state.nfl.season} season · Week ${state.nfl.week}`;
  } catch {
    state.nfl = { season: String(new Date().getFullYear()), week: 1 };
  }
  await loadTeams();
  if (state.selectedId) loadDashboard();
})();
