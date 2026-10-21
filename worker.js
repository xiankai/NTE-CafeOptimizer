/**
 * Cafe by Origen — Optimizer Web Worker
 *
 * Replaces the original brute-force engine (which enumerated every dish
 * combination × every character combination) with an EXACT search that
 * runs in a fraction of the time and never blocks the UI thread.
 *
 * Exactness argument
 * ------------------
 * Income = (Σ dishBasePrice + nDishes·PF) · (1+PM) · (2400+TF) · (1+TM) / 100
 *
 * 1. DISH SIDE — a menu only affects (a) its per-type counts (which
 *    character skills activate) and (b) the sum of its base prices.  For a
 *    fixed count pattern, every menu has the same counts, and the score is
 *    monotonically increasing in the price sum, so the best menu of a given
 *    pattern is simply the highest-priced dishes of each matching type.
 *    Instead of enumerating C(n,k) menus we enumerate the ≤ few-hundred
 *    feasible patterns and pick the top dishes per type (sorted once).
 *
 * 2. CHARACTER SIDE — for a fixed pattern each character collapses to a
 *    (TF, PF, PM, TM) buff vector.  Characters with PM/TM buffs (multipliers)
 *    are few, so we enumerate every subset of them (with exact dominance
 *    pruning); the remaining slots are filled by flat-only characters, which
 *    is solved exactly with a small knapsack-style DP (for each team size and
 *    price-flat sum, the max traffic-flat sum).
 *
 * The result is provably the same optimum as the exhaustive brute force for
 * the game's dish types. The type index is derived from the data at runtime,
 * so any number of dish types up to MAX_TAGGED_TYPES is handled exactly;
 * beyond that, extra types are treated as tag-less wildcards.
 */

'use strict';

// ── Constants ──────────────────────────────────────────────────────────
// Classic game dish types. These are auto-extended from the data at runtime
// (see runOptimizer), so any future type is handled exactly; this constant is
// only the fallback for absurd datasets with more than MAX_TAGGED_TYPES types.
const TYPE_INDEX = { 'Beverages': 0, 'Main Dishes': 1, 'Desserts': 2 };
const MAX_TAGGED_TYPES = 6;   // exact per-type handling up to this many types
const BASE_TRAFFIC = 2400;
const PF_SCALE   = 10000;             // integer key scale for price-flat sums

// ── Income formula (identical to the original engine) ──────────────────
function computeIncome(basePriceSum, nDishes, TF, PF, PM, TM) {
  const traffic  = (BASE_TRAFFIC + TF) * (1 + TM);
  const dishMult = (basePriceSum + nDishes * PF) * (1 + PM);
  return dishMult * traffic / 100;
}

// ── Character profiles: aggregate each character's activated skills ────
// Returns [{ name, TF, PF, PM, TM, owned, details }] — all buffs ≥ 0.
// `counts` holds the per-type dish counts (length = typeMap.size); `typeMap`
// maps dish-type strings to positions in `counts`. `details` records every
// activated skill (level, value, req, type, tag, matched count) so the UI can
// explain exactly why each buff is active.
function buildCharProfiles(chars, counts, typeMap) {
  const maxTag = Math.max.apply(null, counts);
  const out = new Array(chars.length);
  for (let ci = 0; ci < chars.length; ci++) {
    const skills = chars[ci].skills;
    let TF = 0, PF = 0, PM = 0, TM = 0;
    const details = [];
    for (let si = 0; si < skills.length; si++) {
      const s = skills[si];
      let tc;
      if (s.tag === 'None') tc = s.req;                 // always active
      else if (s.tag === 'Any') tc = maxTag;
      else {
        const idx = typeMap.get(s.tag);
        tc = idx !== undefined ? (counts[idx] || 0) : 0;
      }
      if (tc < s.req) continue;
      switch (s.type) {
        case 'Traffic_Flat':     TF += s.val; break;
        case 'Price_Flat':       PF += s.val; break;
        case 'Traffic_Multiply': TM += s.val; break;
        case 'Price_Multiply':   PM += s.val; break;
      }
      details.push({ level: s.level || 1, val: s.val, req: s.req || 0, type: s.type, tag: s.tag || 'None', count: tc });
    }
    out[ci] = { name: chars[ci].name, TF, PF, PM, TM, owned: !!chars[ci].owned, details };
  }
  return out;
}

// ── Flat-only selection: exact knapsack-style DP ───────────────────────
// Choose ≤ r flat characters maximizing (A + nDishes·PF)·(C + TF).
// Returns { value, TF, PF, indices } or null when no flats can be added.
function flatSearch(profiles, flatIdxs, r, A, C, nDishes) {
  const nf = flatIdxs.length;
  if (nf === 0 || r === 0) return null;

  // dp[s] = Map< pfKey(int) → { tf, parent, ci } >  (max TF for that PF sum).
  // `parent` is a REFERENCE to the entry object this one extends — entries are
  // never mutated, so reconstruction chains can never be invalidated by a
  // later replacement of the same (s, pfKey) slot.
  const dp = new Array(r + 1);
  for (let s = 0; s <= r; s++) dp[s] = new Map();
  dp[0].set(0, { tf: 0, parent: null, ci: -1 });

  for (let ci = 0; ci < nf; ci++) {
    const p = profiles[flatIdxs[ci]];
    const addPF = Math.round(p.PF * PF_SCALE);
    if (addPF === 0 && p.TF === 0) continue;            // empty char never helps
    const maxS = Math.min(ci + 1, r);
    for (let s = maxS; s >= 1; s--) {
      const prev = dp[s - 1];
      if (prev.size === 0) continue;
      const cur = dp[s];
      for (const [key, val] of prev) {
        const nk  = key + addPF;
        const ntf = val.tf + p.TF;
        const ex  = cur.get(nk);
        if (!ex || ntf > ex.tf) cur.set(nk, { tf: ntf, parent: val, ci });
      }
      // Keep only Pareto-optimal (pf, tf) states: entries whose pf is no
      // larger and tf is no smaller than another entry's can never win.
      prunePareto(cur);
    }
  }

  let bestValue = -1, bestS = -1, bestKey = 0, bestEntry = null;
  for (let s = 1; s <= r; s++) {
    for (const [key, val] of dp[s]) {
      const value = (A + nDishes * key / PF_SCALE) * (C + val.tf);
      if (value > bestValue) { bestValue = value; bestS = s; bestKey = key; bestEntry = val; }
    }
  }
  if (bestS < 0) return null;

  // Reconstruct the chosen flat indices by walking parent references
  const indices = [];
  let TF = 0, PF = 0;
  let entry = bestEntry;
  while (entry && entry.ci >= 0) {
    indices.push(flatIdxs[entry.ci]);
    const p = profiles[flatIdxs[entry.ci]];
    TF += p.TF; PF += p.PF;
    entry = entry.parent;
  }
  return { value: bestValue, TF, PF, indices };
}

// Drop dominated (pf, tf) entries. The flat objective (A + k·PF)·(C + TF)
// increases in BOTH variables, so an entry only dominates another when it has
// more of both. Iterate pf descending and keep points whose TF strictly
// exceeds every larger-PF point's TF.
function prunePareto(map) {
  if (map.size <= 1) return;
  const keys = Array.from(map.keys()).sort((a, b) => b - a); // pf descending
  let maxTF = -Infinity;
  for (let i = 0; i < keys.length; i++) {
    const v = map.get(keys[i]);
    if (v.tf <= maxTF) map.delete(keys[i]);
    else maxTF = v.tf;
  }
}

// ── Exact best-team search ─────────────────────────────────────────────
// Multiplier characters (PM>0 or TM>0) are enumerated as subsets; the
// remaining slots are filled with flat characters via flatSearch DP.
// Returns { TF, PF, PM, TM, indices, income, approximate? }.
function findBestTeam(profiles, take, S, nDishes, hotori) {
  const n = profiles.length;
  const baseTM = hotori ? 0.01 : 0;
  if (n === 0 || take === 0) {
    return { TF: 0, PF: 0, PM: 0, TM: baseTM, indices: [], income: computeIncome(S, nDishes, 0, 0, 0, baseTM) };
  }
  const m = Math.min(n, take);

  const multIdxs = [], flatIdxs = [];
  for (let i = 0; i < n; i++) {
    const p = profiles[i];
    if (p.PM > 0 || p.TM > 0) multIdxs.push(i); else flatIdxs.push(i);
  }

  const numM = multIdxs.length;
  const nf = flatIdxs.length;
  const numMasks = 1 << numM;

  // Cost gate: the exact path enumerates multiplier subsets × flat DP.
  // Real rosters (a handful of multiplier chars) are far under this; huge
  // pools fall back to a bounded greedy + local-search (approximate) search
  // so the optimizer always finishes quickly.
  if (numM > 12 || numMasks * Math.max(1, nf) * (Math.min(m, nf) + 1) * 32 > 4000000) {
    return greedyTeamSearch(profiles, m, S, nDishes, baseTM);
  }

  let best = null;

  // Pareto set of multiplier masks: an entry with fewer-or-equal slots and
  // greater-or-equal buffs in every dimension dominates any mask it covers,
  // so dominated masks never need their flat DP run (exact pruning).
  const pareto = [];

  outer:
  for (let mask = 0; mask < numMasks; mask++) {
    let cnt = 0;
    for (let x = mask; x; x &= x - 1) cnt++;
    if (cnt > m) continue;

    let TFM = 0, PFM = 0, PM = 0, TM = baseTM;
    for (let j = 0; j < numM; j++) {
      if (mask & (1 << j)) {
        const p = profiles[multIdxs[j]];
        TFM += p.TF; PFM += p.PF; PM += p.PM; TM += p.TM;
      }
    }

    // Skip if an existing pareto mask is at least as good in every dimension
    for (let p = 0; p < pareto.length; p++) {
      const q = pareto[p];
      if (q.cnt <= cnt && q.PFM >= PFM && q.TFM >= TFM && q.PM >= PM && q.TM >= TM) continue outer;
    }

    const A = S + nDishes * PFM;         // (S + k·PF) with multiplier chars fixed
    const C = BASE_TRAFFIC + TFM;        // (2400 + TF) with multiplier chars fixed
    const flat = flatSearch(profiles, flatIdxs, m - cnt, A, C, nDishes);
    const base = flat ? flat.value : A * C;
    const income = base * (1 + PM) * (1 + TM) / 100;

    if (!best || income > best.income) {
      const indices = [];
      for (let j = 0; j < numM; j++) if (mask & (1 << j)) indices.push(multIdxs[j]);
      if (flat) for (const fi of flat.indices) indices.push(fi);
      best = {
        TF: TFM + (flat ? flat.TF : 0),
        PF: PFM + (flat ? flat.PF : 0),
        PM, TM, indices, income
      };
    }

    // Add to the pareto set, dropping entries this mask dominates
    for (let p = pareto.length - 1; p >= 0; p--) {
      const q = pareto[p];
      if (cnt <= q.cnt && PFM >= q.PFM && TFM >= q.TFM && PM >= q.PM && TM >= q.TM) pareto.splice(p, 1);
    }
    pareto.push({ cnt, PFM, TFM, PM, TM });
  }
  return best;
}

// ── Bounded fallback: greedy construction + swap local search ──────────
// Used only for pathologically large character pools. Fast, deterministic,
// near-optimal; flagged `approximate` so the UI can disclose it.
function greedyTeamSearch(profiles, m, S, nDishes, baseTM) {
  const n = profiles.length;
  const inTeam = new Uint8Array(n);
  let TF = 0, PF = 0, PM = 0, TM = baseTM;
  let size = 0;

  // Greedy add: always pick the character with the best immediate income.
  while (size < m) {
    let bestIdx = -1, bestInc = -1;
    for (let i = 0; i < n; i++) {
      if (inTeam[i]) continue;
      const p = profiles[i];
      const inc = computeIncome(S, nDishes, TF + p.TF, PF + p.PF, PM + p.PM, TM + p.TM);
      if (inc > bestInc) { bestInc = inc; bestIdx = i; }
    }
    if (bestIdx < 0) break;
    const p = profiles[bestIdx];
    inTeam[bestIdx] = 1;
    TF += p.TF; PF += p.PF; PM += p.PM; TM += p.TM;
    size++;
  }

  // Local search: single-character swaps until no improvement.
  let improved = true;
  let iters = 0;
  const maxIters = 4000;
  while (improved && iters < maxIters) {
    improved = false;
    for (let o = 0; o < n; o++) {
      if (!inTeam[o]) continue;
      const po = profiles[o];
      for (let a = 0; a < n; a++) {
        if (inTeam[a]) continue;
        const pa = profiles[a];
        const next = computeIncome(S, nDishes, TF - po.TF + pa.TF, PF - po.PF + pa.PF, PM - po.PM + pa.PM, TM - po.TM + pa.TM);
        if (next > computeIncome(S, nDishes, TF, PF, PM, TM) + 1e-12) {
          inTeam[o] = 0; inTeam[a] = 1;
          TF = TF - po.TF + pa.TF; PF = PF - po.PF + pa.PF; PM = PM - po.PM + pa.PM; TM = TM - po.TM + pa.TM;
          improved = true; iters++;
          break;
        }
      }
      if (improved) break;
    }
  }

  const indices = [];
  for (let i = 0; i < n; i++) if (inTeam[i]) indices.push(i);
  return {
    TF, PF, PM, TM, indices,
    income: computeIncome(S, nDishes, TF, PF, PM, TM),
    approximate: true
  };
}

// ── Fallback: exhaustive combination search (correct for any pool size) ─
function exhaustiveTeamSearch(profiles, m, S, nDishes, baseTM) {
  const n = profiles.length;
  const idx = new Uint8Array(m);
  for (let i = 0; i < m; i++) idx[i] = i;
  let best = null;

  while (true) {
    let TF = 0, PF = 0, PM = 0, TM = baseTM;
    for (let i = 0; i < m; i++) {
      const p = profiles[idx[i]];
      TF += p.TF; PF += p.PF; PM += p.PM; TM += p.TM;
    }
    const income = computeIncome(S, nDishes, TF, PF, PM, TM);
    if (!best || income > best.income) {
      best = { TF, PF, PM, TM, indices: new Uint8Array(idx), income };
    }
    let i = m - 1;
    while (i >= 0 && idx[i] === i + n - m) i--;
    if (i < 0) break;
    idx[i]++;
    for (let j = i + 1; j < m; j++) idx[j] = idx[j - 1] + 1;
  }
  return best;
}

// ── Dish side ──────────────────────────────────────────────────────────
// Buckets dishes by their (already resolved) type index, sorted by base
// price descending, with prefix sums for O(1) top-k price sums. `nB` is the
// total number of buckets (every mapped type, even empty ones, plus the
// wildcard bucket in classic-type fallback mode).
function buildDishBuckets(ownedDishes, nB) {
  const buckets = [];
  for (let b = 0; b < nB; b++) buckets.push([]);
  for (let i = 0; i < ownedDishes.length; i++) {
    buckets[ownedDishes[i].typeIdx].push(ownedDishes[i]);
  }
  const prefix = buckets.map(b => {
    b.sort((x, y) => y.basePrice - x.basePrice);
    const s = new Array(b.length + 1);
    s[0] = 0;
    for (let i = 0; i < b.length; i++) s[i + 1] = s[i] + b[i].basePrice;
    return s;
  });
  return { buckets, prefix };
}

// Enumerate every feasible tag pattern: counts per counted type summing to
// at most k, plus (when a wildcard bucket exists, e.g. unknown types in the
// classic-type fallback) whatever fills the remaining slots from it. Returns
// { counts, others, S } with S the maximum price sum for that pattern.
function enumeratePatterns(buckets, prefix, k, nCounted) {
  const L = buckets.map(b => b.length);
  const hasWildcard = buckets.length > nCounted;
  const wildL = hasWildcard ? L[buckets.length - 1] : 0;
  const patterns = [];
  const counts = new Array(nCounted);

  const rec = (t, remaining, sumSoFar) => {
    if (t === nCounted) {
      if (hasWildcard) {
        if (remaining <= wildL) {
          patterns.push({ counts: counts.slice(), others: remaining, S: sumSoFar + prefix[buckets.length - 1][remaining] });
        }
      } else if (remaining === 0) {
        patterns.push({ counts: counts.slice(), others: 0, S: sumSoFar });
      }
      return;
    }
    const maxC = Math.min(remaining, L[t]);
    for (let c = 0; c <= maxC; c++) {
      counts[t] = c;
      rec(t + 1, remaining - c, sumSoFar + prefix[t][c]);
    }
  };
  rec(0, k, 0);
  return patterns;
}

function buildDishSet(buckets, pat) {
  let dishes = [];
  for (let t = 0; t < pat.counts.length; t++) {
    dishes = dishes.concat(buckets[t].slice(0, pat.counts[t]));
  }
  if (pat.others > 0) dishes = dishes.concat(buckets[buckets.length - 1].slice(0, pat.others));
  return dishes;
}

// ── Buff log (display only) ────────────────────────────────────────────
// Each entry groups every character that provides the SAME aggregated buff
// vector (TF/PF/PM/TM): team members first (in team order), then any other
// character from `allProfiles` that can give the same buff. `details` breaks
// the buff down per activated skill of the first character in the group.
function buffKey(p) { return p.TF + '|' + p.PF + '|' + p.PM + '|' + p.TM; }

function fmtBuffVal(type, val) {
  if (type === 'Traffic_Flat' || type === 'Price_Flat') return String(val);
  return parseFloat((val * 100).toFixed(1));   // multiplier → percent
}

function buffReason(d) {
  if (d.tag === 'None') return 'always active';
  const needs = d.req > 1 && d.count > d.req ? ` (needs ${d.req})` : '';
  if (d.tag === 'Any') return `because of ${d.count} dish${d.count === 1 ? '' : 'es'} total${needs}`;
  return `because of ${d.count} ${d.tag}${needs}`;
}

function detailLines(p) {
  return (p.details || []).map(d => {
    const unit = (d.type === 'Traffic_Flat' || d.type === 'Price_Flat') ? '' : '%';
    return { text: `L${d.level} · ${d.type} +${fmtBuffVal(d.type, d.val)}${unit} · ${buffReason(d)}` };
  });
}

function buildBuffLog(profiles, indices, hotori, allProfiles) {
  const groups = new Map();
  const listed = new Set();
  const pushName = (g, name, owned, inTeam) => {
    if (listed.has(name)) return;
    listed.add(name);
    g.names.push({ name, owned: !!owned, inTeam: !!inTeam });
  };

  if (indices) {
    for (let si = 0; si < indices.length; si++) {
      const p = profiles[indices[si]];
      const key = buffKey(p);
      let g = groups.get(key);
      if (!g) {
        g = { tf: p.TF, pf: p.PF, pm: p.PM, tm: p.TM, names: [], details: [] };
        groups.set(key, g);
      }
      pushName(g, p.name, p.owned, true);
      if (!g.details.length) g.details = detailLines(p);
    }
  }

  // Same-buff alternatives: any character (owned or not, at their set level)
  // whose active buff vector matches a group exactly.
  if (allProfiles) {
    for (let i = 0; i < allProfiles.length; i++) {
      const p = allProfiles[i];
      if (!p.details || p.details.length === 0) continue;
      const g = groups.get(buffKey(p));
      if (g) pushName(g, p.name, p.owned, false);
    }
  }

  const log = [];
  for (const g of groups.values()) {
    if (!g.names.length) continue;
    const parts = [];
    if (g.tf > 0) parts.push(`+${g.tf.toFixed(2)} Traffic`);
    if (g.pf > 0) parts.push(`+${g.pf.toFixed(2)} Price`);
    if (g.tm > 0) parts.push(`+${(g.tm * 100).toFixed(1)}% Traffic`);
    if (g.pm > 0) parts.push(`+${(g.pm * 100).toFixed(1)}% Price`);
    if (parts.length) log.push({ names: g.names, buffs: parts.join(' & '), details: g.details });
  }
  if (hotori) log.push({
    decor: true,
    names: [{ name: 'Hotori Cat Decor', owned: true, inTeam: true }],
    buffs: '+1.0% Traffic',
    details: [{ text: 'Decor · +1% Traffic · always active' }]
  });
  return log;
}

// ── Core optimizer ─────────────────────────────────────────────────────
function runOptimizer(masterData, userState, settings, onProgress) {
  const report = onProgress || (() => {});
  const { cafesOwned, trendCategory, trendBonus, popularityBonus, hotoriCatDecor } = settings;
  const k = Math.max(1, Math.floor(cafesOwned) || 1);
  const maxChars = k * 2;
  const trendMatch = (trendCategory || '').toLowerCase();

  report({ cur: 2, total: 100, label: 'Preparing…' });

  // Trending ingredient set (category → ingredient names)
  const trendingSubItems = trendMatch
    ? new Set(
        masterData.ingredients
          .filter(r => (r.category || '').toLowerCase() === trendMatch)
          .map(r => r.name.toLowerCase())
      )
    : new Set();

  // ── Owned dishes ───────────────────────────────────────────────────
  // Derive the type index from the data itself so any future dish type is
  // handled exactly (per-type counts, tags, 'Any' max). For absurd datasets
  // with more than MAX_TAGGED_TYPES types, fall back to the 3 classic types
  // and treat everything else as tag-less wildcards.
  let typeMap = new Map();
  for (let di = 0; di < masterData.dishes.length; di++) {
    const t = masterData.dishes[di].type;
    if (!typeMap.has(t)) typeMap.set(t, typeMap.size);
  }
  let wildcard = false;
  if (typeMap.size > MAX_TAGGED_TYPES) {
    typeMap = new Map(Object.entries(TYPE_INDEX));
    wildcard = true;
  }

  const ownedDishes = [];
  for (let di = 0; di < masterData.dishes.length; di++) {
    const d = masterData.dishes[di];
    const us = userState.dishes[d.name];
    if (!us || !us.owned) continue;

    const lvl = us.level || 1;
    const base = lvl === 2 ? d.priceL2 : d.priceL1;
    const ings = d.ingredients.toLowerCase();
    const typeMatch = trendMatch && d.type.toLowerCase().includes(trendMatch);

    let subMatch = false;
    if (trendingSubItems.size > 0) {
      for (const sub of trendingSubItems) {
        if (ings.includes(sub)) { subMatch = true; break; }
      }
    }
    const isTrending = typeMatch || (trendMatch && (ings.includes(trendMatch) || subMatch));

    let typeIdx = typeMap.get(d.type);
    if (typeIdx === undefined) typeIdx = typeMap.size; // wildcard bucket

    ownedDishes.push({
      name: d.name,
      type: d.type,
      typeIdx,
      basePrice: base + (isTrending ? trendBonus : 0),
      isTrending
    });
  }

  if (ownedDishes.length === 0) {
    return { error: 'No owned dishes. Go to the Dishes tab and mark some as owned.' };
  }
  if (ownedDishes.length < k) {
    return { error: `Need at least ${k} owned dishes for ${k} cafe(s). You have ${ownedDishes.length}.` };
  }

  // ── Characters ─────────────────────────────────────────────────────
  // Resolve EVERY master character at the user's set level (owned or not) —
  // unowned ones are still scanned later so the UI can list same-buff
  // alternatives for each chosen buff.
  const resolvedChars = [];
  for (let ci = 0; ci < masterData.characters.length; ci++) {
    const c = masterData.characters[ci];
    const us = userState.characters[c.name] || { owned: false, level: 1 };
    const charLvl = us.level || 1;
    const skills = [];
    const rawSkills = c.skills || [];
    for (let si = 0; si < rawSkills.length; si++) {
      const s = rawSkills[si];
      if (charLvl >= s.level && s.val > 0) {
        skills.push({ level: s.level, val: s.val, req: s.req || 0, type: s.type, tag: s.tag || 'None' });
      }
    }
    resolvedChars.push({ name: c.name, skills, owned: !!us.owned });
  }
  const ownedChars = [];
  for (const c of resolvedChars) if (c.owned && c.skills.length) ownedChars.push(c);
  const take = Math.min(ownedChars.length, maxChars);

  // ── Dish side: exact reduction to best-price set per tag pattern ───
  report({ cur: 10, total: 100, label: 'Grouping dishes by tag pattern…' });
  const { buckets, prefix } = buildDishBuckets(ownedDishes, typeMap.size + (wildcard ? 1 : 0));
  const patterns = enumeratePatterns(buckets, prefix, k, typeMap.size);
  if (patterns.length === 0) {
    return { error: `Cannot fill ${k} dish slot(s) with the dishes you own.` };
  }

  // ── Per pattern: exact character team search ───────────────────────
  let bestIncome = 0;
  let best = null;
  let approximate = false;
  const P = patterns.length;

  for (let pi = 0; pi < P; pi++) {
    const pat = patterns[pi];
    const profiles = buildCharProfiles(ownedChars, pat.counts, typeMap);
    const team = findBestTeam(profiles, take, pat.S, k, hotoriCatDecor);
    if (team.approximate) approximate = true;

    if (team.income > bestIncome) {
      bestIncome = team.income;
      best = { pat, team };
    }

    if (P > 1 && (pi % 8 === 0 || pi === P - 1)) {
      report({ cur: 20 + Math.round(((pi + 1) / P) * 70), total: 100, label: `Optimizing ${pi + 1}/${P} tag patterns…` });
    }
  }

  if (!best) return { error: 'No valid roster found.' };

  // ── Finalize: exact recompute + buff log ───────────────────────────
  report({ cur: 95, total: 100, label: 'Finalizing…' });

  const dishes = buildDishSet(buckets, best.pat);
  const finalS = dishes.reduce((s, d) => s + d.basePrice, 0);
  const winProfiles = buildCharProfiles(ownedChars, best.pat.counts, typeMap);
  const allProfiles = buildCharProfiles(resolvedChars, best.pat.counts, typeMap);
  const log = buildBuffLog(winProfiles, best.team.indices, hotoriCatDecor, allProfiles);
  const income = computeIncome(finalS, k, best.team.TF, best.team.PF, best.team.PM, best.team.TM);
  const traffic = (BASE_TRAFFIC + best.team.TF) * (1 + best.team.TM);

  report({ cur: 100, total: 100, label: `Done — ${income.toFixed(2)} Fons/hr` });

  return {
    dishes,
    traffic,
    priceBuff: best.team.PF,
    priceMultiplier: 1 + best.team.PM,
    income,
    incomeActual: income * (1 + (popularityBonus || 0)),
    log,
    ...(approximate ? { approximate: true } : {})
  };
}

// ── Worker wiring (only when loaded as a classic worker script) ────────
if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessage = function (e) {
    const { masterData, userState, settings } = e.data || {};
    try {
      const result = runOptimizer(masterData, userState, settings, (ph) => {
        self.postMessage({
          type: 'progress',
          current: ph.cur,
          total: ph.total,
          phase: ph.label,
          detail: ph.detail || ''
        });
      });
      self.postMessage({ type: 'done', payload: result });
    } catch (err) {
      self.postMessage({
        type: 'error',
        payload: (err && err.message ? err.message : String(err)) + '\n' + (err && err.stack || '')
      });
    }
  };
}

// ── Node export (for the test harness) ─────────────────────────────────
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    runOptimizer,
    computeIncome,
    buildCharProfiles,
    findBestTeam,
    exhaustiveTeamSearch,
    greedyTeamSearch,
    buildDishBuckets,
    enumeratePatterns,
    buildDishSet,
    flatSearch,
    TYPE_INDEX,
    MAX_TAGGED_TYPES,
    BASE_TRAFFIC,
    PF_SCALE
  };
}
