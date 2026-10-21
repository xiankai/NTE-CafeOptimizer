# Cafe by Origen — Roster Optimizer

Fork of [Kuro-121/NTE-CafeOptimizer](https://github.com/Kuro-121/NTE-CafeOptimizer) ([original site](https://kuro-121.github.io/NTE-CafeOptimizer/)). This fork lives at https://clockwork-princess.pages.example.com/NTE-CafeOptimizer/ and adds:
- Exact, instant optimizer in a Web Worker, replacing the brute force that hung the page
- Own All / Set All L5 buttons for characters
- Light/dark toggle, exact buff breakdowns, and same-buff alternative suggestions
- Max button for the Popularity Bonus (+2.5%)
- Newer characters: Linko, Akane Rin
- Auto-publish on every push to main

A web-based optimizer for Cafe by Origen. Finds the best dish menu and character team to maximize Fons/hr income.

## Features
- Full optimizer engine (Traffic Flat/Multiply, Price Flat/Multiply)
- **Exact, instant search** — provably finds the same optimum as the old brute force, but runs in a **Web Worker** so the page never freezes:
  - Dish menus are reduced to the highest-priced set per tag-count pattern (no `C(n,k)` enumeration)
  - Character teams are solved exactly via multiplier-subset enumeration + a knapsack DP
  - Live progress bar; pathological pools degrade to a flagged fast near-optimal search
- Trend bonuses applied automatically
- Manage dishes, characters, ingredients via UI
- Data persists in browser (localStorage)
- Default data loaded from `data.js` on first visit

## Development
- `test_optimizer.cjs` verifies the engine matches the original brute force on random rosters: `node test_optimizer.cjs`

## Skill Format

Each character skill has:
- **Level** — minimum character level to unlock
- **Value** — the buff amount
- **Req** — how many matching menu tags are needed to activate
- **Type** — `Price_Flat`, `Traffic_Flat`, `Price_Multiply`, `Traffic_Multiply`
- **Tag** — which dish type to count (`None`, `Any`, or a specific type like `Beverages`)

## How Multipliers Work

- `Traffic_Multiply` is applied **after** all flat traffic buffs
- `Price_Multiply` multiplies the **final dish price** (base + all flat buffs) by a percentage
- Both multipliers scale with the number of matching menu tags
