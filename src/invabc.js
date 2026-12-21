'use strict';
// Maintenance › Inventory: ABC analysis of the spare parts, with their criticality.
//
// Each part's use over the last months (the "used" stock changes, by the day they happened) times its unit price is its
// spend. Sorted by spend, the parts making up the first a% of it are A, up to b% are B, the rest C (the cut-offs are
// adjustable: Maintenance › Inventory › ABC). A part with no price yet is classed by how many were used instead, among
// the others without a price (basis 'use'), so the analysis is useful before every price is in. A part not used at all
// in the period is C. Criticality is set per part: V vital (a machine stops without it), E essential, D desirable.
//
//   classify(parts, used, cfg) -> { items: Map(id -> { abc, basis, used, value, share, cum }), summary }
//   used: [{ part_id, n, day }] (n: units taken out, day: YYYY-MM-DD)

const ABC_DEFAULT = { a: 80, b: 95, months: 12 };
const CRIT = { V: 'Vital', E: 'Essential', D: 'Desirable' };

// the settings, kept in range: 50 <= a < b <= 99, 1 to 36 months
function abcConfig(raw) {
  const v = raw && typeof raw === 'object' ? raw : {};
  const num = (x, d) => (Number.isFinite(Number(x)) && x !== '' && x !== null ? Number(x) : d);
  const a = Math.round(Math.min(98, Math.max(50, num(v.a, ABC_DEFAULT.a))));
  const b = Math.round(Math.min(99, Math.max(a + 1, num(v.b, ABC_DEFAULT.b))));
  const months = Math.round(Math.min(36, Math.max(1, num(v.months, ABC_DEFAULT.months))));
  return { a, b, months };
}

// the first day of the period: today less the months (YYYY-MM-DD)
function periodStart(months, now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, now.getUTCDate()));
  return d.toISOString().slice(0, 10);
}

// A / B / C over a list of [id, amount] (amount > 0), biggest first: a part is in the class where its spend begins
// (the one that crosses 80% is still A: it's what takes the total there)
function cut(list, cfg) {
  const total = list.reduce((t, [, v]) => t + v, 0); const out = new Map(); let before = 0;
  for (const [id, v] of [...list].sort((x, y) => y[1] - x[1] || x[0] - y[0])) {
    const startPct = total ? (before / total) * 100 : 100; before += v;
    out.set(id, { abc: startPct < cfg.a ? 'A' : startPct < cfg.b ? 'B' : 'C', share: total ? v / total : 0, cum: total ? before / total : 0 });
  }
  return out;
}

function classify(parts, used, rawCfg, now = new Date()) {
  const cfg = abcConfig(rawCfg); const from = periodStart(cfg.months, now);
  const n = new Map(); for (const u of used) if (u.day >= from) n.set(u.part_id, (n.get(u.part_id) || 0) + Math.abs(Number(u.n) || 0));
  const priced = []; const unpriced = [];
  for (const p of parts) {
    const k = n.get(p.id) || 0; if (!k) continue;
    if (p.unit_cost !== null && p.unit_cost !== undefined && p.unit_cost > 0) priced.push([p.id, k * p.unit_cost]); else unpriced.push([p.id, k]);
  }
  const byValue = cut(priced, cfg); const byUse = cut(unpriced, cfg);
  const items = new Map();
  for (const p of parts) {
    const k = n.get(p.id) || 0; const hasPrice = p.unit_cost !== null && p.unit_cost !== undefined;
    const c = byValue.get(p.id) || byUse.get(p.id);
    items.set(p.id, { abc: c ? c.abc : 'C', basis: !k ? 'none' : byValue.has(p.id) ? 'value' : 'use', used: k,
      value: hasPrice ? Math.round(k * p.unit_cost * 100) / 100 : null, stock_value: hasPrice ? Math.round(p.quantity * p.unit_cost * 100) / 100 : null,
      share: c ? Math.round(c.share * 10000) / 10000 : 0, cum: c ? Math.round(c.cum * 10000) / 10000 : 0 });
  }
  // the grid: class × criticality (- for none set), the spend per class, and what's still to do
  const grid = {}; for (const a of ['A', 'B', 'C']) { grid[a] = { V: 0, E: 0, D: 0, '-': 0 }; }
  const classes = { A: { parts: 0, value: 0 }, B: { parts: 0, value: 0 }, C: { parts: 0, value: 0 } };
  let noPrice = 0; let noCrit = 0; let stockValue = 0; const dead = [];
  for (const p of parts) {
    const x = items.get(p.id); grid[x.abc][CRIT[p.criticality] ? p.criticality : '-']++;
    classes[x.abc].parts++; classes[x.abc].value += x.value || 0;
    if (p.unit_cost === null || p.unit_cost === undefined) noPrice++;
    if (!CRIT[p.criticality]) noCrit++;
    stockValue += x.stock_value || 0;
    if (!x.used && p.quantity > 0) dead.push({ id: p.id, urn: p.urn, name: p.name, quantity: p.quantity, stock_value: x.stock_value, criticality: p.criticality || null });
  }
  for (const c of Object.values(classes)) c.value = Math.round(c.value * 100) / 100;
  dead.sort((x, y) => (y.stock_value || 0) - (x.stock_value || 0) || y.quantity - x.quantity);
  // the Pareto curve: each used part in order of what it counts by (spend where priced, then use for the rest)
  const curve = [...byValue].sort((x, y) => x[1].cum - y[1].cum).map(([id, c]) => ({ id, abc: c.abc, share: c.share, cum: c.cum }));
  return { items, summary: { cfg, from, grid, classes, no_price: noPrice, no_crit: noCrit, priced: parts.length - noPrice, used_priced: priced.length, used_unpriced: unpriced.length,
    stock_value: Math.round(stockValue * 100) / 100, dead, dead_value: Math.round(dead.reduce((t, d) => t + (d.stock_value || 0), 0) * 100) / 100, curve } };
}

module.exports = { classify, abcConfig, periodStart, CRIT, ABC_DEFAULT };
