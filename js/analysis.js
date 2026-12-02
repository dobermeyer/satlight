// Pure calculations. No network, no DOM.
export const DAY = 864e5;
export const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export const iso = t => new Date(t).toISOString().slice(0, 10);
export const T = d => Date.parse(d + 'T00:00:00Z');
export const fdate = t => { const d = new Date(t); return `${d.getUTCDate()} ${MES[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
export const nf = (v, d = 0) => v == null || !isFinite(v) ? '–' : v.toLocaleString('es-CL', { minimumFractionDigits: d, maximumFractionDigits: d });

/* ---------- geometry ---------- */
export function bboxOf(ring) {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const [x, y] of ring) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); }
  return [a, b, c, d];
}
export const center = bb => [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2];
export const mPerDeg = lat => [111320 * Math.cos(lat * Math.PI / 180), 110540];
export function areaHa(ring) {
  if (ring.length < 3) return 0;
  const [kx, ky] = mPerDeg(center(bboxOf(ring))[1]);
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += (ring[j][0] * kx) * (ring[i][1] * ky) - (ring[i][0] * kx) * (ring[j][1] * ky);
  return Math.abs(s) / 2 / 1e4;
}
export function inPoly(x, y, ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
export function padBox(bb, f) {
  const w = (bb[2] - bb[0]) * f, h = (bb[3] - bb[1]) * f;
  return [bb[0] - w, bb[1] - h, bb[2] + w, bb[3] + h].map(v => +v.toFixed(6));
}

/* ---------- seasons ---------- */
// s0 = month the season starts (6 = July in the southern hemisphere, 0 = January in the north).
export const seasonOf = (t, s0) => { const d = new Date(t); return d.getUTCMonth() >= s0 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; };
export const seasonStart = (yr, s0) => Date.UTC(yr, s0, 1);
export const seasonLabel = (yr, s0) => s0 === 0 ? String(yr) : `${yr}-${String(yr + 1).slice(2)}`;
export const inWindow = (t, w0, w1) => { const m = new Date(t).getUTCMonth(); return w0 <= w1 ? (m >= w0 && m <= w1) : (m >= w0 || m <= w1); };

/* ---------- statistics helpers ---------- */
export function pct(sorted, p) {
  if (!sorted.length) return NaN;
  const k = (sorted.length - 1) * p, f = Math.floor(k), c = Math.min(sorted.length - 1, f + 1);
  return sorted[f] + (sorted[c] - sorted[f]) * (k - f);
}
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const median = a => pct([...a].sort((x, y) => x - y), .5);

/* ---------- optical series ---------- */
// recs: {itemId: {d, n, ndvi, ndmi, ndre, sd}}; scenes that were cloudy carry no ndvi.
export function buildSeries(recs) {
  const ok = Object.values(recs).filter(r => r.ndvi != null && isFinite(r.ndvi) && r.ndvi <= 1);
  if (!ok.length) return [];
  const maxN = Math.max(...ok.map(r => r.n));
  const by = new Map();
  for (const r of ok) { if (r.n < .9 * maxN) continue; (by.get(r.d) || by.set(r.d, []).get(r.d)).push(r); }
  const out = [...by].map(([d, a]) => ({ d, t: T(d), ndvi: mean(a.map(r => r.ndvi)), ndmi: mean(a.map(r => r.ndmi)), ndre: mean(a.map(r => r.ndre)), sd: mean(a.map(r => r.sd)), flag: false }))
    .sort((a, b) => a.t - b.t);
  flagDips(out);
  return out;
}
// A reading is doubtful when it sits more than 0.15 below the highest reading of the 30 days before AND of the 30 days after.
export function flagDips(s) {
  for (let i = 0; i < s.length; i++) {
    let a = -Infinity, b = -Infinity;
    for (let j = i - 1; j >= 0 && s[i].t - s[j].t <= 30 * DAY; j--) a = Math.max(a, s[j].ndvi);
    for (let j = i + 1; j < s.length && s[j].t - s[i].t <= 30 * DAY; j++) b = Math.max(b, s[j].ndvi);
    s[i].flag = isFinite(a) && isFinite(b) && s[i].ndvi < a - .15 && s[i].ndvi < b - .15;
  }
}

// Range of earlier seasons per 15-day bin of the season, for one index.
export function historyBand(series, key, s0, cur) {
  const NB = 25, per = new Map();
  for (const p of series) {
    if (p.flag) continue;
    const yr = seasonOf(p.t, s0);
    if (yr === cur) continue;
    const b = Math.min(NB - 1, Math.floor((p.t - seasonStart(yr, s0)) / DAY / 15));
    const m = per.get(yr) || per.set(yr, Array.from({ length: NB }, () => [])).get(yr);
    m[b].push(p[key]);
  }
  const bins = [];
  for (let b = 0; b < NB; b++) {
    const v = [...per.values()].filter(m => m[b].length).map(m => mean(m[b]));
    if (v.length >= 2) bins.push({ x: b * 15 + 7.5, lo: Math.min(...v), hi: Math.max(...v), med: median(v), n: v.length });
  }
  return { bins, seasons: per.size };
}

export function scorecard(series, s0, w0, w1) {
  const by = new Map();
  for (const p of series) { if (p.flag) continue; const yr = seasonOf(p.t, s0); (by.get(yr) || by.set(yr, []).get(yr)).push(p); }
  return [...by].sort((a, b) => b[0] - a[0]).map(([yr, a]) => {
    const pk = a.reduce((m, p) => p.ndvi > m.ndvi ? p : m, a[0]);
    const w = a.filter(p => inWindow(p.t, w0, w1));
    return { yr, n: a.length, peak: pk.ndvi, peakT: pk.t, nw: w.length, wmean: w.length ? mean(w.map(p => p.ndvi)) : null, wsd: w.length ? mean(w.map(p => p.sd)) : null };
  });
}

/* ---------- vigour zones ---------- */
export function gridMask(ring, bb, W, H) {
  const m = new Uint8Array(W * H);
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    const x = bb[0] + (c + .5) / W * (bb[2] - bb[0]), y = bb[3] - (r + .5) / H * (bb[3] - bb[1]);
    if (inPoly(x, y, ring)) m[r * W + c] = 1;
  }
  // Drop the outer ring of pixels (they mix field and neighbour), unless the field is too small to afford it.
  const e = new Uint8Array(W * H); let n = 0, ne = 0;
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    const i = r * W + c; if (!m[i]) continue; n++;
    if (r > 0 && r < H - 1 && c > 0 && c < W - 1 && m[i - 1] && m[i + 1] && m[i - W] && m[i + W]) { e[i] = 1; ne++; }
  }
  return ne >= .6 * n ? { mask: e, n: ne } : { mask: m, n };
}

export function meanGrid(grids, mask) {
  const out = new Float32Array(mask.length).fill(NaN);
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    let s = 0, n = 0;
    for (const g of grids) if (g[i]) { s += g[i] / 255; n++; }
    if (n && n >= grids.length / 2) out[i] = s / n;
  }
  return out;
}
function zscore(a) {
  const v = []; for (const x of a) if (!isNaN(x)) v.push(x);
  const m = mean(v), sd = Math.sqrt(mean(v.map(x => (x - m) ** 2))) || 1;
  return a.map(x => (x - m) / sd);
}
function thirds(score) {
  const v = []; for (const x of score) if (!isNaN(x)) v.push(x);
  v.sort((a, b) => a - b);
  const c1 = pct(v, 1 / 3), c2 = pct(v, 2 / 3), z = new Uint8Array(score.length);
  for (let i = 0; i < score.length; i++) if (!isNaN(score[i])) z[i] = score[i] <= c1 ? 1 : score[i] <= c2 ? 2 : 3;
  return z;
}
function modeFilter(z, W, H) {
  const out = new Uint8Array(z.length);
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    const i = r * W + c; if (!z[i]) continue;
    const k = [0, 0, 0, 0];
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const rr = r + dr, cc = c + dc;
      if (rr >= 0 && rr < H && cc >= 0 && cc < W) k[z[rr * W + cc]]++;
    }
    let best = z[i];
    for (let q = 1; q <= 3; q++) if (k[q] > k[best]) best = q;
    out[i] = best;
  }
  return out;
}

// gA = grids of the latest window, gB = grids of the window before (may be empty).
export function zones(gA, gB, mask, W, H, pxHa) {
  const mA = meanGrid(gA, mask), mB = gB.length ? meanGrid(gB, mask) : null;
  let score = zscore(mA);
  if (mB) { const zb = zscore(mB); score = score.map((v, i) => isNaN(zb[i]) ? v : isNaN(v) ? zb[i] : (v + zb[i]) / 2); }
  const zone = modeFilter(thirds(score), W, H);
  const st = [null, { n: 0, a: 0, b: 0, nb: 0 }, { n: 0, a: 0, b: 0, nb: 0 }, { n: 0, a: 0, b: 0, nb: 0 }];
  for (let i = 0; i < zone.length; i++) {
    const z = zone[i]; if (!z) continue;
    st[z].n++; if (!isNaN(mA[i])) st[z].a += mA[i];
    if (mB && !isNaN(mB[i])) { st[z].b += mB[i]; st[z].nb++; }
  }
  const zs = [1, 2, 3].map(z => ({ z, ha: st[z].n * pxHa, a: st[z].n ? st[z].a / st[z].n : null, b: st[z].nb ? st[z].b / st[z].nb : null }));
  let same = null, r = null;
  if (mB) {
    const ta = thirds(mA), tb = thirds(mB); let n = 0, eq = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
    for (let i = 0; i < ta.length; i++) {
      if (!ta[i] || !tb[i]) continue;
      n++; if (ta[i] === tb[i]) eq++;
      const x = mA[i], y = mB[i]; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
    }
    if (n > 2) { same = eq / n; r = (n * sxy - sx * sy) / Math.sqrt((n * sxx - sx * sx) * (n * syy - sy * sy)); }
  }
  return { zone, mA, mB, zs, same, r };
}

/* ---------- radar moisture index ---------- */
// passes: [{d, orbit, db}]; wx: weather object or null. Returns weekly points {t, v, r, n}.
export function moisture(passes, wx) {
  const by = new Map();
  for (const p of passes) { if (p.db == null || !isFinite(p.db)) continue; (by.get(p.orbit) || by.set(p.orbit, []).get(p.orbit)).push(p); }
  const pts = [];
  for (const a of by.values()) {
    if (a.length < 8) continue;                       // too few passes on this track to set its own range
    const s = a.map(p => p.db).sort((x, y) => x - y), lo = pct(s, .05), hi = pct(s, .95);
    if (hi - lo < .1) continue;
    for (const p of a) pts.push({ t: T(p.d), v: Math.min(1, Math.max(0, (p.db - lo) / (hi - lo))) });
  }
  if (!pts.length) return [];
  pts.sort((a, b) => a.t - b.t);
  const rain = new Map();
  if (wx) wx.t.forEach((d, i) => rain.set(T(d), wx.rain[i] || 0));
  const out = [];
  for (let t = pts[0].t; t <= pts[pts.length - 1].t + 3 * DAY; t += 7 * DAY) {
    const w = pts.filter(p => Math.abs(p.t - t) <= 10 * DAY);
    let r = 0; for (let k = -3; k <= 3; k++) r += rain.get(t + k * DAY) || 0;
    out.push({ t, v: w.length >= 4 ? Math.round(mean(w.map(p => p.v)) * 100) : null, r, n: w.length });
  }
  return out;
}

/* ---------- climate per season ---------- */
export function climate(wx, s0) {
  const by = new Map();
  wx.t.forEach((d, i) => {
    if (wx.tmax[i] == null) return;
    const t = T(d), yr = seasonOf(t, s0);
    const o = by.get(yr) || by.set(yr, { yr, days: 0, rain: 0, et0: 0, frost: 0, hot: 0, gdd: 0 }).get(yr);
    o.days++; o.rain += wx.rain[i] || 0; o.et0 += wx.et0[i] || 0;
    if (wx.tmin[i] < 0) o.frost++;
    if (wx.tmax[i] >= 32) o.hot++;
    o.gdd += Math.max(0, (wx.tmax[i] + wx.tmin[i]) / 2 - 10);
  });
  return [...by.values()].sort((a, b) => b.yr - a.yr);
}
