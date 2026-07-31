'use strict';
/**
 * Test harness for the optimized Cafe optimizer engine.
 *
 * Run:  node test_optimizer.cjs
 *
 * Verifies:
 *   A. findBestTeam (fast exact)  ==  exhaustiveTeamSearch  on random profiles
 *   B. enumeratePatterns         ==  brute-force combo grouping  (pattern set + max price sum)
 *   C. runOptimizer income       ==  original brute-force income  on random scenarios
 *   D. worker message protocol works (progress → done)
 *   E. benchmarks vs the original engine
 */
const fs = require('node:fs');
const path = require('node:path');

// ── Load MASTER_DATA from data.js ──────────────────────────────────────
const dataCode = fs.readFileSync(path.join(__dirname, 'data.js'), 'utf8');
const mod = { exports: {} };
new Function('module', dataCode + '\nmodule.exports = MASTER_DATA;')(mod);
const MASTER_DATA = mod.exports;

const W = require('./worker.js');
const { runOptimizer, findBestTeam, exhaustiveTeamSearch, buildDishBuckets, enumeratePatterns, TYPE_INDEX } = W;

// ── Seeded PRNG for reproducible tests ─────────────────────────────────
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── Original brute-force engine (faithful port of the deployed app.js) ─
function getCombinations(array, size) {
  const result = [];
  function helper(start, combo) {
    if (combo.length === size) { result.push(combo.slice()); return; }
    for (let i = start; i < array.length; i++) { combo.push(array[i]); helper(i + 1, combo); combo.pop(); }
  }
  helper(0, []);
  return result;
}

function originalBruteForce(masterData, userState, settings) {
  const { cafesOwned, trendCategory, trendBonus, hotoriCatDecor } = settings;
  const trendMatch = trendCategory.toLowerCase();
  const maxDishes = cafesOwned;
  const maxChars = cafesOwned * 2;

  const trendingSubItems = trendMatch
    ? new Set(masterData.ingredients.filter(r => r.category.toLowerCase() === trendMatch).map(r => r.name.toLowerCase()))
    : new Set();

  const ownedDishes = [];
  masterData.dishes.forEach(d => {
    const us = userState.dishes[d.name] || {};
    if (!us.owned) return;
    const lvl = us.level || 1;
    const base = (lvl == 2) ? d.priceL2 : d.priceL1;
    const ingredients = d.ingredients.toLowerCase();
    const typeMatch = trendMatch && d.type.toLowerCase().includes(trendMatch);
    let subMatch = false;
    for (const sub of trendingSubItems) { if (ingredients.includes(sub)) { subMatch = true; break; } }
    const ingMatch = trendMatch && (ingredients.includes(trendMatch) || subMatch);
    ownedDishes.push({ name: d.name, type: d.type, basePrice: base + ((typeMatch || ingMatch) ? trendBonus : 0), isTrending: typeMatch || ingMatch });
  });

  const ownedChars = [];
  masterData.characters.forEach(c => {
    const us = userState.characters[c.name] || {};
    if (!us.owned) return;
    const charLvl = us.level || 1;
    const skills = (c.skills || [])
      .filter(s => charLvl >= (s.level || 1) && s.val > 0)
      .map(s => ({ val: s.val, req: s.req || 0, type: s.type, tag: s.tag || 'None' }));
    if (skills.length > 0) ownedChars.push({ name: c.name, skills });
  });

  if (ownedDishes.length === 0) return { error: 'no dishes' };
  if (ownedDishes.length < maxDishes) return { error: 'not enough dishes' };

  const dishCombos = getCombinations(ownedDishes, maxDishes);
  const charCombos = ownedChars.length > 0 ? getCombinations(ownedChars, Math.min(ownedChars.length, maxChars)) : [[]];

  let bestScore = 0, bestIncome = 0, bestMenu = null, bestTeam = null;

  dishCombos.forEach(testMenu => {
    const tagCounts = {};
    testMenu.forEach(d => { tagCounts[d.type] = (tagCounts[d.type] || 0) + 1; });
    const maxTagCount = Math.max(...Object.values(tagCounts), 0);

    charCombos.forEach(testTeam => {
      let currentTraffic = 2400;
      let currentPriceBuff = 0;
      let currentPriceMultiplier = 1.0;

      const getTagCount = skill => {
        if (skill.tag === 'None') return 0;
        if (skill.tag === 'Any') return maxTagCount;
        return tagCounts[skill.tag] || 0;
      };
      const skillActivates = skill => (skill.tag === 'None' ? skill.req : getTagCount(skill)) >= skill.req;

      testTeam.forEach(c => {
        c.skills.forEach(skill => {
          if (skill.type === 'Traffic_Multiply' || skill.type === 'Price_Multiply') return;
          if (!skillActivates(skill)) return;
          if (skill.type === 'Traffic_Flat') currentTraffic += skill.val;
          if (skill.type === 'Price_Flat') currentPriceBuff += skill.val;
        });
      });

      let tt = 0;
      testTeam.forEach(c => {
        c.skills.forEach(skill => {
          if (skill.type !== 'Traffic_Multiply') return;
          if (!skillActivates(skill)) return;
          tt += currentTraffic * skill.val;
        });
      });
      if (hotoriCatDecor) tt += currentTraffic * 0.01;
      currentTraffic += tt;

      testTeam.forEach(c => {
        c.skills.forEach(skill => {
          if (skill.type !== 'Price_Multiply') return;
          if (!skillActivates(skill)) return;
          currentPriceMultiplier += skill.val;
        });
      });

      const trafficRatio = currentTraffic / 100;
      const totalIncome = testMenu.reduce((sum, d) => sum + (d.basePrice + currentPriceBuff) * currentPriceMultiplier * trafficRatio, 0);

      if (totalIncome > bestScore) {
        bestScore = totalIncome; bestIncome = totalIncome; bestMenu = testMenu; bestTeam = testTeam;
      }
    });
  });

  return bestMenu ? { income: bestIncome, menu: bestMenu, team: bestTeam } : { error: 'no valid roster' };
}

// ── Helpers ────────────────────────────────────────────────────────────
let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { failures++; console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

function randomUserState(rng, dishes, chars) {
  const userState = { dishes: {}, characters: {} };
  dishes.forEach(d => {
    userState.dishes[d.name] = {
      owned: rng() < 0.6,
      level: rng() < 0.45 ? 2 : 1
    };
  });
  chars.forEach(c => {
    userState.characters[c.name] = {
      owned: rng() < 0.6,
      level: 1 + Math.floor(rng() * 5)
    };
  });
  return userState;
}

const TRENDS = ['', 'Beverages', 'Main Dishes', 'Desserts', 'Fruit', 'Milk', 'Coffee Beans', 'Apple', 'Fish'];

// ═══════════════════════════════════════════════════════════════════════
// A. findBestTeam (fast) == exhaustiveTeamSearch
// ═══════════════════════════════════════════════════════════════════════
console.log('\n[A] findBestTeam == exhaustiveTeamSearch (random profiles)');
{
  const rng = mulberry32(1234);
  let tested = 0, skipped = 0;
  for (let trial = 0; trial < 400; trial++) {
    const n = 1 + Math.floor(rng() * 22);          // 1..22 chars
    const take = 1 + Math.floor(rng() * 14);       // 1..14
    const S = 20 + rng() * 120;                    // dish price sum
    const nDishes = 1 + Math.floor(rng() * 12);
    const hotori = rng() < 0.5;
    const profiles = [];
    for (let i = 0; i < n; i++) {
      profiles.push({
        name: 'c' + i,
        TF: rng() < 0.7 ? Math.round(rng() * 400) / 10 : 0,
        PF: rng() < 0.7 ? Math.round(rng() * 200) / 100 : 0,
        PM: rng() < 0.12 ? Math.round(rng() * 100) / 1000 : 0,
        TM: rng() < 0.12 ? Math.round(rng() * 100) / 1000 : 0
      });
    }
    const fast = findBestTeam(profiles, take, S, nDishes, hotori);
    if (fast.approximate) { skipped++; continue; }  // fallback path — not comparable to exhaustive
    const slow = exhaustiveTeamSearch(profiles, Math.min(n, take), S, nDishes, hotori ? 0.01 : 0);
    if (Math.abs(fast.income - slow.income) > 1e-9) {
      check(`trial ${trial}`, false, `fast=${fast.income} slow=${slow.income}`);
      break;
    }
    tested++;
  }
  check(`400 random profile pools agree (${tested} exact, ${skipped} skipped)`, tested >= 300);
}

// ═══════════════════════════════════════════════════════════════════════
// A2. greedy fallback sanity: terminates, valid team, ≤ optimum
// ═══════════════════════════════════════════════════════════════════════
console.log('\n[A2] greedy fallback sanity');
{
  const rng = mulberry32(555);
  let ok = true;
  for (let trial = 0; trial < 60; trial++) {
    const n = 6 + Math.floor(rng() * 12);            // 6..17 chars
    const take = 2 + Math.floor(rng() * 8);
    const S = 30 + rng() * 100;
    const nDishes = 2 + Math.floor(rng() * 8);
    const profiles = [];
    for (let i = 0; i < n; i++) {
      profiles.push({
        name: 'c' + i,
        TF: rng() < 0.7 ? Math.round(rng() * 400) / 10 : 0,
        PF: rng() < 0.7 ? Math.round(rng() * 200) / 100 : 0,
        PM: rng() < 0.3 ? Math.round(rng() * 100) / 1000 : 0,
        TM: rng() < 0.3 ? Math.round(rng() * 100) / 1000 : 0
      });
    }
    const greedy = W.greedyTeamSearch(profiles, Math.min(n, take), S, nDishes, 0);
    const opt = exhaustiveTeamSearch(profiles, Math.min(n, take), S, nDishes, 0);
    if (greedy.indices.length > Math.min(n, take)) { ok = false; check(`trial ${trial} team size`, false); break; }
    if (greedy.income > opt.income + 1e-9) { ok = false; check(`trial ${trial} exceeds optimum`, false, `${greedy.income} > ${opt.income}`); break; }
    if (greedy.income < opt.income * 0.9) { ok = false; check(`trial ${trial} too far from optimum`, false, `${greedy.income} vs ${opt.income}`); break; }
  }
  check('60 trials: greedy terminates, valid, ≥90% of exact optimum', ok);
}

// ═══════════════════════════════════════════════════════════════════════
// B. enumeratePatterns == brute-force combo grouping
// ═══════════════════════════════════════════════════════════════════════
console.log('\n[B] enumeratePatterns vs brute-force combo grouping');
{
  const rng = mulberry32(99);
  let ok = true;
  for (let trial = 0; trial < 60; trial++) {
    // random subset of dishes with random levels
    const owned = MASTER_DATA.dishes.filter(() => rng() < 0.7).map(d => {
      const lvl = rng() < 0.5 ? 2 : 1;
      return {
        name: d.name,
        type: d.type,
        typeIdx: TYPE_INDEX[d.type] !== undefined ? TYPE_INDEX[d.type] : -1,
        basePrice: lvl === 2 ? d.priceL2 : d.priceL1,
        isTrending: false
      };
    });
    if (owned.length === 0) continue;
    const k = 1 + Math.floor(rng() * Math.min(owned.length, 10));

    const { buckets, prefix } = buildDishBuckets(owned, 3);
    const pats = enumeratePatterns(buckets, prefix, k, 3);

    // brute force: enumerate all C(n,k) menus, group by tag pattern
    const comboPatterns = new Map(); // key → { counts, maxS }
    for (const combo of getCombinations(owned, k)) {
      const counts = [0, 0, 0];
      let S = 0;
      for (const d of combo) { S += d.basePrice; if (d.typeIdx >= 0 && d.typeIdx < 3) counts[d.typeIdx]++; }
      const key = counts.join(',');
      const g = comboPatterns.get(key);
      if (!g) comboPatterns.set(key, { S });
      else if (S > g.S) g.S = S;
    }

    if (pats.length !== comboPatterns.size) { ok = false; check(`trial ${trial} pattern count`, false, `${pats.length} vs ${comboPatterns.size}`); break; }
    for (const p of pats) {
      const key = p.counts.join(',');
      const g = comboPatterns.get(key);
      if (!g || Math.abs(g.S - p.S) > 1e-9) { ok = false; check(`trial ${trial} pattern ${key}`, false, `enum S=${p.S} brute S=${g ? g.S : 'missing'}`); break; }
    }
    if (!ok) break;
  }
  check('60 random dish pools: identical pattern sets + max price sums', ok);
}

// ═══════════════════════════════════════════════════════════════════════
// C. runOptimizer income == original brute-force income (end-to-end)
// ═══════════════════════════════════════════════════════════════════════
console.log('\n[C] runOptimizer == original brute force (random scenarios)');
{
  const rng = mulberry32(2024);
  let trials = 0, skipped = 0;
  const maxIter = 15 * 1000 * 1000; // brute-force iteration budget per trial

  for (let trial = 0; trial < 120; trial++) {
    const cafes = 1 + Math.floor(rng() * 10); // 1..10
    const userState = randomUserState(rng, MASTER_DATA.dishes, MASTER_DATA.characters);
    const settings = {
      cafesOwned: cafes,
      trendCategory: TRENDS[Math.floor(rng() * TRENDS.length)],
      trendBonus: Math.round(rng() * 500) / 100,
      popularityBonus: Math.round(rng() * 100) / 100,
      hotoriCatDecor: rng() < 0.5
    };

    // estimate brute-force cost; skip pathological trials
    const nD = MASTER_DATA.dishes.filter(d => userState.dishes[d.name].owned).length;
    const nC = MASTER_DATA.characters.filter(c => userState.characters[c.name].owned).length;
    if (nD < cafes) { skipped++; continue; }
    const dc = combos(nD, Math.min(nD, cafes));
    const cc = combos(nC, Math.min(nC, cafes * 2));
    if (dc * cc > maxIter) { skipped++; continue; }

    const expected = originalBruteForce(MASTER_DATA, userState, settings);
    const actual = runOptimizer(MASTER_DATA, userState, settings);
    if (actual.error || expected.error) {
      if (Boolean(actual.error) !== Boolean(expected.error)) {
        check(`trial ${trial} error mismatch`, false, `new=${actual.error || 'ok'} orig=${expected.error || 'ok'}`);
        break;
      }
      skipped++; continue;
    }

    const diff = Math.abs(actual.income - expected.income);
    if (diff > 1e-6 || actual.income + 1e-9 < expected.income) {
      check(`trial ${trial} (cafes=${cafes}, trend=${settings.trendCategory || 'none'})`, false,
        `new=${actual.income.toFixed(6)} orig=${expected.income.toFixed(6)}`);
      break;
    }
    trials++;
  }
  check(`120 random scenarios: income identical to brute force (${trials} run, ${skipped} skipped)`, trials > 60);
}

function combos(n, r) {
  if (r > n || r < 0) return 0;
  r = Math.min(r, n - r);
  let res = 1;
  for (let i = 0; i < r; i++) res = res * (n - i) / (i + 1);
  return Math.round(res);
}

// ═══════════════════════════════════════════════════════════════════════
// F. runOptimizer == original brute force with 4 dish types (generalized
//    per-type path — exercises 'Any'-tag max over all types and tags on
//    non-classic types)
// ═══════════════════════════════════════════════════════════════════════
console.log('\n[F] runOptimizer == brute force on a 4-type dataset');
{
  const rng = mulberry32(4242);
  const types = ['Beverages', 'Main Dishes', 'Desserts', 'Snacks'];
  const tags = ['None', 'Any', 'Beverages', 'Main Dishes', 'Desserts', 'Snacks'];
  const dishes = [];
  for (let i = 0; i < 16; i++) {
    dishes.push({
      name: 'D' + i,
      type: types[i % 4],
      ingredients: 'x',
      priceL1: 2 + rng() * 6,
      priceL2: 6 + rng() * 8
    });
  }
  const characters = [];
  for (let i = 0; i < 10; i++) {
    const skills = [];
    const nSk = 1 + Math.floor(rng() * 3);
    for (let j = 0; j < nSk; j++) {
      const t = ['Traffic_Flat', 'Price_Flat', 'Traffic_Multiply', 'Price_Multiply'][Math.floor(rng() * 4)];
      skills.push({
        level: 1 + Math.floor(rng() * 5),
        val: t.includes('Multiply') ? 0.005 + rng() * 0.03 : t.includes('Traffic') ? 5 + rng() * 20 : 0.05 + rng() * 0.4,
        req: rng() < 0.5 ? 1 + Math.floor(rng() * 3) : 0,
        type: t,
        tag: tags[Math.floor(rng() * tags.length)]
      });
    }
    characters.push({ name: 'C' + i, skills });
  }
  const master = { ingredients: MASTER_DATA.ingredients, dishes, characters };

  let trials = 0, skipped = 0, ok = true;
  for (let trial = 0; trial < 40; trial++) {
    const cafes = 1 + Math.floor(rng() * 6);
    const us = { dishes: {}, characters: {} };
    dishes.forEach(d => us.dishes[d.name] = { owned: rng() < 0.7, level: rng() < 0.5 ? 2 : 1 });
    characters.forEach(c => us.characters[c.name] = { owned: rng() < 0.7, level: 1 + Math.floor(rng() * 5) });
    const settings = {
      cafesOwned: cafes,
      trendCategory: rng() < 0.4 ? types[Math.floor(rng() * 4)] : '',
      trendBonus: Math.round(rng() * 300) / 100,
      popularityBonus: 0,
      hotoriCatDecor: rng() < 0.5
    };
    const nD = dishes.filter(d => us.dishes[d.name].owned).length;
    const nC = characters.filter(c => us.characters[c.name].owned).length;
    if (nD < cafes) { skipped++; continue; }
    if (combos(nD, Math.min(nD, cafes)) * combos(nC, Math.min(nC, cafes * 2)) > 8e6) { skipped++; continue; }

    const expected = originalBruteForce(master, us, settings);
    const actual = runOptimizer(master, us, settings);
    if (actual.error || expected.error) {
      if (Boolean(actual.error) !== Boolean(expected.error)) {
        ok = false; check(`trial ${trial} error mismatch`, false, `new=${actual.error || 'ok'} orig=${expected.error || 'ok'}`);
        break;
      }
      skipped++; continue;
    }
    if (Math.abs(actual.income - expected.income) > 1e-6) {
      ok = false;
      check(`trial ${trial} (cafes=${cafes})`, false, `new=${actual.income.toFixed(6)} orig=${expected.income.toFixed(6)}`);
      break;
    }
    trials++;
  }
  check(`4-type dataset: ${trials} scenarios identical to brute force (${skipped} skipped)`, ok && trials >= 25);
}

// ═══════════════════════════════════════════════════════════════════════
// G. Wildcard fallback smoke test: 7+ dish types → classic-3 + wildcards.
//    (Deliberately diverges from brute force there, so just verify it runs
//    and produces a valid roster.)
// ═══════════════════════════════════════════════════════════════════════
console.log('\n[G] wildcard fallback smoke test (7 dish types)');
{
  const rng = mulberry32(9090);
  const types = ['Beverages', 'Main Dishes', 'Desserts', 'Snacks', 'Specials', 'Soups', 'Salads'];
  const dishes = [];
  for (let i = 0; i < 14; i++) {
    dishes.push({ name: 'D' + i, type: types[i % 7], ingredients: 'x', priceL1: 2 + rng() * 6, priceL2: 6 + rng() * 8 });
  }
  const characters = MASTER_DATA.characters.map((c, i) => ({ name: 'C' + i, skills: c.skills }));
  const master = { ingredients: MASTER_DATA.ingredients, dishes, characters };
  const us = { dishes: {}, characters: {} };
  dishes.forEach(d => us.dishes[d.name] = { owned: true, level: 2 });
  characters.forEach(c => us.characters[c.name] = { owned: true, level: 5 });

  let ok = true;
  for (const cafes of [3, 5]) {
    const res = runOptimizer(master, us, { cafesOwned: cafes, trendCategory: '', trendBonus: 0, popularityBonus: 0, hotoriCatDecor: false });
    if (res.error || res.dishes.length !== cafes || !(res.income > 0)) {
      ok = false;
      check(`cafes=${cafes}`, false, res.error || `dishes=${res.dishes.length} income=${res.income}`);
      break;
    }
  }
  check('7-type dataset runs in wildcard mode with valid rosters', ok);
}

// ═══════════════════════════════════════════════════════════════════════
// D. Worker protocol smoke test
// ═══════════════════════════════════════════════════════════════════════
console.log('\n[D] worker message protocol');
{
  const msgs = [];
  global.self = { postMessage: m => msgs.push(m) };
  delete require.cache[require.resolve('./worker.js')];
  require('./worker.js');
  const userState = { dishes: {}, characters: {} };
  MASTER_DATA.dishes.forEach(d => userState.dishes[d.name] = { owned: true, level: 2 });
  MASTER_DATA.characters.forEach(c => userState.characters[c.name] = { owned: true, level: 5 });

  global.self.onmessage({ data: { masterData: MASTER_DATA, userState, settings: { cafesOwned: 5, trendCategory: 'Beverages', trendBonus: 1.5, popularityBonus: 0.2, hotoriCatDecor: true } } });
  const types = msgs.map(m => m.type);
  const hasProgress = types.includes('progress');
  const done = msgs.find(m => m.type === 'done');
  const payload = done && done.payload;
  const okFields = payload && payload.income > 0 && Array.isArray(payload.dishes) && payload.dishes.length === 5
    && Array.isArray(payload.log) && typeof payload.traffic === 'number'
    && typeof payload.priceBuff === 'number' && typeof payload.priceMultiplier === 'number'
    && typeof payload.incomeActual === 'number';
  check(`progress events emitted (${msgs.filter(m => m.type === 'progress').length})`, hasProgress);
  check('done payload complete (5 dishes, stats, log)', !!okFields);
  delete global.self;
}

// ═══════════════════════════════════════════════════════════════════════
// E. Benchmarks
// ═══════════════════════════════════════════════════════════════════════
console.log('\n[E] benchmarks');
{
  const allOwned = { dishes: {}, characters: {} };
  MASTER_DATA.dishes.forEach(d => allOwned.dishes[d.name] = { owned: true, level: 2 });
  MASTER_DATA.characters.forEach(c => allOwned.characters[c.name] = { owned: true, level: 5 });

  const scenarios = [
    { label: 'all owned · 5 cafes', settings: { cafesOwned: 5, trendCategory: 'Beverages', trendBonus: 2, popularityBonus: 0.2, hotoriCatDecor: true } },
    { label: 'all owned · 10 cafes', settings: { cafesOwned: 10, trendCategory: '', trendBonus: 0, popularityBonus: 0, hotoriCatDecor: false } }
  ];

  for (const sc of scenarios) {
    const t0 = process.hrtime.bigint();
    const newRes = runOptimizer(MASTER_DATA, allOwned, sc.settings);
    const t1 = process.hrtime.bigint();
    const newMs = Number(t1 - t0) / 1e6;

    let origMs = null, origIncome = null;
    const dc = combos(18, sc.settings.cafesOwned);
    const cc = combos(14, Math.min(14, sc.settings.cafesOwned * 2));
    if (dc * cc <= 30e6) {
      const t2 = process.hrtime.bigint();
      const origRes = originalBruteForce(MASTER_DATA, allOwned, sc.settings);
      const t3 = process.hrtime.bigint();
      origMs = Number(t3 - t2) / 1e6;
      origIncome = origRes.income;
    }

    console.log(`  ${sc.label}: new=${newMs.toFixed(1)}ms  income=${newRes.income.toFixed(2)}` +
      (origMs !== null ? `   original=${origMs.toFixed(0)}ms  income=${origIncome.toFixed(2)}` : '   (original infeasible)'));
  }

  // Synthetic stress tests: 40 dishes + 30 chars at 10 cafes.
  // Variant A is multiplier-heavy (exercises the bounded fallback path);
  // variant B uses few multiplier chars and the 3 classic types (the real
  // game's shape) so the exact path applies.
  const rng = mulberry32(777);
  const skillTypes = ['Traffic_Flat', 'Price_Flat', 'Traffic_Multiply', 'Price_Multiply'];
  const tags = ['None', 'None', 'Any', 'Beverages', 'Main Dishes', 'Desserts'];
  const makeDishes = (types) => {
    const ds = [];
    for (let i = 0; i < 40; i++) {
      ds.push({
        name: 'Dish ' + i,
        type: types[i % types.length],
        ingredients: 'x',
        priceL1: 2 + rng() * 12,
        priceL2: 8 + rng() * 14
      });
    }
    return ds;
  };
  const makeChars = (n, multProb) => {
    const chars = [];
    for (let i = 0; i < n; i++) {
      const skills = [];
      const nSk = 1 + Math.floor(rng() * 3);
      for (let j = 0; j < nSk; j++) {
        const isMult = rng() < multProb;
        const t = isMult
          ? (rng() < 0.5 ? 'Traffic_Multiply' : 'Price_Multiply')
          : (rng() < 0.5 ? 'Traffic_Flat' : 'Price_Flat');
        skills.push({
          level: 1 + Math.floor(rng() * 5),
          val: isMult ? 0.005 + rng() * 0.03 : t.includes('Traffic') ? 5 + rng() * 25 : 0.05 + rng() * 0.4,
          req: rng() < 0.4 ? 1 + Math.floor(rng() * 4) : 0,
          type: t,
          tag: isMult ? tags[2 + Math.floor(rng() * 4)] : (rng() < 0.3 ? tags[2 + Math.floor(rng() * 4)] : tags[Math.floor(rng() * 2)])
        });
      }
      chars.push({ name: 'Char ' + i, skills });
    }
    return chars;
  };
  const synMaster = (dishes, chars) => ({ ingredients: MASTER_DATA.ingredients, dishes, characters: chars });

  // A: multiplier-heavy, 5 dish types (fallback path)
  const advDishes = makeDishes(['Beverages', 'Main Dishes', 'Desserts', 'Specials', 'Snacks']);
  const advChars = makeChars(30, 0.7);
  const advUser = { dishes: {}, characters: {} };
  advDishes.forEach(d => advUser.dishes[d.name] = { owned: true, level: 2 });
  advChars.forEach(c => advUser.characters[c.name] = { owned: true, level: 5 });
  const t0 = process.hrtime.bigint();
  const advRes = runOptimizer(synMaster(advDishes, advChars), advUser, { cafesOwned: 10, trendCategory: '', trendBonus: 0, popularityBonus: 0, hotoriCatDecor: false });
  const t1 = process.hrtime.bigint();
  console.log(`  SYNTHETIC(adversarial) 40 dishes/5 types + 30 chars(mult-heavy) · 10 cafes: new=${(Number(t1 - t0) / 1e6).toFixed(1)}ms  income=${advRes.income.toFixed(2)}  approximate=${!!advRes.approximate}`);
  check('adversarial pool finishes fast and flags approximate', Number(t1 - t0) < 5e9 && advRes.approximate === true);

  // B: realistic — 3 classic types, few multiplier chars (exact path)
  const realDishes = makeDishes(['Beverages', 'Main Dishes', 'Desserts']);
  const realChars = makeChars(30, 0.10);
  const realUser = { dishes: {}, characters: {} };
  realDishes.forEach(d => realUser.dishes[d.name] = { owned: true, level: 2 });
  realChars.forEach(c => realUser.characters[c.name] = { owned: true, level: 5 });
  const t2 = process.hrtime.bigint();
  const realRes = runOptimizer(synMaster(realDishes, realChars), realUser, { cafesOwned: 10, trendCategory: '', trendBonus: 0, popularityBonus: 0, hotoriCatDecor: false });
  const t3 = process.hrtime.bigint();
  console.log(`  SYNTHETIC(realistic) 40 dishes/3 types + 30 chars · 10 cafes:      new=${(Number(t3 - t2) / 1e6).toFixed(1)}ms  income=${realRes.income.toFixed(2)}  approximate=${!!realRes.approximate}`);
  check('realistic pool uses the exact path (no approximate flag)', realRes.approximate === undefined && Number(t3 - t2) < 5e9);
}

// ═══════════════════════════════════════════════════════════════════════
console.log(failures === 0 ? '\nALL TESTS PASSED ✓' : `\n${failures} FAILURE(S) ✗`);
process.exit(failures === 0 ? 0 : 1);
