// Historical analysis by crop type. Pure calculations: no network, no DOM.
// Every finding states what was measured. None of them states a cause.
import { DAY, MES, T, seasonOf, seasonStart, seasonLabel, inWindow, pct, fdate, nf, historyBand } from './analysis.js';

// w = default vigour window (southern hemisphere months, 0 = January).
export const TYPES = {
  vina: { name: 'Viña', w: [11, 2] },
  caduco: { name: 'Frutal caduco', w: [11, 1] },
  persistente: { name: 'Frutal persistente', w: [11, 2] },
  anual: { name: 'Cultivo anual', w: [11, 2] },
};
const GUESS = [
  ['anual', /ma[ií]z|trigo|avena|cebada|arroz|tomate|papa|poroto|raps|hortaliza|cereal|semillero|pradera|alfalfa/i],
  ['persistente', /naranj|lim[oó]n|mandarin|c[ií]tric|palt|oliv|pomelo/i],
  ['caduco', /cerez|ciruel|durazn|nectarin|manzan|peral|pera\b|nog|nuez|almendr|kiwi|ar[aá]ndan|avellan|damasc/i],
  ['vina', /vi[ñn]|vid\b|uva|parr[oó]n|cabernet|carmen|merlot|syrah|sauvignon|chardonnay|malbec|pinot/i],
];
export const guessType = crop => (GUESS.find(([, re]) => re.test(crop || '')) || ['vina'])[0];
export const typeOf = p => TYPES[p.type] ? p.type : guessType(p.crop);

const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const med = a => pct([...a].sort((x, y) => x - y), .5);
const ord = ['', 'la más', 'la segunda más', 'la tercera más'];
const pc = v => Math.abs(v) < .005 ? 'igual' : (v > 0 ? '+' : '−') + nf(Math.abs(v) * 100) + '%';
const span = (a, b) => a >= b ? `en ${b}` : `entre ${a} y ${b}`;

/* ---------- seasons of a permanent crop ---------- */
// One row per season, oldest first. full = the vigour window has ended and has at least three clear images.
export function seasonStats(series, s0, w0, w1, now = Date.now()) {
  const by = new Map();
  for (const p of series) { if (p.flag) continue; const yr = seasonOf(p.t, s0); (by.get(yr) || by.set(yr, []).get(yr)).push(p); }
  return [...by].sort((a, b) => a[0] - b[0]).map(([yr, a]) => {
    const w = a.filter(p => inWindow(p.t, w0, w1));
    const end = Date.UTC(w1 >= s0 ? yr : yr + 1, w1 + 1, 1);
    return { yr, n: a.length, nw: w.length, v: w.length ? mean(w.map(p => p.ndvi)) : null, m: w.length ? mean(w.map(p => p.ndmi)) : null, full: now >= end && w.length >= 3 };
  });
}

// Rain of the 12 months that end when the vigour window starts, per season.
export function rainBefore(wx, s0, w0) {
  if (!wx) return new Map();
  const acc = new Map();
  wx.t.forEach((d, i) => {
    const t = T(d), dt = new Date(t), m = dt.getUTCMonth(), y = dt.getUTCFullYear();
    const k = m >= w0 ? y + 1 : y;                    // calendar year in which this 12-month block ends
    const o = acc.get(k) || acc.set(k, { r: 0, n: 0 }).get(k);
    o.r += wx.rain[i] || 0; o.n++;
  });
  const out = new Map();
  for (const [k, o] of acc) if (o.n >= 350) out.set(w0 >= s0 ? k : k - 1, o.r);   // keyed by season
  return out;
}

// position of v in list, counted from the low end (1 = lowest)
const rankLow = (v, list) => 1 + list.filter(x => x < v).length;

export function perennialFindings(o) {
  const { series, s0, w0, w1, wx, cur, type, bare } = o, out = [];   // bare: Map(season -> share of the field without canopy), optional
  const lab = yr => seasonLabel(yr, s0), win = `${MES[w0]}–${MES[w1]}`;
  const st = seasonStats(series, s0, w0, w1, o.now), rain = rainBefore(wx, s0, w0);
  const push = (lvl, t, d, k) => out.push({ lvl, t, d, k });
  let F = st.filter(r => r.full);
  // a summer with the whole field under BARE splits the record: what came before was another planting
  const cut = F.map(r => r.v < BARE).lastIndexOf(true);
  if (cut >= 0) {
    const run = []; for (let i = cut; i >= 0 && F[i].v < BARE; i--) run.unshift(F[i]);
    const before = F.slice(0, cut - run.length + 1), after = F.slice(cut + 1);
    push(after.length ? 'info' : 'risk', `Campo sin follaje en ${run.length > 1 ? 'los veranos' : 'el verano'} ${run.map(r => lab(r.yr)).join(' y ')}`,
      `NDVI medio ${win}: ${run.map(r => nf(r.v, 2)).join(' y ')}.` + (before.length ? ` Antes había vegetación en verano (NDVI ${nf(med(before.map(r => r.v)), 2)}).` : '')
      + (after.length ? ` El follaje actual se ve desde ${lab(after[0].yr)}: ${after.map(r => nf(r.v, 2)).join(' → ')}. Coincide con una plantación ${span(run[0].yr, after[0].yr - 1)}; el primer verano de una planta nueva se ve como suelo.` : ''),
      'Año de plantación declarado.');
    F = after;
  }
  if (F.length < 3) {
    push('info', `Historia corta: ${F.length} ${F.length === 1 ? 'temporada completa' : 'temporadas completas'}${cut >= 0 ? ' desde la plantación' : ''}`, `Con menos de tres temporadas con imágenes despejadas en ${win} no se puede comparar contra la historia del campo.${cut >= 0 ? '' : ' Carga más años.'}`);
    return { findings: out, seasons: st, rain };
  }
  const L = F[F.length - 1], prev = F.slice(0, -1), all = F.map(r => r.v), N = F.length, m0 = med(prev.map(r => r.v));

  // 1. last complete season against the earlier ones
  const rk = rankLow(L.v, all), d = L.v - m0;
  if (N >= 4 && rk === 1 && d <= -.04) push('risk', `Vigor ${lab(L.yr)}: el más bajo de ${N} temporadas`, `NDVI medio ${win}: ${nf(L.v, 2)}, frente a ${nf(m0, 2)} de mediana en las anteriores (${pc(d / m0)}).`, 'Qué cambió ese verano: riego, carga, poda, plagas, arranques.');
  else if (N >= 4 && rk === N && d >= .04) push('good', `Vigor ${lab(L.yr)}: el más alto de ${N} temporadas`, `NDVI medio ${win}: ${nf(L.v, 2)}, frente a ${nf(m0, 2)} de mediana en las anteriores (${pc(d / m0)}).`);
  else push('info', `Vigor ${lab(L.yr)}: ${nf(L.v, 2)}, puesto ${N - rk + 1} de ${N} temporadas`, `Mediana de las anteriores: ${nf(m0, 2)} (${pc(d / m0)}). Rango histórico: ${nf(Math.min(...all), 2)} a ${nf(Math.max(...all), 2)}.`);

  // 2. run of falling or rising seasons
  if (N >= 4) {
    const a = F.slice(-4), dn = a.every((r, i) => !i || r.v < a[i - 1].v), up = a.every((r, i) => !i || r.v > a[i - 1].v), tot = a[3].v - a[0].v;
    if (dn && tot <= -.06) push('risk', 'Tres temporadas seguidas a la baja', `Vigor ${win}: ${a.map(r => nf(r.v, 2)).join(' → ')} (${lab(a[0].yr)} a ${lab(a[3].yr)}).`, 'Si la baja es pareja en todo el campo o se concentra en un sector (ver mapa de cambio).');
    if (up && tot >= .06) push('good', 'Tres temporadas seguidas al alza', `Vigor ${win}: ${a.map(r => nf(r.v, 2)).join(' → ')} (${lab(a[0].yr)} a ${lab(a[3].yr)}).`);
  }

  // 3. the worst season on record, the rain before it, and how long the field took to come back
  if (N >= 5) {
    const mAll = med(all), W = F.reduce((a, r) => r.v < a.v ? r : a, F[0]), drop = W.v - mAll;
    if (drop <= -.08 && W !== L && !(cut >= 0 && F.indexOf(W) < 2)) {
      const i = F.indexOf(W), back = F.slice(i + 1).findIndex(r => r.v >= mAll - .03);
      let txt = `Vigor ${win}: ${nf(W.v, 2)}, frente a ${nf(mAll, 2)} de mediana (${pc(drop / mAll)}).`;
      const rr = [...rain].filter(([yr]) => F.some(r => r.yr === yr)), bs = bare?.get(W.yr) || 0;
      if (bs >= .1) txt += ` Ese verano el ${nf(bs * 100)}% del campo estuvo sin follaje.`;
      else if (bare && rain.has(W.yr) && rr.length >= 5) {      // rain is only set beside the drop once the per-pixel reading has ruled out a clearing
        const k = rankLow(rain.get(W.yr), rr.map(x => x[1]));
        txt += ` En los 12 meses anteriores llovieron ${nf(rain.get(W.yr))} mm${k <= 3 ? `: ${ord[k]} seca de ${rr.length} temporadas` : `, puesto ${k} de ${rr.length} de más seca a más lluviosa`}.`;
      }
      txt += back < 0 ? ' Desde entonces no ha vuelto a su nivel habitual.' : back === 0 ? ' A la temporada siguiente ya estaba en su nivel habitual.' : ` Tardó ${back + 1} temporadas en volver a su nivel habitual.`;
      push(back < 0 || back >= 2 ? 'risk' : 'warn', `${lab(W.yr)} fue su peor temporada`, txt, bare?.get(W.yr) >= .1 ? 'Si fue arranque y replante de ese sector.' : 'Qué pasó ese año con el agua de riego.');
    }
  }

  // 4. canopy water in the last complete season
  const wm = F.filter(r => r.m != null).map(r => r.m);
  if (wm.length >= 4 && L.m != null) {
    const k = rankLow(L.m, wm), mm = med(prev.filter(r => r.m != null).map(r => r.m));
    if (k <= 2 && L.m <= mm - .03) push('warn', `Agua en follaje ${lab(L.yr)}: ${ord[k]} baja de ${wm.length} temporadas`, `NDMI medio ${win}: ${nf(L.m, 2)}, frente a ${nf(mm, 2)} de mediana en las anteriores. El vigor del mismo verano fue ${nf(L.v, 2)} (puesto ${N - rk + 1} de ${N}).`, 'Disponibilidad de agua y riegos de ese verano.');
  }

  // 5. season in progress against the historical range for the date
  const band = historyBand(series, 'ndvi', s0, cur), now = series.filter(p => !p.flag && seasonOf(p.t, s0) === cur).slice(-3);
  if (band.bins.length && now.length >= 2) {
    const bin = p => { const dd = (p.t - seasonStart(cur, s0)) / DAY; return band.bins.reduce((a, q) => Math.abs(q.x - dd) < Math.abs(a.x - dd) ? q : a, band.bins[0]); };
    const rel = now.map(p => { const dd = (p.t - seasonStart(cur, s0)) / DAY, b = bin(p); return Math.abs(b.x - dd) > 12 ? 0 : p.ndvi < b.lo ? -1 : p.ndvi > b.hi ? 1 : 0; });
    const last = now[now.length - 1], lb = bin(last), grass = type === 'vina' && !inWindow(last.t, w0, w1) ? ' Fuera de la ventana de vigor, el pasto entre hileras pesa en la señal.' : '';
    if (rel.every(x => x < 0)) push(last.ndvi <= lb.lo - .08 ? 'risk' : 'warn', `Temporada en curso: bajo su rango histórico`, `Las últimas ${now.length} imágenes despejadas están bajo el mínimo de las ${lb.n} temporadas anteriores para la fecha. La más reciente (${fdate(last.t)}): NDVI ${nf(last.ndvi, 2)}, frente a un rango de ${nf(lb.lo, 2)} a ${nf(lb.hi, 2)}.${grass}`, 'Estado del follaje hoy frente a otros años a esta fecha.');
    else if (rel.every(x => x > 0)) push('info', `Temporada en curso: sobre su rango histórico`, `Las últimas ${now.length} imágenes despejadas están sobre el máximo de las ${lb.n} temporadas anteriores para la fecha. La más reciente (${fdate(last.t)}): NDVI ${nf(last.ndvi, 2)}, frente a un rango de ${nf(lb.lo, 2)} a ${nf(lb.hi, 2)}.${grass}`);
  }
  return { findings: out, seasons: st, rain };
}

/* ---------- per-pixel change between seasons ---------- */
// comps: [{yr, g: Float32Array}] oldest first; NaN outside the field. Each season is first centred on the
// field's own median, so a year that was high or low everywhere does not count as change.
function centred(g, skip) {
  const v = []; for (let i = 0; i < g.length; i++) if (!isNaN(g[i]) && !skip?.[i]) v.push(g[i]);
  v.sort((a, b) => a - b); const m = pct(v, .5);
  return { m, r: g.map(x => x - m) };
}
function clusters(flag, W, H, pxHa, minHa) {
  const seen = new Uint8Array(flag.length), out = [];
  for (let i = 0; i < flag.length; i++) {
    if (!flag[i] || seen[i]) continue;
    const st = [i]; seen[i] = 1; let n = 0, sx = 0, sy = 0; const px = [];
    while (st.length) {
      const j = st.pop(), r = (j / W) | 0, c = j % W; n++; sx += c; sy += r; px.push(j);
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const rr = r + dr, cc = c + dc; if (rr < 0 || cc < 0 || rr >= H || cc >= W) continue;
        const k = rr * W + cc; if (flag[k] && !seen[k]) { seen[k] = 1; st.push(k); }
      }
    }
    if (n * pxHa >= minHa) out.push({ ha: n * pxHa, cx: sx / n, cy: sy / n, px });
  }
  return out.sort((a, b) => b.ha - a.ha);
}
// Where a cluster sits within the field, in words.
function sector(c, mask, W, H) {
  let n = 0, mx = 0, my = 0, x0 = W, x1 = 0, y0 = H, y1 = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) { const r = (i / W) | 0, q = i % W; n++; mx += q; my += r; x0 = Math.min(x0, q); x1 = Math.max(x1, q); y0 = Math.min(y0, r); y1 = Math.max(y1, r); }
  const dx = (c.cx - mx / n) / Math.max(1, (x1 - x0) / 2), dy = -(c.cy - my / n) / Math.max(1, (y1 - y0) / 2);
  if (Math.hypot(dx, dy) < .25) return 'centro';
  const a = Math.atan2(dy, dx) * 180 / Math.PI;
  return ['este', 'noreste', 'norte', 'noroeste', 'oeste', 'suroeste', 'sur', 'sureste'][Math.round(((a + 360) % 360) / 45) % 8];
}

export const CHANGE_T = .08, LOW_F = .7;
export function pixelChange(comps, mask, W, H, pxHa, skip) {   // skip: pixels with a summer without canopy in the record
  if (comps.length < 2) return null;
  const C = comps.map(c => ({ yr: c.yr, ...centred(c.g, skip) })), two = C.length >= 4;   // median of the comparable pixels only
  const A = two ? C.slice(0, 2) : C.slice(0, 1), B = two ? C.slice(-2) : C.slice(-1);
  const avg = (set, i) => { let s = 0, n = 0; for (const c of set) if (!isNaN(c.r[i])) { s += c.r[i]; n++; } return n === set.length ? s / n : NaN; };
  const d = new Float32Array(mask.length).fill(NaN), dn = new Uint8Array(mask.length), up = new Uint8Array(mask.length);
  let n = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || skip?.[i]) continue;
    const v = avg(B, i) - avg(A, i); if (isNaN(v)) continue;
    d[i] = v; n++; if (v <= -CHANGE_T) dn[i] = 1; else if (v >= CHANGE_T) up[i] = 1;
  }
  const minHa = Math.max(.15, n * pxHa * .01);
  const cd = clusters(dn, W, H, pxHa, minHa), cu = clusters(up, W, H, pxHa, minHa);
  const mark = new Uint8Array(mask.length);            // 1 = fell, 2 = rose (clusters only)
  for (const c of cd) { c.where = sector(c, mask, W, H); for (const j of c.px) mark[j] = 1; delete c.px; }
  for (const c of cu) { c.where = sector(c, mask, W, H); for (const j of c.px) mark[j] = 2; delete c.px; }
  // area under 70% of the field's median, first and last period
  const low = set => { let k = 0; for (let i = 0; i < mask.length; i++) { if (!mask[i] || skip?.[i]) continue; let s = 0, q = 0; for (const c of set) if (!isNaN(c.r[i])) { s += (c.r[i] + c.m) / c.m; q++; } if (q === set.length && s / q < LOW_F) k++; } return k * pxHa; };
  let tot = 0; for (let i = 0; i < mask.length; i++) if (mask[i]) tot++;
  return { d, mark, n, ha: n * pxHa, total: tot * pxHa, from: A.map(c => c.yr), to: B.map(c => c.yr), down: cd, up: cu, haDown: cd.reduce((s, c) => s + c.ha, 0), haUp: cu.reduce((s, c) => s + c.ha, 0), lowA: low(A), lowB: low(B) };
}

export function changeFindings(ch, s0, unit = 'temporada') {
  const out = [];
  if (!ch || ch.ha < .2 * ch.total) return out;       // most of the field was replanted: nothing comparable
  const lab = a => a.map(y => seasonLabel(y, s0)).join(' y '), span = `comparando ${lab(ch.from)} con ${lab(ch.to)}`;
  const where = cl => cl.slice(0, 3).map(c => `${nf(c.ha, 1)} ha en el ${c.where}`).join(', ');
  const share = ch.haDown / ch.ha;
  if (ch.down.length) out.push({ lvl: share >= .05 || ch.haDown >= 1 ? 'risk' : 'warn', t: `${nf(ch.haDown, 1)} ha perdieron vigor frente al resto del campo`, d: `${nf(share * 100)}% de la superficie comparable bajó ${nf(CHANGE_T, 2)} de NDVI o más respecto de la mediana del campo, ${span}: ${where(ch.down)}.`, k: 'Recorrer esos sectores: fallas de plantas, riego, drenaje, suelo, replante.' });
  else out.push({ lvl: 'good', t: 'Ningún sector perdió vigor frente al resto', d: `No hay manchas de ${nf(Math.max(.15, ch.ha * .01), 1)} ha o más que hayan bajado ${nf(CHANGE_T, 2)} de NDVI respecto de la mediana del campo, ${span}.` });
  if (ch.up.length) out.push({ lvl: 'good', t: `${nf(ch.haUp, 1)} ha ganaron vigor frente al resto del campo`, d: `${nf(ch.haUp / ch.ha * 100)}% de la superficie comparable subió ${nf(CHANGE_T, 2)} de NDVI o más respecto de la mediana, ${span}: ${where(ch.up)}.`, k: 'Qué se hizo distinto ahí (replante, riego, manejo).' });
  const dl = ch.lowB - ch.lowA;
  if (ch.lowB >= .1 || ch.lowA >= .1) out.push({
    lvl: dl >= Math.max(.3, ch.ha * .02) ? 'risk' : 'info',
    t: `${nf(ch.lowB, 1)} ha con vigor muy bajo`,
    d: `${nf(ch.lowB / ch.ha * 100)}% de la superficie comparable está bajo el ${nf(LOW_F * 100)}% de la mediana del campo en ${lab(ch.to)}. En ${lab(ch.from)} eran ${nf(ch.lowA, 1)} ha. Incluye caminos interiores y claros.`,
    k: dl >= Math.max(.3, ch.ha * .02) ? 'Si esos puntos son plantas perdidas, arranques o infraestructura nueva.' : undefined,
  });
  return out;
}

/* ---------- when the canopy started: summers without canopy, per pixel ---------- */
// A pixel had no canopy in a summer when its NDVI was under BARE and under 60% of the best it ever reached.
// Pixels that never reached CANOPY (roads, buildings) are left out.
export const BARE = .3, CANOPY = .4;
export function cohorts(comps, mask, W, H, pxHa) {
  if (comps.length < 3) return null;
  const n = mask.length, last = new Int16Array(n).fill(-1), first = new Int16Array(n).fill(-1), minHa = Math.max(.15, mask.reduce((s, v) => s + v, 0) * pxHa * .01);
  let never = 0, field = 0;
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    let mx = -1; for (const c of comps) if (!isNaN(c.g[i]) && c.g[i] > mx) mx = c.g[i];
    if (mx < 0) continue; field++;
    if (mx < CANOPY) { never++; continue; }
    const isBare = k => { const v = comps[k].g[i]; return !isNaN(v) && v < BARE && v < .6 * mx; };
    for (let k = comps.length - 1; k >= 0; k--) if (isBare(k)) { last[i] = k; let j = k; while (j > 0 && isBare(j - 1)) j--; first[i] = j; break; }
  }
  const groups = [], skip = new Uint8Array(n), bare = new Map();
  for (let k = 0; k < comps.length; k++) {
    const flag = new Uint8Array(n); for (let i = 0; i < n; i++) if (last[i] === k) flag[i] = 1;
    const cl = clusters(flag, W, H, pxHa, minHa); if (!cl.length) continue;
    const cnt = new Map();
    for (const c of cl) { c.where = sector(c, mask, W, H); for (const j of c.px) { skip[j] = 1; cnt.set(first[j], (cnt.get(first[j]) || 0) + 1); } delete c.px; }
    const k0 = [...cnt].sort((a, b) => b[1] - a[1])[0][0], ha = cl.reduce((s, c) => s + c.ha, 0);
    groups.push({ yr0: comps[k0].yr, yr: comps[k].yr, next: comps[k + 1]?.yr, ha, cl, now: k === comps.length - 1 });
    for (let j = k0; j <= k; j++) bare.set(comps[j].yr, (bare.get(comps[j].yr) || 0) + ha / (field * pxHa));
  }
  return { groups, skip, bare, never: never * pxHa, ha: field * pxHa, first: comps[0].yr, lastYr: comps[comps.length - 1].yr, n: comps.length };
}
export function cohortFindings(co, s0) {
  const out = [];
  if (!co) return out;
  const lab = yr => seasonLabel(yr, s0), where = cl => cl.slice(0, 2).map(c => c.where).join(' y ');
  for (const g of co.groups) {
    const one = g.yr0 === g.yr, when = one ? `el verano ${lab(g.yr)}` : `los veranos ${lab(g.yr0)} a ${lab(g.yr)}`;
    if (g.now) out.push({ lvl: 'risk', t: `${nf(g.ha, 1)} ha sin follaje hoy`, d: `${nf(g.ha / co.ha * 100)}% del campo tuvo NDVI bajo ${nf(BARE, 2)} en ${when} y antes tenía follaje (sector ${where(g.cl)}).`, k: 'Si es arranque, replante reciente o plantas perdidas.' });
    else out.push({ lvl: 'info', t: `${nf(g.ha, 1)} ha con follaje nuevo desde ${lab(g.next)}`, d: `${nf(g.ha / co.ha * 100)}% del campo estuvo sin follaje en ${when} (NDVI bajo ${nf(BARE, 2)}) y lo tiene de nuevo desde ${lab(g.next)} (sector ${where(g.cl)}). Coincide con una plantación o replante ${span(g.yr0, g.next - 1)}, o con un daño fuerte.`, k: 'Año de plantación declarado para ese sector.' });
  }
  const old = co.ha - co.never - co.groups.reduce((s, g) => s + g.ha, 0);
  if (co.groups.length && old > .1) out.push({ lvl: 'info', t: `${nf(old, 1)} ha con follaje continuo desde ${lab(co.first)} o antes`, d: `En esa superficie no hay ningún verano sin follaje en las ${co.n} temporadas analizadas.` });
  return out;
}

/* ---------- annual crops: growth cycles ---------- */
// A cycle is a stretch of the series above 40% of the way from the field's bare level to its top level.
// It is a crop ("main") when it also passes 70% of that way and lasts 45 days or more; anything smaller is listed as cover or weeds.
export function cropCycles(series, s0) {
  const p = series.filter(q => !q.flag && isFinite(q.ndvi));
  if (p.length < 20) return { cycles: [] };
  const v = p.map(q => q.ndvi).sort((a, b) => a - b), base = pct(v, .1), top = pct(v, .95), amp = top - base;
  if (amp < .25) return { cycles: [], base, top, flat: true };
  const thr = base + .4 * amp, mainT = base + .7 * amp, raw = [];
  const cross = (a, b) => a.t + (thr - a.ndvi) / (b.ndvi - a.ndvi) * (b.t - a.t);
  let c = null;
  p.forEach((q, i) => {
    const a = p[i - 1];
    if (q.ndvi >= thr) { if (!c) c = { pts: [], t0: a ? cross(a, q) : null, e0: a ? Math.round((q.t - a.t) / DAY / 2) : null }; c.pts.push(q); }
    else if (c) { c.t1 = cross(a, q); c.e1 = Math.round((q.t - a.t) / DAY / 2); raw.push(c); c = null; }
  });
  if (c) { c.t1 = null; c.e1 = null; c.open = true; raw.push(c); }
  const mg = [];
  for (const r of raw) { const l = mg[mg.length - 1]; if (l && r.t0 != null && l.t1 != null && r.t0 - l.t1 < 20 * DAY) { l.pts.push(...r.pts); l.t1 = r.t1; l.e1 = r.e1; l.open = r.open; } else mg.push(r); }
  const cycles = [];
  for (const r of mg) {
    const pk = r.pts.reduce((m, q) => q.ndvi > m.ndvi ? q : m, r.pts[0]), a = r.t0 ?? r.pts[0].t, b = r.t1 ?? r.pts[r.pts.length - 1].t, days = Math.round((b - a) / DAY);
    if (r.pts.length < 2 && days < 20) continue;
    const rel = (new Date(pk.t).getUTCMonth() - s0 + 12) % 12;
    cycles.push({ t0: r.t0, e0: r.e0, t1: r.t1, e1: r.e1, open: !!r.open, tp: pk.t, peak: pk.ndvi, days, n: r.pts.length, yr: seasonOf(pk.t, s0), kind: rel >= 5 && rel <= 9 ? 'verano' : 'invierno', main: pk.ndvi >= mainT && (r.open || days >= 45) });
  }
  return { cycles, base, top, thr, mainT };
}
const KIND = { verano: 'verano', invierno: 'invierno-primavera' };
const dm = t => { const d = new Date(t); return `${d.getUTCDate()} ${MES[d.getUTCMonth()]}`; };

export function annualFindings(o) {
  const { series, s0, cur } = o, now = o.now ?? Date.now(), out = [], lab = yr => seasonLabel(yr, s0);
  const push = (lvl, t, d, k) => out.push({ lvl, t, d, k });
  const cc = cropCycles(series, s0), main = cc.cycles.filter(c => c.main);
  if (cc.flat) { push('info', 'Sin ciclos de cultivo claros', `El vigor del campo se mueve poco durante el año (NDVI entre ${nf(cc.base, 2)} y ${nf(cc.top, 2)}). No parece un cultivo anual; prueba con otro tipo de análisis.`); return { ...cc, findings: out }; }
  if (!main.length) { push('info', 'Sin ciclos de cultivo', 'No hay suficientes imágenes despejadas para reconocer ciclos. Carga más años.'); return { ...cc, findings: out }; }
  const first = seasonOf(series[0].t, s0) + (series[0].t - seasonStart(seasonOf(series[0].t, s0), s0) > 60 * DAY ? 1 : 0);
  const yrs = []; for (let y = first; y < cur; y++) yrs.push(y);                     // complete seasons on record
  const of = y => main.filter(c => c.yr === y), pat = y => { const k = [...new Set(of(y).map(c => c.kind))].sort(); return k.length ? k.join('+') : 'nada'; };
  const PN = { verano: 'cultivo de verano', invierno: 'cultivo de invierno-primavera', 'invierno+verano': 'dos cultivos al año', nada: 'sin cultivo' };

  // 1. rotation: runs of seasons with the same pattern
  if (yrs.length >= 2) {
    const runs = []; for (const y of yrs) { const k = pat(y), l = runs[runs.length - 1]; if (l && l.k === k) l.b = y; else runs.push({ k, a: y, b: y }); }
    const txt = runs.map(r => `${r.a === r.b ? lab(r.a) : lab(r.a) + ' a ' + lab(r.b)}: ${PN[r.k]}`).join('. ') + '.';
    if (runs.length === 1) push('info', `${yrs.length} temporadas con el mismo patrón: ${PN[runs[0].k]}`, `Sin cambio de patrón entre ${lab(yrs[0])} y ${lab(yrs[yrs.length - 1])}. La especie no se distingue desde el satélite; el patrón es la época del año en que crece el cultivo.`);
    else if (runs.length > 4) { const cnt = {}; for (const y of yrs) cnt[pat(y)] = (cnt[pat(y)] || 0) + 1; push('info', `Rotación: el patrón cambió ${runs.length - 1} veces en ${yrs.length} temporadas`, Object.entries(cnt).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} con ${PN[k].replace('sin cultivo', 'ningún cultivo')}`).join(', ') + `. Última temporada completa (${lab(yrs[yrs.length - 1])}): ${PN[pat(yrs[yrs.length - 1])]}. La especie no se distingue desde el satélite; el patrón es la época del año en que crece el cultivo.`, 'Plan de rotación del campo.'); }
    else { const l = runs[runs.length - 1]; push(l.k === 'nada' ? 'risk' : 'info', `Cambio de patrón en ${lab(l.a)}: ${PN[l.k]}`, txt + ' La especie no se distingue desde el satélite; el patrón es la época del año en que crece el cultivo.', 'Qué se sembró cada año y por qué cambió.'); }
    const empty = yrs.filter(y => pat(y) === 'nada');
    if (empty.length && runs[runs.length - 1].k !== 'nada') push('warn', `${empty.length} ${empty.length === 1 ? 'temporada' : 'temporadas'} sin cultivo: ${empty.map(lab).join(', ')}`, `En esas temporadas el vigor no pasó de ${nf(cc.mainT, 2)} por 45 días o más.`, 'Si fue barbecho, pradera o un cultivo fallido.');
  }

  // 2. season in progress: has a crop started by the date it usually has?
  const lastK = yrs.length ? pat(yrs[yrs.length - 1]) : 'nada', ref = main.filter(c => c.yr < cur && c.yr >= cur - 3 && c.t0 != null);
  const curMain = cc.cycles.filter(c => c.yr === cur && c.peak >= cc.mainT), dos = (now - seasonStart(cur, s0)) / DAY;
  if (curMain.length) { const c = curMain[curMain.length - 1]; push('info', `Temporada en curso: cultivo de ${KIND[c.kind]}${c.open ? ' en crecimiento' : ''}`, `Sobre el umbral desde el ${c.t0 ? fdate(c.t0) : 'inicio de los datos'}; máximo hasta ahora ${nf(c.peak, 2)} el ${fdate(c.tp)}${c.open ? '' : '; bajó del umbral el ' + fdate(c.t1)}.`); }
  else if (ref.length >= 2 && lastK !== 'nada') {
    const starts = ref.map(c => (c.t0 - seasonStart(c.yr, s0)) / DAY), late = Math.max(...starts);
    const last = series.filter(q => !q.flag).slice(-1)[0];
    if (dos > late + 30) {
      // an earlier pattern (say, summer crops) may still be on time
      const kinds = new Set(ref.map(c => c.kind)), oth = main.filter(c => c.t0 != null && c.yr < cur && !kinds.has(c.kind)).map(c => (c.t0 - seasonStart(c.yr, s0)) / DAY);
      const open = oth.length >= 2 && dos <= Math.max(...oth) + 30;
      push(open ? 'warn' : 'risk', `Temporada ${lab(cur)}: sin cultivo a la fecha`, `En las ${ref.length} temporadas anteriores con cultivo, este ya crecía entre el ${dm(seasonStart(cur, s0) + Math.min(...starts) * DAY)} y el ${dm(seasonStart(cur, s0) + late * DAY)}. Última imagen despejada: ${fdate(last.t)}, NDVI ${nf(last.ndvi, 2)} (umbral de cultivo ${nf(cc.mainT, 2)}).`
        + (open ? ` Un cultivo de ${KIND[kinds.has('verano') ? 'invierno' : 'verano']}, como los ${oth.length} que hubo antes, partió entre el ${dm(seasonStart(cur, s0) + Math.min(...oth) * DAY)} y el ${dm(seasonStart(cur, s0) + Math.max(...oth) * DAY)}.` : ''), 'Si el campo se sembró este año, y con qué.');
    }
  }

  // 3. timing and peak of the latest finished crop against earlier crops of the same season of the year
  const done = main.filter(c => !c.open && c.t0 != null), L = done[done.length - 1];
  if (L) {
    const same = done.filter(c => c !== L && c.kind === L.kind), doy = c => (c.t0 - seasonStart(c.yr, s0)) / DAY;
    if (same.length >= 3) {
      const m = med(same.map(doy)), d = Math.round(doy(L) - m), lo = Math.min(...same.map(doy)), hi = Math.max(...same.map(doy)), err = L.e0 > 7 ? ` (±${L.e0} días por nubes)` : '';
      const rng = `En los ${same.length} cultivos de ${KIND[L.kind]} anteriores partió entre el ${dm(seasonStart(L.yr, s0) + lo * DAY)} y el ${dm(seasonStart(L.yr, s0) + hi * DAY)}.`;
      if (d >= 20 && d > L.e0) push('warn', `Último cultivo: partió ${d} días más tarde que su mediana`, `Pasó el umbral de crecimiento el ${fdate(L.t0)}${err}. ${rng}`, 'Fecha de siembra y motivo del atraso.');
      else if (d <= -20 && -d > L.e0) push('info', `Último cultivo: partió ${-d} días antes que su mediana`, `Pasó el umbral de crecimiento el ${fdate(L.t0)}${err}. ${rng}`);
      else push('info', `Último cultivo: partió en su fecha habitual`, `Pasó el umbral de crecimiento el ${fdate(L.t0)}${err}. ${rng}`);
      const pk = same.map(c => c.peak), mp = med(pk);
      if (L.peak < Math.min(...pk) && L.peak <= mp - .05) push('warn', `Último cultivo: el vigor máximo más bajo de ${same.length + 1}`, `NDVI máximo ${nf(L.peak, 2)} el ${fdate(L.tp)}, frente a ${nf(mp, 2)} de mediana en los anteriores de ${KIND[L.kind]}.`, 'Rendimiento de ese cultivo frente a otros años.');
      else if (L.peak > Math.max(...pk) && L.peak >= mp + .03) push('good', `Último cultivo: el vigor máximo más alto de ${same.length + 1}`, `NDVI máximo ${nf(L.peak, 2)} el ${fdate(L.tp)}, frente a ${nf(mp, 2)} de mediana en los anteriores de ${KIND[L.kind]}.`);
    }
    // the latest start on record in each season of the year, if it stands out
    for (const kind of ['verano', 'invierno']) {
      const grp = done.filter(c => c.kind === kind); if (grp.length < 4) continue;
      const m = med(grp.map(doy)), w = grp.reduce((a, c) => doy(c) > doy(a) ? c : a, grp[0]), d = Math.round(doy(w) - m);
      if (w !== L && d >= 30 && d > w.e0) push('info', `${lab(w.yr)}: el inicio más tardío, ${d} días después de la mediana`, `Ese cultivo de ${KIND[w.kind]} pasó el umbral el ${fdate(w.t0)} y llegó a un NDVI máximo de ${nf(w.peak, 2)} (mediana de los demás: ${nf(med(grp.filter(c => c !== w).map(c => c.peak)), 2)}).`);
    }
  }
  return { ...cc, findings: out };
}

// Patches that stay under 85% of the field's median at the peak of most crops. comps: one grid per crop, oldest first.
export function lowPatches(comps, mask, W, H, pxHa) {
  if (comps.length < 3) return null;
  const C = comps.map(c => centred(c.g)), cnt = new Uint8Array(mask.length), flag = new Uint8Array(mask.length), need = Math.ceil(comps.length * .6);
  let n = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue; n++;
    for (const c of C) if (!isNaN(c.r[i]) && (c.r[i] + c.m) / c.m < .85) cnt[i]++;
    if (cnt[i] >= need) flag[i] = 1;
  }
  const cl = clusters(flag, W, H, pxHa, Math.max(.15, n * pxHa * .01)), mark = new Uint8Array(mask.length);
  for (const c of cl) { c.where = sector(c, mask, W, H); for (const j of c.px) mark[j] = 1; delete c.px; }
  return { mark, cl, ha: cl.reduce((s, c) => s + c.ha, 0), total: n * pxHa, need, n: comps.length };
}
export function patchFindings(lp) {
  if (!lp) return [];
  if (!lp.cl.length) return [{ lvl: 'good', t: 'Sin manchas bajas que se repitan', d: `Ningún sector de ${nf(Math.max(.15, lp.total * .01), 1)} ha o más quedó bajo el 85% de la mediana del campo en ${lp.need} o más de los últimos ${lp.n} cultivos.` }];
  return [{ lvl: lp.ha / lp.total >= .05 ? 'risk' : 'warn', t: `${nf(lp.ha, 1)} ha rinden bajo cultivo tras cultivo`, d: `${nf(lp.ha / lp.total * 100)}% del campo quedó bajo el 85% de la mediana en el momento de máximo vigor de ${lp.need} o más de los últimos ${lp.n} cultivos: ${lp.cl.slice(0, 3).map(c => `${nf(c.ha, 1)} ha en el ${c.where}`).join(', ')}.`, k: 'Suelo, drenaje, nivelación y riego en esos sectores.' }];
}

const ORDER = { risk: 0, warn: 1, good: 2, info: 3 };
export const sortFindings = L => L.map((f, i) => [f, i]).sort((a, b) => ORDER[a[0].lvl] - ORDER[b[0].lvl] || a[1] - b[1]).map(x => x[0]);

/* ---------- a vineyard block against the vineyards of Colchagua ---------- */
// ref: percentiles per summer of block vigour, canopy water and unevenness across the valley (data/colchagua.json).
// Position of a value on a percentile curve. out = -1 under the 5th, 1 over the 95th.
function position(P, q, v) {
  if (v == null || !isFinite(v)) return null;
  if (v < q[0]) return { p: P[0], out: -1 };
  if (v > q[q.length - 1]) return { p: P[P.length - 1], out: 1 };
  let i = 1; while (v > q[i]) i++;
  return { p: Math.round(P[i - 1] + (P[i] - P[i - 1]) * (q[i] === q[i - 1] ? .5 : (v - q[i - 1]) / (q[i] - q[i - 1]))), out: 0 };
}
const flip = x => x && { p: 100 - x.p, out: -x.out };
// One row per complete summer, oldest first. Vigour and unevenness per pixel from the summer composite when there is one.
export function compareRows(ref, seasons, cm) {
  if (!ref) return [];
  const items = new Map((cm?.items || []).map(i => [i.yr, i]));
  return seasons.filter(r => r.full && ref.seasons[r.yr]).map(r => {
    const R = ref.seasons[r.yr], it = items.get(r.yr); let v = r.v, cv = null;
    if (it) {
      const a = []; for (let i = 0; i < it.g.length; i++) if (cm.mask[i] && it.g[i] === it.g[i]) a.push(it.g[i]);
      if (a.length >= 30) { a.sort((x, y) => x - y); const mu = mean(a); v = pct(a, .5); cv = Math.sqrt(mean(a.map(x => (x - mu) ** 2))) / mu; }
    }
    return { yr: r.yr, v, m: r.m, cv, weak: R.weak, ref: R, pv: position(ref.p, R.ndvi, v), pm: position(ref.p, R.ndmi, r.m), pe: flip(position(ref.p, R.cv, cv)) };
  });
}
const pt = x => x.out < 0 ? 'bajo el percentil 5' : x.out > 0 ? 'sobre el percentil 95' : 'en el percentil ' + x.p;
export const pctLabel = x => x.out < 0 ? '<5' : x.out > 0 ? '>95' : String(x.p);
const sg = v => (v > 0 ? '+' : v < 0 ? '−' : '') + nf(Math.abs(v), 2);
const VALLE = 'los viñedos de Colchagua';

export function compareFindings(ref, rows, s0, ha) {
  const F = [], L = rows[rows.length - 1];
  if (!ref || !L || !L.pv) return F;
  const lab = yr => seasonLabel(yr, s0), ver = `Verano ${lab(L.yr)}`;
  // 1. vigour position, latest complete summer
  { const x = L.pv, low = x.p < 50;
    const share = x.out ? `Más de 95 de cada 100 viñedos del valle midieron ${x.out < 0 ? 'más' : 'menos'}.` : low ? `${100 - x.p} de cada 100 viñedos del valle midieron más.` : `${x.p} de cada 100 viñedos del valle midieron menos.`;
    F.push({ cmp: 'pos', lvl: x.p <= 10 ? 'risk' : x.p <= 25 || x.p >= 90 ? 'warn' : 'info', t: `Vigor ${pt(x)} de ${VALLE}`,
      d: `${ver}: el cuartel midió ${nf(L.v, 2)} de vigor; el promedio de Colchagua fue ${nf(L.ref.mean[0], 2)}. ${share}`,
      k: x.p <= 25 ? 'confirmar si el vigor bajo es buscado y comparar con el cuartel vecino.' : x.p >= 90 ? 'confirmar si el vigor alto es buscado; mirar sombra sobre los racimos.' : '' }); }
  // 2. canopy water, when it tells a different story from vigour
  if (L.pm && Math.abs(L.pm.p - L.pv.p) >= 30) { const d = L.pm.p - L.pv.p;
    F.push({ cmp: 'agua', lvl: d < 0 ? 'warn' : 'info', t: `Agua en follaje ${pt(L.pm)}, vigor ${pt(L.pv)}`,
      d: `${ver}: frente a ${VALLE}, el agua en follaje del cuartel quedó ${Math.abs(d)} puntos de percentil ${d < 0 ? 'bajo' : 'sobre'} su vigor.`,
      k: d < 0 ? 'revisar el riego de verano y el estado hídrico del cuartel.' : '' }); }
  // 3. the last year-on-year move against the valley's
  const prev = rows[rows.length - 2];
  if (prev && prev.yr === L.yr - 1 && ref.change[L.yr] != null && prev.v != null) {
    const dv = L.v - prev.v, va = ref.change[L.yr], x = dv - va, dn = x <= ref.dev[10], up = x >= ref.dev[90];
    if (dn || up) F.push({ cmp: 'mov', lvl: dn ? 'warn' : 'good', t: dn ? `Quedó atrás del valle en ${lab(L.yr)}` : `Avanzó más que el valle en ${lab(L.yr)}`,
      d: `Entre los veranos ${lab(prev.yr)} y ${lab(L.yr)} el vigor del cuartel cambió ${sg(dv)}; el de Colchagua cambió ${sg(va)}. Solo 1 de cada 10 viñedos del valle ${dn ? 'quedó tan atrás' : 'avanzó tanto'} de un verano al siguiente.`,
      k: dn ? 'revisar qué cambió en el cuartel entre ambos veranos.' : '' });
  }
  // 4. drift of the position over the record
  const ok = rows.filter(r => r.pv && !r.weak), A0 = ok[0];
  if (ok.length >= 4 && Math.abs(L.pv.p - A0.pv.p) >= 25) { const dn = L.pv.p < A0.pv.p;
    F.push({ cmp: 'deriva', lvl: dn ? 'warn' : 'good', t: `Pasó del percentil ${pctLabel(A0.pv)} al ${pctLabel(L.pv)} de Colchagua en ${ok.length} veranos`,
      d: `La posición de vigor del cuartel entre ${VALLE} ${dn ? 'bajó' : 'subió'} del verano ${lab(A0.yr)} al ${lab(L.yr)}.`, k: dn ? 'revisar fallas de plantas y cambios de manejo en el período.' : '' }); }
  // 5. evenness inside the block
  if (L.pe && !(ha > 60)) { const x = L.pe, v = `${ver}: el vigor varió ${nf(L.cv * 100)}% dentro del cuartel; el promedio de Colchagua fue ${nf(L.ref.mean[2] * 100)}%.`;
    if (x.p <= 25) F.push({ cmp: 'parejo', lvl: 'warn', t: x.p <= 10 ? 'Entre los cuarteles más disparejos de Colchagua' : 'Más disparejo que 3 de cada 4 viñedos de Colchagua', d: v, k: 'ubicar los sectores débiles en el mapa de zonas y recorrerlos.' });
    else if (x.p >= 75) F.push({ cmp: 'parejo', lvl: 'good', t: x.p >= 90 ? 'Entre los cuarteles más parejos de Colchagua' : 'Más parejo que 3 de cada 4 viñedos de Colchagua', d: v, k: '' }); }
  return F;
}
