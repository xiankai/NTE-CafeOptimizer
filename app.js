// ── STORAGE KEYS ───────────────────────────────────────────────────────────
const DATA_KEY     = 'cafe_origen_data_v2';
const SETTINGS_KEY = 'cafe_origen_settings';
const THEME_KEY    = 'cafe_origen_theme';

// Max popularity bonus: every shop at its popularity cap (+0.025 at 750).
const MAX_POPULARITY = 0.025;

// Master data (never mutated)
const masterData = MASTER_DATA;

// User state
let userState = { dishes: {}, characters: {} };
let settings = { cafesOwned: 5, trendCategory: '', trendBonus: 1.0, popularityBonus: 0, hotoriCatDecor: false };

// Worker reference
let optimizerWorker = null;

// ── INIT ───────────────────────────────────────────────────────────────────
function init() {
  initTheme();
  loadSettings();
  loadUserState();
  seedUserState();
  populateTrendDropdown();
  renderDishes();
  renderCharacters();
  updateRosterSummary();
  applySettings();
}

// ── THEME ──────────────────────────────────────────────────────────────────
function initTheme() {
  let theme = null;
  try { theme = localStorage.getItem(THEME_KEY); } catch {}
  if (theme !== 'light' && theme !== 'dark') theme = 'dark';
  applyTheme(theme);

  const btn = document.getElementById('themeToggle');
  if (btn) {
    btn.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
      applyTheme(next);
      try { localStorage.setItem(THEME_KEY, next); } catch {}
    });
  }
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const btn = document.getElementById('themeToggle');
  if (btn) btn.textContent = theme === 'light' ? '☀️' : '🌙';
}

// ── PERSISTENCE ────────────────────────────────────────────────────────────
function seedUserState() {
  masterData.dishes.forEach(d => {
    if (!userState.dishes[d.name]) userState.dishes[d.name] = { owned: false, level: 1 };
  });
  masterData.characters.forEach(c => {
    if (!userState.characters[c.name]) userState.characters[c.name] = { owned: false, level: 1 };
  });
  saveUserState();
}

function loadUserState() {
  try {
    const saved = localStorage.getItem(DATA_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed.dishes) || Array.isArray(parsed.characters)) {
        console.warn('Corrupt userState detected, resetting.');
        localStorage.removeItem(DATA_KEY);
        return;
      }
      userState.dishes     = (parsed.dishes     && typeof parsed.dishes === 'object')     ? parsed.dishes     : {};
      userState.characters = (parsed.characters && typeof parsed.characters === 'object') ? parsed.characters : {};
    }
  } catch (e) { console.warn('Could not load user state:', e); }
}

function saveUserState() {
  try { localStorage.setItem(DATA_KEY, JSON.stringify(userState)); }
  catch (e) { console.warn('Could not save user state:', e); }
}

function loadSettings() {
  try {
    const saved = localStorage.getItem(SETTINGS_KEY);
    if (saved) settings = { ...settings, ...JSON.parse(saved) };
  } catch {}
}

function saveSettings() {
  settings.cafesOwned      = Math.min(10, Math.max(1, parseInt(document.getElementById('cafesOwned').value) || 1));
  settings.trendCategory   = document.getElementById('trendCategory').value;
  settings.trendBonus      = parseFloat(document.getElementById('trendBonus').value) || 0;
  settings.popularityBonus = parseFloat(document.getElementById('popularityBonus').value) || 0;
  settings.hotoriCatDecor  = document.getElementById('hotoriCatDecor').checked;
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

function applySettings() {
  document.getElementById('cafesOwned').value      = settings.cafesOwned;
  document.getElementById('trendCategory').value   = settings.trendCategory;
  document.getElementById('trendBonus').value      = settings.trendBonus;
  document.getElementById('popularityBonus').value = settings.popularityBonus;
  document.getElementById('hotoriCatDecor').checked = !!settings.hotoriCatDecor;
}

// ── TABS ───────────────────────────────────────────────────────────────────
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById('tab-' + tab.dataset.tab).classList.add('active');
  });
});

// ── TREND DROPDOWN ─────────────────────────────────────────────────────────
function populateTrendDropdown() {
  const sel = document.getElementById('trendCategory');
  const dishTypes = [...new Set(masterData.dishes.map(d => d.type))].sort();
  const ingNames  = masterData.ingredients.map(i => i.name).sort();
  const ingCats   = [...new Set(masterData.ingredients.map(i => i.category).filter(Boolean))].sort();

  const addGroup = (label, items) => {
    if (!items.length) return;
    const grp = document.createElement('optgroup');
    grp.label = label;
    items.forEach(item => {
      const opt = document.createElement('option');
      opt.value = item;
      opt.textContent = item;
      if (item === settings.trendCategory) opt.selected = true;
      grp.appendChild(opt);
    });
    sel.appendChild(grp);
  };
  addGroup('Dish Types', dishTypes);
  addGroup('Categories', ingCats);
  addGroup('Ingredients', ingNames);
}

// ── DISHES ─────────────────────────────────────────────────────────────────
function renderDishes() {
  const tbody = document.getElementById('dishTableBody');
  tbody.innerHTML = '';

  masterData.dishes.forEach(d => {
    if (!userState.dishes[d.name]) userState.dishes[d.name] = { owned: false, level: 1 };
    const us = userState.dishes[d.name];
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="text-align:center">
        <input type="checkbox" data-dish-owned="${d.name}" ${us.owned ? 'checked' : ''} />
      </td>
      <td>
        <select data-dish-lvl="${d.name}" style="width:70px">
          <option value="1" ${us.level == 1 ? 'selected' : ''}>L1</option>
          <option value="2" ${us.level == 2 ? 'selected' : ''}>L2</option>
        </select>
      </td>
      <td class="name-col">${d.name}</td>
      <td class="type-col">${d.type}</td>
      <td style="font-size:0.75rem;max-width:200px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--text3)">${d.ingredients}</td>
      <td>${d.priceL1}</td>
      <td>${d.priceL2}</td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll('[data-dish-owned]').forEach(cb => {
    cb.addEventListener('change', () => {
      const name = cb.dataset.dishOwned;
      userState.dishes[name].owned = cb.checked;
      saveUserState(); updateRosterSummary();
    });
  });

  tbody.querySelectorAll('[data-dish-lvl]').forEach(sel => {
    sel.addEventListener('change', () => {
      const name = sel.dataset.dishLvl;
      userState.dishes[name].level = parseInt(sel.value);
      saveUserState();
    });
  });

  const btnOwned = document.getElementById('btnToggleAllOwned');
  const allOwned = masterData.dishes.every(d => userState.dishes[d.name]?.owned);
  btnOwned.textContent = allOwned ? 'Unown All' : 'Own All';
  btnOwned.classList.toggle('active', allOwned);
  btnOwned.onclick = () => {
    const nowAllOwned = masterData.dishes.every(d => userState.dishes[d.name]?.owned);
    masterData.dishes.forEach(d => {
      if (!userState.dishes[d.name]) userState.dishes[d.name] = { owned: false, level: 1 };
      userState.dishes[d.name].owned = !nowAllOwned;
    });
    saveUserState(); updateRosterSummary(); renderDishes();
  };

  const btnLevel = document.getElementById('btnToggleAllLevel');
  const allL2 = masterData.dishes.every(d => userState.dishes[d.name]?.level === 2);
  btnLevel.textContent = allL2 ? 'Set All L1' : 'Set All L2';
  btnLevel.classList.toggle('active', allL2);
  btnLevel.onclick = () => {
    const nowAllL2 = masterData.dishes.every(d => userState.dishes[d.name]?.level === 2);
    masterData.dishes.forEach(d => {
      if (!userState.dishes[d.name]) userState.dishes[d.name] = { owned: false, level: 1 };
      userState.dishes[d.name].level = nowAllL2 ? 1 : 2;
    });
    saveUserState(); renderDishes();
  };
}

// ── CHARACTERS ─────────────────────────────────────────────────────────────
function renderCharacters() {
  const container = document.getElementById('charCards');
  container.innerHTML = '';

  masterData.characters.forEach(c => {
    if (!userState.characters[c.name]) userState.characters[c.name] = { owned: false, level: 1 };
    const us = userState.characters[c.name];
    const isOwned = us.owned;

    const card = document.createElement('div');
    card.className = `char-card${isOwned ? ' owned' : ''}`;

    const skillsHtml = (c.skills || []).map(s => `
      <div class="skill-item">
        <span class="skill-lvl">L${s.level}</span>
        <span class="skill-val">${s.val > 0 && s.type.includes('Traffic') ? '+'+s.val : s.val > 0 && s.val < 1 ? '+'+s.val.toFixed(3) : s.val}</span>
        <span class="skill-type">${s.type}</span>
        ${s.tag !== 'None' ? `<span class="skill-tag">/ ${s.tag}</span>` : ''}
        ${s.req > 0 ? `<span class="skill-req">(req ${s.req})</span>` : ''}
      </div>
    `).join('');

    card.innerHTML = `
      <div class="char-card-header">
        <div class="char-card-left">
          <span class="char-name">${c.name}</span>
          <span class="char-owned-badge ${isOwned ? 'owned' : 'unowned'}">${isOwned ? 'Owned' : 'Not Owned'}</span>
        </div>
        <span class="char-chevron">▼</span>
      </div>
      <div class="char-card-body">
        <div class="char-controls">
          <div class="char-control-item">
            <label>Owned</label>
            <input type="checkbox" data-char-owned="${c.name}" ${isOwned ? 'checked' : ''} />
          </div>
          <div class="char-control-item">
            <label>Level</label>
            <input type="number" min="1" max="5" value="${us.level || 1}" data-char-lvl="${c.name}" />
          </div>
        </div>
        <div class="skills-section">
          <div class="skills-title">Skills</div>
          <div class="skill-list">${skillsHtml}</div>
        </div>
      </div>
    `;

    container.appendChild(card);
  });

  container.querySelectorAll('.char-card-header').forEach(header => {
    header.addEventListener('click', () => {
      header.closest('.char-card').classList.toggle('open');
    });
  });

  container.querySelectorAll('[data-char-owned]').forEach(cb => {
    cb.addEventListener('change', () => {
      const name = cb.dataset.charOwned;
      userState.characters[name].owned = cb.checked;
      const card = cb.closest('.char-card');
      const badge = card.querySelector('.char-owned-badge');
      if (cb.checked) {
        card.classList.add('owned');
        badge.className = 'char-owned-badge owned';
        badge.textContent = 'Owned';
      } else {
        card.classList.remove('owned');
        badge.className = 'char-owned-badge unowned';
        badge.textContent = 'Not Owned';
      }
      saveUserState(); updateRosterSummary();
    });
  });

  container.querySelectorAll('[data-char-lvl]').forEach(inp => {
    inp.addEventListener('change', () => {
      const name = inp.dataset.charLvl;
      userState.characters[name].level = Math.max(1, Math.min(5, parseInt(inp.value) || 1));
      inp.value = userState.characters[name].level;
      saveUserState();
    });
  });

  const btnCharOwned = document.getElementById('btnCharToggleAllOwned');
  const allCharsOwned = masterData.characters.every(c => userState.characters[c.name]?.owned);
  btnCharOwned.textContent = allCharsOwned ? 'Unown All' : 'Own All';
  btnCharOwned.classList.toggle('active', allCharsOwned);
  btnCharOwned.onclick = () => {
    const nowAllOwned = masterData.characters.every(c => userState.characters[c.name]?.owned);
    masterData.characters.forEach(c => {
      if (!userState.characters[c.name]) userState.characters[c.name] = { owned: false, level: 1 };
      userState.characters[c.name].owned = !nowAllOwned;
    });
    saveUserState(); updateRosterSummary(); renderCharacters();
  };

  const btnCharLevel = document.getElementById('btnCharToggleAllLevel');
  const allCharL5 = masterData.characters.every(c => (userState.characters[c.name]?.level || 1) === 5);
  btnCharLevel.textContent = allCharL5 ? 'Set All L1' : 'Set All L5';
  btnCharLevel.classList.toggle('active', allCharL5);
  btnCharLevel.onclick = () => {
    const nowAllL5 = masterData.characters.every(c => (userState.characters[c.name]?.level || 1) === 5);
    masterData.characters.forEach(c => {
      if (!userState.characters[c.name]) userState.characters[c.name] = { owned: false, level: 1 };
      userState.characters[c.name].level = nowAllL5 ? 1 : 5;
    });
    saveUserState(); renderCharacters();
  };
}

// ── ROSTER SUMMARY ─────────────────────────────────────────────────────────
function updateRosterSummary() {
  const cafes = parseInt(document.getElementById('cafesOwned').value) || 1;
  const maxD = cafes, maxC = cafes * 2;
  const ownedDishes = masterData.dishes.filter(d => (userState.dishes[d.name] || {}).owned).length;
  const ownedChars  = masterData.characters.filter(c => (userState.characters[c.name] || {}).owned).length;

  document.getElementById('rosterSummary').innerHTML = `
    Dishes: <span>${ownedDishes}</span> owned / <span>${maxD}</span> slots<br>
    Characters: <span>${ownedChars}</span> owned / <span>${maxC}</span> slots<br>
    Dish combos: <span>${nCr(ownedDishes, Math.min(ownedDishes, maxD)).toLocaleString()}</span><br>
    Char combos: <span>${nCr(ownedChars, Math.min(ownedChars, maxC)).toLocaleString()}</span>
  `;
}

['cafesOwned', 'trendCategory', 'trendBonus', 'popularityBonus', 'hotoriCatDecor'].forEach(id => {
  document.getElementById(id).addEventListener('input', () => { saveSettings(); updateRosterSummary(); });
  document.getElementById(id).addEventListener('change', () => { saveSettings(); updateRosterSummary(); });
});

const popMaxBtn = document.getElementById('popularityMaxBtn');
if (popMaxBtn) {
  popMaxBtn.addEventListener('click', () => {
    document.getElementById('popularityBonus').value = MAX_POPULARITY;
    saveSettings();
    updateRosterSummary();
  });
}

function nCr(n, r) {
  if (r > n || r < 0) return 0;
  if (r === 0 || r === n) return 1;
  r = Math.min(r, n - r);
  let result = 1;
  for (let i = 0; i < r; i++) result = result * (n - i) / (i + 1);
  return Math.round(result);
}

// ── OPTIMIZER (Web Worker) ─────────────────────────────────────────────────
document.getElementById('btnRun').addEventListener('click', () => {
  saveSettings();
  updateRosterSummary();
  startOptimizer();
});

function startOptimizer() {
  const btnRun = document.getElementById('btnRun');
  const progressContainer = document.getElementById('progressContainer');
  const progressBar = document.getElementById('progressBar');
  const progressText = document.getElementById('progressText');
  const progressDetail = document.getElementById('progressDetail');

  // Kill any existing worker
  if (optimizerWorker) {
    optimizerWorker.terminate();
    optimizerWorker = null;
  }

  // Show progress UI
  btnRun.disabled = true;
  btnRun.innerHTML = '<span class="btn-icon">⏳</span> Optimizing…';
  progressContainer.style.display = 'block';
  progressBar.style.width = '0%';
  progressBar.classList.remove('done');
  progressText.textContent = 'Starting…';
  progressDetail.textContent = '';

  // Create worker (a synchronous SecurityError here would otherwise leave
  // the button stuck disabled)
  try {
    optimizerWorker = new Worker('worker.js');
  } catch (err) {
    btnRun.disabled = false;
    btnRun.innerHTML = '<span class="btn-icon">⚡</span> Run Optimizer';
    progressContainer.style.display = 'none';
    showError('Could not start optimizer worker: ' + (err && err.message ? err.message : err));
    return;
  }

  optimizerWorker.onmessage = function (e) {
    if (e.target !== optimizerWorker) return; // ignore stale workers
    const msg = e.data;

    switch (msg.type) {
      case 'progress':
        const pct = Math.round((msg.current / msg.total) * 100);
        progressBar.style.width = pct + '%';
        progressText.textContent = msg.phase || '';
        progressDetail.textContent = msg.detail || '';
        break;

      case 'done':
        optimizerWorker = null;
        btnRun.disabled = false;
        btnRun.innerHTML = '<span class="btn-icon">⚡</span> Run Optimizer';
        progressBar.style.width = '100%';
        progressBar.classList.add('done');
        progressText.textContent = 'Complete';

        if (msg.payload) {
          if (msg.payload.error) {
            progressContainer.style.display = 'none';
            showError(msg.payload.error);
          } else {
            showResults(msg.payload);
            // Hide progress after a brief delay
            setTimeout(() => {
              progressContainer.style.display = 'none';
            }, 2000);
          }
        }
        break;

      case 'error':
        optimizerWorker = null;
        btnRun.disabled = false;
        btnRun.innerHTML = '<span class="btn-icon">⚡</span> Run Optimizer';
        progressContainer.style.display = 'none';
        showError('Optimizer error: ' + msg.payload);
        break;
    }
  };

  // Handle worker load/runtime failures so the UI never stays stuck
  optimizerWorker.onerror = function (e) {
    optimizerWorker = null;
    btnRun.disabled = false;
    btnRun.innerHTML = '<span class="btn-icon">⚡</span> Run Optimizer';
    progressContainer.style.display = 'none';
    showError('Optimizer failed to start: ' + (e.message || 'worker script error'));
  };

  // Post the data
  optimizerWorker.postMessage({
    masterData,
    userState,
    settings
  });
}

// ── RESULTS ────────────────────────────────────────────────────────────────
function showError(msg) {
  document.getElementById('resultsArea').innerHTML = `
    <div class="results-placeholder">
      <div class="placeholder-icon">⚠️</div>
      <p style="color:var(--red)">${msg}</p>
    </div>`;
}

function showResults(data) {
  const { trendCategory, trendBonus } = settings;
  const trafficRatio = data.traffic / 100;

  const trendHtml = trendCategory
    ? `<div style="font-family:var(--mono);font-size:0.78rem;color:var(--accent);margin-bottom:0.5rem">🔥 Trend: ${trendCategory} (+${trendBonus.toFixed(2)} Fons)</div>`
    : '';

  const statsHtml = `
    <div class="result-stat-row">
      <div class="result-stat">
        <div class="result-stat-label">Traffic</div>
        <div class="result-stat-value">${data.traffic.toFixed(2)}</div>
      </div>
      <div class="result-stat">
        <div class="result-stat-label">Price Buff</div>
        <div class="result-stat-value">+${data.priceBuff.toFixed(2)}</div>
      </div>
      <div class="result-stat">
        <div class="result-stat-label">Price Mult</div>
        <div class="result-stat-value">×${data.priceMultiplier.toFixed(3)}</div>
      </div>
      <div class="result-stat" style="border-color:var(--accent);background:rgba(245,166,35,0.06)">
        <div class="result-stat-label">Total Income (Displayed In-game)</div>
        <div class="result-stat-value">${data.income.toFixed(2)} <span style="font-size:0.7rem;color:var(--text3)">Fons/hr</span></div>
      </div>
      <div class="result-stat" style="border-color:var(--accent);background:rgba(245,166,35,0.06)">
        <div class="result-stat-label">Total Income (Actual)</div>
        <div class="result-stat-value">${data.incomeActual.toFixed(2)} <span style="font-size:0.7rem;color:var(--text3)">Fons/hr</span></div>
      </div>
    </div>`;

  const dishesHtml = `
    <div class="result-section-title">🍽️ Best Menu</div>
    <div class="result-menu">
      ${data.dishes.map(d => {
        const finalPrice = (d.basePrice + data.priceBuff) * data.priceMultiplier;
        return `
          <div class="result-dish">
            <div class="result-dish-name">
              ${d.isTrending ? '<span class="trend-badge">🔥</span>' : ''}
              ${d.name}
              <span style="font-size:0.7rem;color:var(--text3);font-family:var(--mono)">${d.type}</span>
            </div>
            <div style="display:flex;gap:1rem;font-family:var(--mono);font-size:0.8rem">
              <span class="result-dish-price">${finalPrice.toFixed(2)} Fons</span>
              <span class="result-dish-income">${(finalPrice * trafficRatio).toFixed(2)}/hr</span>
            </div>
          </div>`;
      }).join('')}
    </div>`;

  const logNames = e => e.names || [{ name: e.name, owned: true, inTeam: true }];
  const teamSize = (data.log || [])
    .filter(e => !e.decor)
    .reduce((sum, e) => sum + logNames(e).filter(n => n.inTeam).length, 0);

  const logHtml = data.log && data.log.length > 0 ? `
    <div class="result-section-title" style="margin-top:1rem">👥 Your Team (${teamSize} characters)</div>
    <div class="result-log">
      ${data.log.map(e => {
        const names = logNames(e);
        const team = names.filter(n => n.inTeam);
        const swaps = names.filter(n => !n.inTeam);
        const teamHtml = team.map(n => `<span class="log-name">${n.name}</span>`).join('');
        const buffsLabel = team.length > 1 ? `${team.length} × ${e.buffs}` : e.buffs; // stack-reviewer-ignore: a lone pick reads better without "1 ×"; the header carries the total
        const swapsHtml = swaps.length
          ? `<div class="log-swaps">Same buff: ${swaps.map(n => {
              const cls = n.owned ? 'log-swap' : 'log-swap unowned';
              const title = n.owned ? '' : ' title="Not owned"';
              return `<span class="${cls}"${title}>${n.name}${n.owned ? '' : '†'}</span>`;
            }).join(', ')}</div>`
          : '';
        const detailsHtml = (e.details && e.details.length)
          ? `<div class="log-details">${e.details.map(d => `<div class="log-detail-item">${d.text}</div>`).join('')}</div>`
          : '';
        return `
          <div class="log-entry">
            <div class="log-main">
              <span class="log-names">${teamHtml}</span>
              <span class="log-buffs">${buffsLabel}</span>
            </div>
            ${swapsHtml}
            ${detailsHtml}
          </div>`;
      }).join('')}
    </div>
    ${data.log.some(e => (e.names || []).some(n => !n.owned)) ? '<div class="log-hint">† = not owned yet (can give this buff once obtained)</div>' : ''}
  </div>` : '';

  document.getElementById('resultsArea').innerHTML = `
    <div class="results-output">${trendHtml}${statsHtml}${dishesHtml}${logHtml}
    ${data.approximate ? `
      <div class="result-approx-note">⚠️ Very large roster — result is a fast near-optimal approximation (exact search would take too long).</div>` : ''}
    </div>`;
}

// ── START ──────────────────────────────────────────────────────────────────
init();
