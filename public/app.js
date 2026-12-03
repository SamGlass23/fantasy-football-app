// Front end for the Fantasy Football Assistant. Plain JS, no build step.
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n) => (n == null ? '—' : Number(n).toFixed(1));

const state = {
  teams: [], selectedId: null, week: null, nfl: null, editing: false, dashboard: null, page: 'dashboard', trade: null,
  rank: { week: null, pos: 'QB', scoring: '', search: '', onlyAvailable: false, data: null },
};
const PLATFORM = { manual: 'Manual', sleeper: 'Sleeper', espn: 'ESPN' };
const SCORING = { ppr: 'PPR', half: 'Half PPR', std: 'Standard' };
const SLOT_FIELDS = [['QB', 'QB'], ['RB', 'RB'], ['WR', 'WR'], ['TE', 'TE'], ['FLEX', 'FLEX'], ['SUPER_FLEX', 'SFLEX'], ['K', 'K'], ['DEF', 'DEF']];

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json' },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  // Session expired or logged out in another tab: go back to the login screen.
  if (res.status === 401 && !path.startsWith('/api/auth/')) showLogin('Your session ended. Please log in again.');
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
  const none = state.teams.length === 0;
  // Rankings work without a team; the other pages need one.
  $('#emptyState').hidden = !none || state.page === 'rankings';
  $('#dashboard').hidden = none || state.page !== 'dashboard';
  $('#tradePage').hidden = none || state.page !== 'trade';
  $('#rankPage').hidden = state.page !== 'rankings';
  $$('.page-nav a').forEach((a) => a.classList.toggle('active', a.dataset.page === state.page));
}

// ---------------- Pages (hash routing: #/ = dashboard, #/trade = trade analyzer) ----------------
function pageFromHash() {
  if (location.hash.startsWith('#/trade')) return 'trade';
  if (location.hash.startsWith('#/rankings')) return 'rankings';
  return 'dashboard';
}
function loadCurrentPage() {
  renderTeamList();
  if (state.page === 'rankings') return loadRankingsPage();
  if (!state.selectedId) return;
  if (state.page === 'trade') loadTradePage();
  else loadDashboard();
}
window.addEventListener('hashchange', () => {
  if (!state.user) return;
  state.page = pageFromHash();
  loadCurrentPage();
});

async function loadTeams() {
  state.teams = await api('/api/teams');
  if (!state.teams.find((t) => t.id === state.selectedId)) state.selectedId = state.teams[0]?.id || null;
  renderTeamList();
}

async function selectTeam(id) {
  if (id !== state.selectedId) state.trade = null; // a mock trade belongs to one team
  state.selectedId = id;
  state.editing = false;
  loadCurrentPage();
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
  if (!p) return '<td class="num">—</td><td class="num">—</td><td class="num">—</td><td class="num blend">—</td>';
  const s = p.sources || {};
  return `<td class="num">${fmt(s.sleeper)}</td><td class="num">${fmt(s.espn)}</td><td class="num">${fmt(s.cbs)}</td>
    <td class="num blend" title="Spread between sites: ${fmt(p.spread)} pts">${p.out || p.bye ? '0.0' : fmt(p.projection)}</td>`;
}

const tableHead = (first) => `<thead><tr>${first}<th>Player</th><th class="num">Sleeper</th><th class="num">ESPN</th><th class="num">CBS</th><th class="num">Projection</th></tr></thead>`;

function renderDashboard() {
  const d = state.dashboard;
  const t = d.team;
  if (t.platform === 'manual' && t.playerIds.length === 0) state.editing = true;
  const weeks = Array.from({ length: 18 }, (_, i) => i + 1);
  const gainIfOptimized = d.currentTotal != null ? Math.round((d.projectedTotal - d.currentTotal) * 10) / 10 : null;

  const sourcePills = Object.entries(d.sources)
    .map(([name, s]) => `<span class="source" title="${esc(s.error || `${s.count} players`)}"><span class="dot ${s.ok ? 'ok' : ''}"></span>${esc({ sleeper: 'Sleeper', espn: 'ESPN', cbs: 'CBS' }[name] || name)}${s.experimental ? ' (beta)' : ''}: ${s.ok ? `${s.count} players` : 'unavailable'}</span>`)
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
            <p>${esc(w.reason)} Projection ${fmt(w.add.projection)} (Sleeper ${fmt(w.add.sources.sleeper)}, ESPN ${fmt(w.add.sources.espn)}, CBS ${fmt(w.add.sources.cbs)}).</p></div>`,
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
            <p>${tr.partner ? `<b>${esc(tr.partner.name)}</b> · ` : ''}${esc(tr.reason)}</p>
            <button class="btn small analyze-idea" data-idx="${d.trades.indexOf(tr)}">Open in Trade Analyzer →</button></div>`,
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
        <div class="card"><h3>Recommended starting lineup</h3><div class="card-sub">Projection = average of every site that projects the player. Players ruled out count as 0.</div>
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
  $$('.analyze-idea').forEach((b) => b.addEventListener('click', () => {
    const idea = d.trades[Number(b.dataset.idx)];
    state.trade = { partnerId: idea.partner?.id || '', give: idea.giveRows, get: idea.getRows, result: null, autoRun: true };
    location.hash = '#/trade';
  }));
  $('#scoringSel').addEventListener('change', async (e) => {
    await api('/api/teams', { method: 'POST', body: { id: t.id, name: t.name, scoring: e.target.value } });
    await loadTeams();
    loadDashboard();
  });
  $('#deleteBtn').addEventListener('click', async () => {
    if (!confirm(`Remove "${t.name}" from this app? (This doesn't change anything on ${PLATFORM[t.platform]}.)`)) return;
    await api(`/api/teams/${t.id}`, { method: 'DELETE' });
    state.selectedId = null;
    state.trade = null;
    await loadTeams();
    loadCurrentPage();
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
  const res = await api('/api/espn/teams', { method: 'POST', body }).catch((err) => {
    // Private league: open the cookie instructions so the next step is right there.
    if (/private/i.test(err.message)) $('#espnCookies').open = true;
    throw err;
  });
  const box = $('#espnResults');
  box.innerHTML = `<p class="hint">${esc(res.leagueName)} — which team is yours?</p>` + res.teams.map((t) => `<button data-id="${esc(t.id)}"><b>${esc(t.name)}</b> <span class="muted">${esc(t.abbrev || '')}</span></button>`).join('');
  $$('button', box).forEach((b) => b.addEventListener('click', () => busy(b, async () => {
    finishImport(await api('/api/espn/import', { method: 'POST', body: { ...body, teamId: b.dataset.id } }));
  })));
}));

// ESPN cookie instructions: one set of steps per browser, opening on the one being used.
function showBrowserSteps(browser) {
  $$('.browser-tab').forEach((b) => {
    const on = b.dataset.browser === browser;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on);
  });
  $$('.browser-steps').forEach((p) => (p.hidden = p.dataset.browserPanel !== browser));
}
function detectBrowser() {
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return 'edge';
  if (/Firefox\//.test(ua)) return 'firefox';
  if (/Safari\//.test(ua) && !/Chrome\/|Chromium\//.test(ua)) return 'safari';
  return 'chrome';
}
$$('.browser-tab').forEach((b) => b.addEventListener('click', () => showBrowserSteps(b.dataset.browser)));
showBrowserSteps(detectBrowser());


// ---------------- Rankings page ----------------
// Past weeks: ranked by points actually scored. This week and later: ranked by blended projection.
const RANK_POS = ['QB', 'RB', 'WR', 'TE', 'FLEX', 'K', 'DEF'];
let rankRequest = 0;

async function loadRankingsPage() {
  const el = $('#rankPage');
  el.hidden = false;
  const r = state.rank;
  // Keep the controls on screen while the table reloads, so the week arrows don't jump around.
  if (!r.data) el.replaceChildren(spinner());
  else $('#rankBody')?.replaceChildren(spinner());
  const qs = new URLSearchParams({ pos: r.pos });
  if (r.week) qs.set('week', r.week);
  if (r.scoring) qs.set('scoring', r.scoring);
  if (state.selectedId) qs.set('teamId', state.selectedId);
  const id = ++rankRequest; // ignore slow responses after the user has clicked on
  try {
    const data = await api(`/api/rankings?${qs}`);
    if (id !== rankRequest) return;
    r.data = data;
    r.week = data.week;
    renderRankingsPage();
  } catch (err) {
    if (id !== rankRequest) return;
    el.innerHTML = `<div class="card"><h3>Couldn't load rankings</h3><p class="muted">${esc(err.message)}</p></div>`;
  }
}

function rankModeLabel(d) {
  if (d.mode === 'past') return { badge: 'Final results', note: `Ranked by fantasy points scored in Week ${d.week}.` };
  if (d.mode === 'current') return { badge: 'This week', note: 'Ranked by projection (average of Sleeper, ESPN and CBS). Points appear as games finish.' };
  return { badge: 'Projected', note: `Ranked by projection for Week ${d.week} (average of Sleeper, ESPN and CBS once CBS publishes that week). Projections change through the week.` };
}

function ownTag(o) {
  if (o === 'mine') return '<span class="own-tag mine">Your team</span>';
  if (o === 'available') return '<span class="own-tag avail">Available</span>';
  return '';
}

function rankRowsHtml(d) {
  const r = state.rank;
  const q = r.search.trim().toLowerCase();
  const rows = d.rows.filter((x) => (!q || x.name.toLowerCase().includes(q) || (x.team || '').toLowerCase().includes(q)) && (!r.onlyAvailable || x.ownership === 'available' || x.ownership === 'mine'));
  if (!rows.length) return '<p class="muted">No players match.</p>';
  const showPos = d.pos === 'FLEX';
  const player = (x) => `${showPos ? `<span class="pos ${esc(x.pos)}">${esc(x.pos)}</span> ` : ''}<span class="pname">${esc(x.name)}</span>${x.injury ? `<span class="inj">${esc(x.injury)}</span>` : ''}${ownTag(x.ownership)}
    <div class="pmeta">${esc(x.team || 'FA')}${x.opponent ? ` vs ${esc(x.opponent)}` : ''}</div>`;
  const cls = (x) => (x.ownership === 'mine' ? 'mine-row' : '');

  if (d.mode === 'past') {
    return `<table class="rank-table"><thead><tr><th class="num">Rank</th><th>Player</th><th class="num">Scored</th><th class="num">Projected</th><th class="num">vs proj.</th><th class="num hide-sm">Proj. rank</th></tr></thead><tbody>
      ${rows.map((x) => `<tr class="${cls(x)}"><td class="num rank">${x.rank}</td><td>${player(x)}</td><td class="num blend">${fmt(x.actual)}</td><td class="num">${fmt(x.projection)}</td>
        <td class="num ${x.diff == null ? '' : x.diff >= 0.5 ? 'up' : x.diff <= -0.5 ? 'down' : ''}">${x.diff == null ? '—' : signed(x.diff)}</td>
        <td class="num hide-sm">${x.projRank ? `#${x.projRank}` : '—'}</td></tr>`).join('')}
      </tbody></table>`;
  }
  const anyScored = d.mode === 'current' && rows.some((x) => x.actual != null);
  return `<table class="rank-table"><thead><tr><th class="num">Rank</th><th>Player</th><th class="num">Sleeper</th><th class="num">ESPN</th><th class="num">CBS</th><th class="num">Projection</th>${anyScored ? '<th class="num">Scored</th>' : ''}</tr></thead><tbody>
    ${rows.map((x) => `<tr class="${cls(x)}"><td class="num rank">${x.rank}</td><td>${player(x)}</td><td class="num">${fmt(x.sources.sleeper)}</td><td class="num">${fmt(x.sources.espn)}</td><td class="num">${fmt(x.sources.cbs)}</td>
      <td class="num blend" title="Sites differ by ${fmt(x.spread)} pts">${fmt(x.projection)}</td>
      ${anyScored ? `<td class="num">${x.actual == null ? '—' : fmt(x.actual)}</td>` : ''}</tr>`).join('')}
    </tbody></table>`;
}

function rankSummaryHtml(d) {
  const s = d.summary;
  const card = (label, x, value, note) => (x ? `<div class="kpi"><div class="label">${label}</div><div class="kpi-player">${esc(x.name)}</div><div class="value small ${value.tone || ''}">${value.text}</div><div class="note">${note}</div></div>` : '');
  if (d.mode === 'past') {
    return card('Top scorer', s.topScorer, { text: `${fmt(s.topScorer?.actual)} pts` }, `${esc(s.topScorer?.team || '')} · projected ${fmt(s.topScorer?.projection)}`)
      + card('Biggest surprise', s.boom, { text: signed(s.boom?.diff), tone: 'up' }, `Scored ${fmt(s.boom?.actual)}, projected ${fmt(s.boom?.projection)}`)
      + card('Biggest bust', s.bust, { text: signed(s.bust?.diff), tone: 'down' }, `Projected #${s.bust?.projRank}, scored ${fmt(s.bust?.actual)}`);
  }
  return card('Top projected', s.topProjected, { text: `${fmt(s.topProjected?.projection)} pts` }, `${esc(s.topProjected?.team || '')}${s.topProjected?.opponent ? ` vs ${esc(s.topProjected.opponent)}` : ''}`)
    + `<div class="kpi"><div class="label">Teams on bye</div><div class="kpi-player">${s.byeTeams?.length ? esc(s.byeTeams.join(', ')) : 'None'}</div><div class="note">Their players are left out of this week's ranking</div></div>`
    + (d.team ? `<div class="kpi"><div class="label">${esc(d.team.name)}</div><div class="value small">${d.myPlayersShown}</div><div class="note">of your players in this list</div></div>` : '');
}

function renderRankingsPage() {
  const d = state.rank.data;
  const r = state.rank;
  const label = rankModeLabel(d);
  const weeks = Array.from({ length: 18 }, (_, i) => i + 1);

  $('#rankPage').innerHTML = `
    <div class="dash-head">
      <div>
        <h1>Position Rankings</h1>
        <div class="dash-sub"><span class="badge mode-${d.mode}">${label.badge}</span><span>${esc(label.note)}</span></div>
      </div>
      <div class="dash-actions">
        <select id="rankScoring" title="Scoring format">${Object.entries(SCORING).map(([k, v]) => `<option value="${k}" ${k === d.scoring ? 'selected' : ''}>${v}</option>`).join('')}</select>
      </div>
    </div>

    <div class="week-nav card">
      <button class="btn" id="weekPrev" ${d.week <= 1 ? 'disabled' : ''} aria-label="Previous week">‹</button>
      <div class="week-nav-mid">
        <select id="rankWeek" aria-label="Week">${weeks.map((w) => `<option value="${w}" ${w === d.week ? 'selected' : ''}>Week ${w}${w === d.currentWeek ? ' (this week)' : w < d.currentWeek ? ' · final' : ''}</option>`).join('')}</select>
        ${d.week !== d.currentWeek ? `<button class="btn small" id="weekNow">Back to this week</button>` : ''}
      </div>
      <button class="btn" id="weekNext" ${d.week >= 18 ? 'disabled' : ''} aria-label="Next week">›</button>
    </div>

    <div class="pos-tabs" role="tablist">${RANK_POS.map((p) => `<button class="pos-tab ${p === d.pos ? 'active' : ''}" data-pos="${p}" role="tab" aria-selected="${p === d.pos}">${p}</button>`).join('')}</div>

    <div class="kpis">${rankSummaryHtml(d)}</div>

    <div class="card">
      <div class="rank-tools">
        <input id="rankSearch" placeholder="Filter by player or team…" value="${esc(r.search)}" autocomplete="off" />
        ${d.team?.hasLeague ? `<label class="check"><input type="checkbox" id="onlyAvail" ${r.onlyAvailable ? 'checked' : ''}/> Only show available players (and yours)</label>` : ''}
        <span class="muted">${d.rows.length < d.total ? `Top ${d.rows.length} of ${d.total}` : `${d.total} players`}</span>
      </div>
      <div id="rankBody">${rankRowsHtml(d)}</div>
    </div>`;

  const go = (week) => {
    r.week = Math.min(18, Math.max(1, week));
    loadRankingsPage();
  };
  $('#weekPrev').addEventListener('click', () => go(d.week - 1));
  $('#weekNext').addEventListener('click', () => go(d.week + 1));
  $('#rankWeek').addEventListener('change', (e) => go(Number(e.target.value)));
  $('#weekNow')?.addEventListener('click', () => go(d.currentWeek));
  $('#rankScoring').addEventListener('change', (e) => {
    r.scoring = e.target.value;
    loadRankingsPage();
  });
  $$('.pos-tab').forEach((b) => b.addEventListener('click', () => {
    r.pos = b.dataset.pos;
    loadRankingsPage();
  }));
  $('#rankSearch').addEventListener('input', (e) => {
    r.search = e.target.value;
    $('#rankBody').innerHTML = rankRowsHtml(d);
  });
  $('#onlyAvail')?.addEventListener('change', (e) => {
    r.onlyAvailable = e.target.checked;
    $('#rankBody').innerHTML = rankRowsHtml(d);
  });
}

// ---------------- Trade Analyzer page ----------------
// state.trade = { setup, partnerId, give: [playerRow], get: [playerRow], result, autoRun }
const ANY_PLAYER = '__any';

async function loadTradePage() {
  const el = $('#tradePage');
  el.hidden = false;
  el.replaceChildren(spinner());
  try {
    const qs = state.week ? `?week=${state.week}` : '';
    const setup = await api(`/api/teams/${state.selectedId}/trade-setup${qs}`);
    state.trade = { partnerId: '', give: [], get: [], result: null, ...(state.trade || {}), setup };
    // Default partner: first league team (or "any player" for manual teams).
    if (!state.trade.partnerId) state.trade.partnerId = setup.partners[0]?.id || ANY_PLAYER;
    renderTradePage();
    if (state.trade.autoRun) {
      state.trade.autoRun = false;
      runTrade();
    }
  } catch (err) {
    el.innerHTML = `<div class="card"><h3>Couldn't load the trade analyzer</h3><p class="muted">${esc(err.message)}</p></div>`;
  }
}

function tradePartner() {
  const tr = state.trade;
  return tr.setup.partners.find((p) => p.id === tr.partnerId) || null;
}

function pickRow(p, selected, side) {
  return `<button class="pick ${selected ? 'selected' : ''}" data-side="${side}" data-id="${esc(p.id)}" aria-pressed="${selected}">
    <span class="pick-check">${selected ? '✓' : '+'}</span>
    <span class="pick-player">${playerCell(p, { showOpp: false })}</span>
    <span class="pick-val" title="Trade value: blend of this week and season per-game projection">${p.tradeValue != null ? fmt(p.tradeValue) : ''}</span>
  </button>`;
}

function sideTotal(rows) {
  return rows.reduce((s, p) => s + (p.tradeValue || 0), 0);
}

function renderTradePage() {
  const tr = state.trade;
  const { setup } = tr;
  const t = setup.team;
  const partner = tradePartner();
  const isLeague = setup.partners.length > 0;
  const giveIds = new Set(tr.give.map((p) => p.id));
  const getIds = new Set(tr.get.map((p) => p.id));
  const weeks = Array.from({ length: 18 }, (_, i) => i + 1);

  const chips = (rows, side) => rows.length
    ? rows.map((p) => `<span class="chip"><span class="pos ${esc(p.pos)}">${esc(p.pos)}</span>${esc(p.name)}<button data-unpick="${side}" data-id="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">✕</button></span>`).join('')
    : `<span class="muted">Nobody yet — pick from the list below.</span>`;

  const getList = partner
    ? partner.players.map((p) => pickRow(p, getIds.has(p.id), 'get')).join('')
    : `<p class="hint">Search for any NFL player.</p>`;

  $('#tradePage').innerHTML = `
    <div class="dash-head">
      <div>
        <h1>Trade Analyzer</h1>
        <div class="dash-sub"><span class="badge">${PLATFORM[t.platform]}</span><span>${esc(t.name)}</span><span>Build a mock trade and see how it changes your team.</span></div>
      </div>
      <div class="dash-actions">
        <label class="muted">Week <select id="tradeWeek">${weeks.map((w) => `<option ${w === setup.week ? 'selected' : ''}>${w}</option>`).join('')}</select></label>
        <button class="btn" id="tradeClear">Clear trade</button>
      </div>
    </div>

    <div class="card partner-row">
      <label>Trade partner
        <select id="partnerSel">
          ${setup.partners.map((p) => `<option value="${esc(p.id)}" ${p.id === tr.partnerId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
          <option value="${ANY_PLAYER}" ${tr.partnerId === ANY_PLAYER ? 'selected' : ''}>${isLeague ? 'Any player (skip the partner check)' : 'Any player'}</option>
        </select>
      </label>
      <p class="hint">${partner ? `You'll see whether ${esc(partner.name)} would likely accept.` : isLeague ? 'Without a partner, the analyzer only judges the trade from your side.' : 'Manual team: pick anyone. Link a league to see if a real partner would accept.'}</p>
    </div>

    <div class="trade-sides">
      <div class="card trade-side">
        <div class="side-head"><h3><span class="minus">You give</span></h3><span class="muted">Value ${fmt(sideTotal(tr.give))}</span></div>
        <div class="chips">${chips(tr.give, 'give')}</div>
        <input class="side-filter" id="giveFilter" placeholder="Filter your roster…" autocomplete="off" />
        <div class="pick-list" id="giveList">${setup.myRoster.map((p) => pickRow(p, giveIds.has(p.id), 'give')).join('')}</div>
      </div>
      <div class="trade-swap" aria-hidden="true">⇄</div>
      <div class="card trade-side">
        <div class="side-head"><h3><span class="plus">You get</span></h3><span class="muted">Value ${fmt(sideTotal(tr.get))}</span></div>
        <div class="chips">${chips(tr.get, 'get')}</div>
        ${partner
          ? '<input class="side-filter" id="getFilter" placeholder="Filter their roster…" autocomplete="off" />'
          : '<div class="search-wrap"><input id="getSearch" placeholder="Search players, e.g. Puka Nacua" autocomplete="off" /></div>'}
        <div class="pick-list" id="getList">${getList}</div>
      </div>
    </div>

    <div class="analyze-row">
      <button class="btn primary" id="analyzeBtn" ${tr.give.length && tr.get.length ? '' : 'disabled'}>Analyze trade</button>
      <span class="muted">${tr.give.length && tr.get.length ? `${tr.give.length}-for-${tr.get.length} trade` : 'Add at least one player to each side.'}</span>
    </div>
    <div id="tradeResult">${tr.result ? tradeResultHtml(tr.result) : ''}</div>`;

  // --- events ---
  $('#tradeWeek').addEventListener('change', (e) => {
    state.week = Number(e.target.value);
    tr.result = null;
    loadTradePage();
  });
  $('#tradeClear').addEventListener('click', () => {
    Object.assign(tr, { give: [], get: [], result: null });
    renderTradePage();
  });
  $('#partnerSel').addEventListener('change', (e) => {
    tr.partnerId = e.target.value;
    tr.get = []; // the other side belongs to the old partner
    tr.result = null;
    renderTradePage();
  });

  const findRow = (side, id) => (side === 'give' ? setup.myRoster : partner ? partner.players : tr.searchResults || []).find((p) => p.id === id);
  $$('.pick').forEach((b) => b.addEventListener('click', () => {
    const side = b.dataset.side;
    const list = tr[side];
    const i = list.findIndex((p) => p.id === b.dataset.id);
    if (i >= 0) list.splice(i, 1);
    else list.push(findRow(side, b.dataset.id));
    tr.result = null;
    renderTradePage();
  }));
  $$('[data-unpick]').forEach((b) => b.addEventListener('click', () => {
    tr[b.dataset.unpick] = tr[b.dataset.unpick].filter((p) => p.id !== b.dataset.id);
    tr.result = null;
    renderTradePage();
  }));

  const filterList = (input, list) => input?.addEventListener('input', () => {
    const q = input.value.toLowerCase();
    $$('.pick', list).forEach((b) => (b.hidden = !b.textContent.toLowerCase().includes(q)));
  });
  filterList($('#giveFilter'), $('#giveList'));
  filterList($('#getFilter'), $('#getList'));

  const search = $('#getSearch');
  if (search) {
    let timer;
    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const q = search.value.trim();
        const box = $('#getList');
        if (q.length < 2) return (box.innerHTML = '<p class="hint">Search for any NFL player.</p>');
        const mine = new Set(setup.myRoster.map((p) => p.id));
        tr.searchResults = (await api(`/api/players/search?q=${encodeURIComponent(q)}`)).filter((p) => !mine.has(p.id));
        box.innerHTML = tr.searchResults.map((p) => pickRow(p, getIds.has(p.id), 'get')).join('') || '<p class="hint">No players found (players already on your roster are hidden).</p>';
        $$('.pick', box).forEach((b) => b.addEventListener('click', () => {
          if (!getIds.has(b.dataset.id)) tr.get.push(findRow('get', b.dataset.id));
          tr.result = null;
          renderTradePage();
        }));
      }, 200);
    });
  }

  $('#analyzeBtn').addEventListener('click', runTrade);
}

async function runTrade() {
  const tr = state.trade;
  const btn = $('#analyzeBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Analyzing…';
  }
  try {
    tr.result = await api(`/api/teams/${state.selectedId}/trade`, {
      method: 'POST',
      body: { give: tr.give.map((p) => p.id), get: tr.get.map((p) => p.id), partnerId: tr.partnerId === ANY_PLAYER ? null : tr.partnerId, week: tr.setup.week },
    });
  } catch (err) {
    tr.result = { valid: false, errors: [err.message] };
  }
  renderTradePage();
  $('#tradeResult').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

const signed = (n) => `${n > 0 ? '+' : ''}${fmt(n)}`;
const toneOf = (n, eps = 0.3) => (n >= eps ? 'up' : n <= -eps ? 'down' : '');

function tradeResultHtml(r) {
  if (!r.valid) return `<div class="card"><h3>Can't analyze this trade yet</h3><ul class="advice">${r.errors.map((e) => `<li class="injury">${esc(e)}</li>`).join('')}</ul></div>`;
  const fairLabel = { even: 'Fair trade', 'you win': 'You win on value', 'they win': 'They win on value' }[r.fairness];
  const total = r.value.give + r.value.get || 1;
  const givePct = Math.round((r.value.give / total) * 100);
  const posKeys = [...new Set([...Object.keys(r.positions.before), ...Object.keys(r.positions.after)])];
  const ORDER = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'];
  posKeys.sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  const likelihood = r.partner ? { likely: 'Likely to accept', possible: 'Might accept', unlikely: 'Unlikely to accept' }[r.partner.likelihood] : null;

  return `
    <div class="card verdict-card">
      <div class="verdict">
        <div class="verdict-grade g-${r.grade}">${r.grade}</div>
        <div>
          <div class="verdict-text">${esc(r.verdict)}</div>
          <div class="muted">${esc(fairLabel)}${r.partner ? ` · ${esc(r.partner.name)}: ${esc(likelihood)}` : ''}</div>
        </div>
      </div>
      <div class="kpis compact">
        <div class="kpi"><div class="label">Rest-of-season lineup (pts/wk)</div><div class="value ${toneOf(r.my.rosGain)}">${signed(r.my.rosGain)}</div><div class="note">${fmt(r.my.rosBefore)} → ${fmt(r.my.rosAfter)}</div></div>
        <div class="kpi"><div class="label">Week ${r.week} lineup</div><div class="value ${toneOf(r.my.weekGain)}">${signed(r.my.weekGain)}</div><div class="note">${fmt(r.my.weekBefore)} → ${fmt(r.my.weekAfter)}</div></div>
        ${r.partner ? `<div class="kpi"><div class="label">${esc(r.partner.name)} (pts/wk)</div><div class="value ${toneOf(r.partner.rosGain)}">${signed(r.partner.rosGain)}</div><div class="note">${esc(likelihood)}</div></div>` : ''}
      </div>
      <div class="value-bar-wrap">
        <div class="value-bar-labels"><span>You give: <b>${fmt(r.value.give)}</b></span><span>You get: <b>${fmt(r.value.get)}</b></span></div>
        <div class="value-bar" role="img" aria-label="Value given ${fmt(r.value.give)} versus received ${fmt(r.value.get)}">
          <div class="vb-give" style="width:${givePct}%"></div><div class="vb-get" style="width:${100 - givePct}%"></div>
        </div>
        <div class="hint">Value over replacement: how much better each player is than someone you could pick up for free.</div>
      </div>
    </div>

    <div class="grid">
      <div>
        <div class="card"><h3>Feedback</h3>
          <ul class="feedback">${r.feedback.map((f) => `<li class="${esc(f.tone)}">${esc(f.text)}</li>`).join('')}</ul>
        </div>
        <div class="card"><h3>Starting lineup after the trade</h3><div class="card-sub">Week ${r.week} projections</div>
          <table><thead><tr><th>Slot</th><th>Before</th><th class="num">Pts</th><th>After</th><th class="num">Pts</th></tr></thead><tbody>
          ${r.lineupAfter.map((s, i) => {
            const b = r.lineupBefore[i];
            const changed = (b.player?.id || null) !== (s.player?.id || null);
            const pts = (p) => (p ? fmt(p.out || p.bye ? 0 : p.projection) : '—');
            return `<tr class="${changed ? 'changed' : ''}"><td class="slot">${esc(s.slotLabel)}</td><td>${b.player ? esc(b.player.name) : '<span class="muted">Empty</span>'}</td><td class="num">${pts(b.player)}</td>
              <td>${s.player ? `${changed ? '<span class="plus">▲</span> ' : ''}${esc(s.player.name)}` : '<span class="muted">Empty</span>'}</td><td class="num">${pts(s.player)}</td></tr>`;
          }).join('')}
          </tbody></table>
        </div>
      </div>
      <div>
        <div class="card"><h3>Position impact</h3><div class="card-sub">Projected points from your starters at each position this week</div>
          <table><thead><tr><th>Pos</th><th class="num">Before</th><th class="num">After</th><th class="num">Change</th></tr></thead><tbody>
          ${posKeys.map((pos) => {
            const b = r.positions.before[pos] || 0;
            const a = r.positions.after[pos] || 0;
            return `<tr><td><span class="pos ${pos}">${pos}</span></td><td class="num">${fmt(b)}</td><td class="num">${fmt(a)}</td><td class="num ${toneOf(a - b)}">${signed(a - b)}</td></tr>`;
          }).join('')}
          </tbody></table>
        </div>
        <div class="card"><h3>Lineup changes</h3>
          ${r.entering.length || r.leaving.length ? `
            ${r.entering.map((p) => `<div class="change-row"><span class="plus">Starts</span>${playerCell(p, { showOpp: false })}</div>`).join('')}
            ${r.leaving.map((p) => `<div class="change-row"><span class="minus">Out of lineup</span>${playerCell(p, { showOpp: false })}</div>`).join('')}`
            : '<p class="muted">Your starting lineup stays the same this week.</p>'}
          ${r.suggestedDrops.length ? `<div class="subhead">You'd need to drop</div>${r.suggestedDrops.map((p) => `<div class="change-row"><span class="minus">Drop</span>${playerCell(p, { showOpp: false })}</div>`).join('')}` : ''}
        </div>
      </div>
    </div>`;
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

// ---------------- Login / sign up (Supabase Auth) ----------------
// Modes: login, signup, forgot (send reset email), reset (choose a new password after the email link).
const AUTH_MODES = {
  login: { title: 'Log in', sub: 'Log in to see your saved teams.', submit: 'Log in', email: true, pass: true, confirm: false, forgot: true, switchText: 'New here?', switchTo: 'signup', switchLabel: 'Create an account' },
  signup: { title: 'Create an account', sub: 'Your teams are saved to your account, so they are here every time you log in.', submit: 'Create account', email: true, pass: true, confirm: true, forgot: false, switchText: 'Already have an account?', switchTo: 'login', switchLabel: 'Log in' },
  forgot: { title: 'Reset your password', sub: "Enter your email and we'll send you a link to choose a new password.", submit: 'Send reset link', email: true, pass: false, confirm: false, forgot: false, switchText: 'Remembered it?', switchTo: 'login', switchLabel: 'Log in' },
  reset: { title: 'Choose a new password', sub: 'Enter a new password for your account.', submit: 'Save new password', email: false, pass: true, confirm: true, forgot: false, switchText: '', switchTo: null, switchLabel: '' },
};
let authMode = 'login';

function setAuthMode(mode, { keepNotice = false } = {}) {
  authMode = mode;
  const m = AUTH_MODES[mode];
  const newPassword = mode === 'signup' || mode === 'reset';
  $('#authTitle').textContent = m.title;
  $('#authSub').textContent = m.sub;
  $('#authSubmit').textContent = m.submit;
  $('#authEmailRow').hidden = !m.email;
  $('#authPassRow').hidden = !m.pass;
  $('#authConfirmRow').hidden = !m.confirm;
  $('#authForgot').hidden = !m.forgot;
  $('#authPassLabel').textContent = mode === 'reset' ? 'New password' : 'Password';
  $('#authPass').autocomplete = newPassword ? 'new-password' : 'current-password';
  $('#authPass').placeholder = newPassword ? 'At least 8 characters' : '';
  $('#authSwitchRow').hidden = !m.switchTo;
  $('#authSwitchText').textContent = m.switchText;
  $('#authSwitch').textContent = m.switchLabel;
  $('#authError').hidden = true;
  if (!keepNotice) $('#authNotice').hidden = true;
}

function authNotice(text) {
  $('#authNotice').textContent = text;
  $('#authNotice').hidden = false;
}
function authError(text) {
  $('#authError').textContent = text;
  $('#authError').hidden = false;
}

function showLogin(message) {
  state.user = null;
  $('#appLayout').hidden = true;
  $('#pageNav').hidden = true;
  $('#accountBox').hidden = true;
  $('#authView').hidden = false;
  if ($('#addDialog').open) $('#addDialog').close();
  if (message) authError(message);
  (authMode === 'reset' ? $('#authPass') : $('#authEmail')).focus();
}

/** Shown instead of the login form when .env has no Supabase settings yet. */
function showSetupNeeded() {
  showLogin();
  $('#authTitle').textContent = 'Connect Supabase';
  $('#authSub').innerHTML = "Accounts and saved teams are stored in Supabase, which isn't set up yet:"
    + '<ol class="setup-steps"><li>Create a free project at supabase.com.</li>'
    + '<li>Run <code>supabase/schema.sql</code> in its SQL Editor.</li>'
    + '<li>Copy <code>.env.example</code> to <code>.env</code> and fill in your project URL and publishable key.</li>'
    + '<li>Restart the app.</li></ol>';
  $('#authForm').hidden = true;
  $('#authSwitchRow').hidden = true;
}

async function showApp(user) {
  state.user = user;
  $('#authView').hidden = true;
  $('#appLayout').hidden = false;
  $('#pageNav').hidden = false;
  $('#accountBox').hidden = false;
  $('#accountName').textContent = user.email;
  state.page = pageFromHash();
  await loadTeams();
  loadCurrentPage();
}

$('#authSwitch').addEventListener('click', () => {
  setAuthMode(AUTH_MODES[authMode].switchTo);
  $('#authEmail').focus();
});
$('#authForgot').addEventListener('click', () => {
  setAuthMode('forgot');
  $('#authEmail').focus();
});

$('#authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#authEmail').value.trim();
  const password = $('#authPass').value;
  const m = AUTH_MODES[authMode];
  $('#authError').hidden = true;
  if (m.email && !email) return authError('Enter your email address.');
  if (m.pass && !password) return authError('Enter a password.');
  if (m.confirm && password !== $('#authConfirm').value) return authError('Passwords do not match.');
  const btn = $('#authSubmit');
  btn.disabled = true;
  try {
    if (authMode === 'forgot') {
      await api('/api/auth/forgot', { method: 'POST', body: { email } });
      setAuthMode('login');
      authNotice(`If ${email} has an account, a reset link is on its way. Open it on this computer.`);
      return;
    }
    if (authMode === 'reset') {
      await api('/api/auth/password', { method: 'POST', body: { password } });
      $('#authForm').reset();
      setAuthMode('login');
      const me = await api('/api/auth/me');
      if (me.user) return showApp(me.user);
      return authNotice('Password saved. Log in with your new password.');
    }
    const res = await api(`/api/auth/${authMode}`, { method: 'POST', body: { email, password } });
    localStorage.setItem('hasAccount', '1');
    $('#authForm').reset();
    if (res.needsConfirmation) {
      setAuthMode('login');
      authNotice(`Almost done: we sent a confirmation link to ${email}. Open it on this computer to finish creating your account.`);
      return;
    }
    await showApp(res.user);
  } catch (ex) {
    authError(ex.message);
  } finally {
    btn.disabled = false;
  }
});

$('#logoutBtn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  // Reload so nothing from the previous account stays in memory.
  location.reload();
});

/**
 * Links in Supabase emails come back as /#access_token=...&refresh_token=...&type=signup|recovery
 * (or #error=...). Hand the tokens to the server and clean them out of the address bar.
 */
async function handleEmailLink() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (!h.has('access_token') && !h.has('error')) return null;
  history.replaceState(null, '', location.pathname);
  if (h.has('error')) {
    authError(h.get('error_code') === 'otp_expired'
      ? 'That email link has expired or was already used. Log in, or request a new link.'
      : h.get('error_description') || "That email link didn't work.");
    return 'error';
  }
  try {
    await api('/api/auth/session', { method: 'POST', body: { access_token: h.get('access_token'), refresh_token: h.get('refresh_token') } });
    localStorage.setItem('hasAccount', '1');
    return h.get('type') === 'recovery' ? 'recovery' : 'confirmed';
  } catch (ex) {
    authError(ex.message);
    return 'error';
  }
}

// ---------------- Boot ----------------
(async function init() {
  try {
    state.nfl = await api('/api/state');
    $('#weekInfo').textContent = `${state.nfl.season} season · Week ${state.nfl.week}`;
  } catch {
    state.nfl = { season: String(new Date().getFullYear()), week: 1 };
  }
  // Coming back from an email link means the account exists, so start on Log in.
  const fromEmail = /access_token=|error=/.test(location.hash);
  setAuthMode(fromEmail || localStorage.getItem('hasAccount') ? 'login' : 'signup');
  const link = await handleEmailLink();
  const me = await api('/api/auth/me').catch(() => ({ configured: true, user: null }));
  if (!me.configured) return showSetupNeeded();
  if (link === 'recovery' && me.user) {
    setAuthMode('reset');
    return showLogin();
  }
  if (me.user) return showApp(me.user);
  showLogin();
})();
