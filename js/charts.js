// Hand-written SVG charts, after the Viña Luna page. Each draws into an <svg> sized by CSS.
import { DAY, MES, seasonOf, seasonStart, seasonLabel, fdate, nf } from './analysis.js';

const sc = (d0, d1, r0, r1) => v => r0 + (v - d0) / (d1 - d0) * (r1 - r0);
const el = (t, a, txt) => `<${t} ${Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(' ')}>${txt ?? ''}</${t}>`;
const path = p => 'M' + p.map(o => o.x.toFixed(1) + ',' + o.y.toFixed(1)).join('L');

function hover(svg, pts, out, fmt) {
  svg.onpointerdown = svg.onpointermove = e => {
    const r = svg.getBoundingClientRect(), x = e.clientX - r.left;
    let best = null, bd = 1e9;
    for (const p of pts) { const d = Math.abs(p.x - x); if (d < bd) { bd = d; best = p; } }
    const h = svg.querySelector('.hl');
    if (!best || !h) return;
    h.setAttribute('cx', best.x); h.setAttribute('cy', best.y); h.setAttribute('visibility', 'visible');
    out.textContent = fmt(best);
  };
}
function empty(svg, msg) { svg.innerHTML = el('text', { x: 0, y: 24 }, msg); svg.onpointerdown = svg.onpointermove = null; }

export const IDX = {
  ndvi: { name: 'NDVI', desc: 'Vigor (NDVI): cuánta vegetación verde y activa hay. Sube con follaje denso; el pasto entre hileras también cuenta.' },
  ndmi: { name: 'NDMI', desc: 'Agua en el follaje (NDMI): contenido de agua de la vegetación. Baja cuando la planta se seca.' },
  ndre: { name: 'NDRE', desc: 'Clorofila (NDRE): índice del borde rojo, sensible al contenido de clorofila. Pixeles de 20 m.' },
};

function range(vals, pad = .05, step = .1) {
  let lo = Math.min(...vals), hi = Math.max(...vals);
  lo = Math.floor((lo - pad) / step) * step; hi = Math.ceil((hi + pad) / step) * step;
  if (hi - lo < 2 * step) hi = lo + 2 * step;
  const ticks = []; for (let v = lo; v <= hi + 1e-9; v += step) ticks.push(+v.toFixed(2));
  return { lo, hi, ticks: ticks.length > 7 ? ticks.filter((_, i) => i % 2 === 0) : ticks };
}
function monthAxis(g, x, s0, H, narrow) {
  let s = '';
  for (let i = 0; i < 12; i++) { if (narrow && i % 2) continue; s += el('text', { x: x(i * 30.42 + 15), y: H - 8, 'text-anchor': 'middle' }, MES[(s0 + i) % 12]); }
  return g + s;
}
function seasonColor(yr, cur, seasons) {
  if (yr === cur) return { c: 'var(--acc)', w: 3.2, o: 1 };
  const older = seasons.filter(s => s !== cur).sort((a, b) => b - a), k = older.indexOf(yr);
  return { c: 'var(--prev)', w: 1.8, o: Math.max(.3, 1 - k * .22) };
}

// One line per season, laid over the same 12 months.
export function seasonChart(svg, out, legend, series, key, s0, cur) {
  const pts0 = series.filter(p => isFinite(p[key]));
  if (!pts0.length) { legend.innerHTML = ''; return empty(svg, 'Aún sin imágenes despejadas.'); }
  const W = svg.clientWidth, H = svg.clientHeight, narrow = W < 520, m = { l: 36, r: 10, t: 10, b: 26 };
  const R = range(pts0.filter(p => !p.flag).map(p => p[key])), x = sc(0, 365, m.l, W - m.r), y = sc(R.lo, R.hi, H - m.b, m.t);
  let g = '<g class="ax">';
  for (const v of R.ticks) g += el('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v) }) + el('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end' }, nf(v, 1));
  g = monthAxis(g, x, s0, H, narrow) + '</g>';
  const seasons = [...new Set(pts0.map(p => seasonOf(p.t, s0)))].sort((a, b) => a - b), pts = [];
  for (const yr of seasons) {
    const st = seasonColor(yr, cur, seasons);
    const p = pts0.filter(q => seasonOf(q.t, s0) === yr).map(q => ({ x: x((q.t - seasonStart(yr, s0)) / DAY), y: y(Math.max(R.lo, Math.min(R.hi, q[key]))), q, yr }));
    pts.push(...p);
    const ok = p.filter(o => !o.q.flag);
    if (ok.length > 1) g += `<path d="${path(ok)}" style="fill:none;stroke:${st.c};stroke-width:${st.w}px;stroke-linejoin:round;opacity:${st.o}"/>`;
    g += p.map(o => o.q.flag
      ? `<circle cx="${o.x.toFixed(1)}" cy="${o.y.toFixed(1)}" r="3" style="fill:none;stroke:var(--risk);stroke-width:1.5px"/>`
      : `<circle cx="${o.x.toFixed(1)}" cy="${o.y.toFixed(1)}" r="${yr === cur ? 3 : 2}" style="fill:${st.c};opacity:${st.o}"/>`).join('');
  }
  svg.innerHTML = g + '<circle class="hl" r="6" visibility="hidden"/>';
  hover(svg, pts, out, o => `${fdate(o.q.t)} · ${IDX[key].name} ${nf(o.q[key], 3)} · temporada ${seasonLabel(o.yr, s0)}${o.q.flag ? ' · dato dudoso' : ''}`);
  const shown = seasons.slice(-5).reverse();
  legend.innerHTML = shown.map(yr => { const st = seasonColor(yr, cur, seasons); return `<span><i style="background:${st.c};opacity:${st.o}"></i>${seasonLabel(yr, s0)}</span>`; }).join('')
    + (seasons.length > 5 ? `<span>y ${seasons.length - 5} anteriores</span>` : '')
    + (pts0.some(p => p.flag) ? '<span><i style="background:var(--risk)"></i>dato dudoso (posible nube)</span>' : '');
}

// Current season over the range of earlier seasons.
export function historyChart(svg, out, series, band, key, s0, cur) {
  const now = series.filter(p => seasonOf(p.t, s0) === cur && !p.flag && isFinite(p[key]));
  if (!band.bins.length) return empty(svg, band.seasons < 2 ? 'Hacen falta al menos dos temporadas anteriores. Carga más historia.' : 'Aún sin datos suficientes.');
  const W = svg.clientWidth, H = svg.clientHeight, narrow = W < 520, m = { l: 36, r: 10, t: 10, b: 26 };
  const R = range([...band.bins.flatMap(b => [b.lo, b.hi]), ...now.map(p => p[key])]), x = sc(0, 365, m.l, W - m.r), y = sc(R.lo, R.hi, H - m.b, m.t);
  let g = '<g class="ax">';
  for (const v of R.ticks) g += el('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v) }) + el('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end' }, nf(v, 1));
  g = monthAxis(g, x, s0, H, narrow) + '</g>';
  // contiguous runs of bins become one filled shape each
  const runs = []; let run = [];
  for (const b of band.bins) { if (run.length && b.x - run[run.length - 1].x > 15.1) { runs.push(run); run = []; } run.push(b); }
  if (run.length) runs.push(run);
  for (const r of runs) {
    const up = r.map(b => ({ x: x(b.x), y: y(b.hi) })), dn = r.map(b => ({ x: x(b.x), y: y(b.lo) })).reverse();
    g += `<path d="${path(up.concat(dn))}Z" style="fill:var(--bandfill);stroke:none"/>`;
    if (r.length > 1) g += `<path d="${path(r.map(b => ({ x: x(b.x), y: y(b.med) })))}" style="fill:none;stroke:var(--prev);stroke-width:1.5px"/>`;
  }
  const p = now.map(q => ({ x: x((q.t - seasonStart(cur, s0)) / DAY), y: y(q[key]), q }));
  if (p.length > 1) g += `<path d="${path(p)}" style="fill:none;stroke:var(--acc);stroke-width:3.2px;stroke-linejoin:round"/>`;
  g += p.map(o => `<circle cx="${o.x.toFixed(1)}" cy="${o.y.toFixed(1)}" r="3.2" style="fill:var(--acc)"/>`).join('');
  svg.innerHTML = g + '<circle class="hl" r="6" visibility="hidden"/>';
  const near = d => band.bins.reduce((a, b) => Math.abs(b.x - d) < Math.abs(a.x - d) ? b : a, band.bins[0]);
  if (p.length) hover(svg, p, out, o => {
    const d = (o.q.t - seasonStart(cur, s0)) / DAY, b = near(d);
    const rel = Math.abs(b.x - d) > 12 ? '' : o.q[key] > b.hi ? ' · sobre el rango histórico' : o.q[key] < b.lo ? ' · bajo el rango histórico' : ' · dentro del rango histórico';
    return `${fdate(o.q.t)} · ${IDX[key].name} ${nf(o.q[key], 3)}${rel}${rel ? ` (${nf(b.lo, 2)} a ${nf(b.hi, 2)})` : ''}`;
  });
  else { svg.onpointerdown = svg.onpointermove = null; out.textContent = 'Todavía no hay imágenes despejadas de esta temporada.'; }
}

// Weekly radar index (line) with weekly rain (bars).
export function moistChart(svg, out, wk) {
  const has = wk.filter(w => w.v != null);
  if (has.length < 2) return empty(svg, 'Aún sin pasadas de radar suficientes.');
  const W = svg.clientWidth, H = svg.clientHeight, m = { l: 36, r: 10, t: 10, b: 26 };
  const t0 = wk[0].t, t1 = wk[wk.length - 1].t, x = sc(t0, t1, m.l, W - m.r), y = sc(0, 100, H - m.b, m.t);
  let g = '<g class="ax">';
  for (const v of [0, 25, 50, 75, 100]) g += el('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v) }) + el('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end' }, v);
  const y0 = new Date(t0).getUTCFullYear(), y1 = new Date(t1).getUTCFullYear(), every = (y1 - y0) > 6 ? 2 : 1;
  for (let yy = y0; yy <= y1 + 1; yy++) { const t = Date.UTC(yy, 0, 1); if (t < t0 || t > t1 || (yy - y0) % every) continue; g += el('line', { x1: x(t), x2: x(t), y1: m.t, y2: H - m.b }) + el('text', { x: x(t) + 3, y: H - 8 }, yy); }
  g += '</g>';
  const rmax = Math.max(1, ...wk.map(w => w.r)), rh = (H - m.b - m.t) * .32, bw = Math.max(1.2, (x(t0 + 7 * DAY) - x(t0)) * .8);
  g += wk.filter(w => w.r > 0).map(w => { const h = w.r / rmax * rh; return `<rect x="${(x(w.t) - bw / 2).toFixed(1)}" y="${(H - m.b - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" style="fill:var(--water);opacity:.5"/>`; }).join('');
  // break the line where weeks are missing
  let seg = [], d = '';
  for (const w of wk) { if (w.v == null) { if (seg.length > 1) d += path(seg); seg = []; } else seg.push({ x: x(w.t), y: y(w.v) }); }
  if (seg.length > 1) d += path(seg);
  g += `<path d="${d}" style="fill:none;stroke:var(--acc);stroke-width:2.4px;stroke-linejoin:round"/>`;
  svg.innerHTML = g + '<circle class="hl" r="6" visibility="hidden"/>';
  hover(svg, has.map(w => ({ x: x(w.t), y: y(w.v), w })), out, o => `semana del ${fdate(o.w.t)} · índice ${o.w.v} · lluvia ${nf(o.w.r)} mm`);
}
