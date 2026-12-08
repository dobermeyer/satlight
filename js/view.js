// Property screen: loads satellite data in stages, caches it, and draws the analysis.
import * as F from './fetch.js';
import * as A from './analysis.js';
import * as C from './charts.js';
import * as D from './deep.js';
import { getData, putData, saveProp } from './store.js';
import { baseLayer, latlngs, ZCOL, ZNAME } from './map.js';
import { openShare } from './share.js';

const $ = s => document.querySelector(s);
const { DAY, nf } = A;
const KINDS = ['s2', 's1', 'wx', 'zones', 'photos', 'comps'];
let st = null, zmap = null, zshape = null, zimg = null, drawT = 0;

/* ---------- open / close ---------- */
export async function openProp(prop) {
  closeProp();
  const bb = A.bboxOf(prop.ring), [lon, lat] = A.center(bb), s0 = lat < 0 ? 6 : 0;
  const s = st = {
    prop, bb, lon, lat, s0, cur: A.seasonOf(Date.now(), s0), ha: A.areaHa(prop.ring),
    ac: new AbortController(), s2: {}, s1: {}, wx: null, zones: null, photos: {}, comps: null, px: null, ready: false,
    idx: 'ndvi', layer: 'zones', done: 0, total: 0, rdone: 0, rtotal: 0, phase: '', series: [],
  };
  header(); $('#scr-prop').scrollTop = 0;
  const got = await Promise.all(KINDS.map(k => getData(prop.id, k).catch(() => null)));
  if (st !== s) return;
  KINDS.forEach((k, i) => { if (got[i]) s[k] = got[i]; });
  s.ready = Object.values(s.s2).some(r => r.ndvi != null);     // something saved from an earlier visit
  setupMap(); render();
  load(s);
}
export function closeProp() { if (st) { st.ac.abort(); st.q?.clear(); st = null; } }
export function propChanged(p) {            // after an edit
  if (!st || st.prop.id !== p.id) return;
  st.prop = p; header(); restart();
}
function restart() { const s = st; s.ac.abort(); s.q?.clear(); s.ac = new AbortController(); load(s); }

function header() {
  const p = st.prop;
  $('#p-name').textContent = p.name;
  $('#p-sub').textContent = [nf(st.ha, 1) + ' ha', p.crop, p.variety].filter(Boolean).join(' · ');
  document.querySelectorAll('#p-years button').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.y === (p.years || 3))));
  document.querySelectorAll('#p-type button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.t === D.typeOf(p))));
}
function status(txt) {
  if (!st) return;
  const s = st, tot = s.total + s.rtotal, dn = s.done + s.rdone;
  $('#p-status').textContent = txt ?? `${s.phase}${s.total ? ` · ópticas ${s.done}/${s.total}` : ''}${s.rtotal ? ` · radar ${s.rdone}/${s.rtotal}` : ''}`;
  $('#p-bar').style.width = (txt && !s.loading ? 100 : tot ? Math.round(dn / tot * 100) : 3) + '%';
}

/* ---------- staged loading ---------- */
const expectedPx = (s, res) => s.ha * 1e4 / (res * res);

async function load(s) {
  const { prop } = s, signal = s.ac.signal, q = s.q = new F.Queue(8), ring = prop.ring, live = () => st === s && !signal.aborted;
  const years = prop.years || 3;
  const from = A.iso(Math.max(Date.UTC(2016, 0, 1), A.seasonStart(s.cur - years, s.s0))), to = A.iso(Date.now());
  s.loading = true; s.done = s.total = s.rdone = s.rtotal = 0; s.phase = 'Buscando imágenes'; status();
  const save = k => putData(prop.id, k, s[k]).catch(() => {});
  const tick = () => { status(); schedule(); };

  // weather: one call for the whole period
  const wxTo = A.iso(Date.now() - 6 * DAY);
  if (!(s.wx && s.wx.from <= from && s.wx.to >= A.iso(Date.now() - 9 * DAY)))
    F.weather(s.lat, s.lon, from, wxTo, signal).then(w => { if (!live()) return; s.wx = { ...w, from, to: wxTo }; save('wx'); schedule(); }).catch(() => {});

  let scenes;
  try { scenes = await F.search('sentinel-2-l2a', s.bb, from, to, signal); }
  catch { if (live()) { s.loading = false; status('Sin conexión. Se muestra lo guardado.'); } return; }
  if (!live()) return;

  const clean = new Set(Object.values(s.s2).filter(r => r.ndvi != null).map(r => r.d));
  const minPx = .8 * expectedPx(s, 20);
  async function oneS2(sc) {
    if (clean.has(sc.d)) { s.s2[sc.id] = { d: sc.d, dup: 1 }; return; }
    const c = await F.s2clouds(sc.id, ring, signal);
    if (c.n < minPx) { s.s2[sc.id] = { d: sc.d, part: 1 }; return; }
    if (c.bad > .05) { s.s2[sc.id] = { d: sc.d, bad: +c.bad.toFixed(3) }; return; }
    const v = await F.s2indices(sc.id, sc.pb, ring, signal);
    s.s2[sc.id] = { d: sc.d, pb: sc.pb, bad: +c.bad.toFixed(3), n: v.n, ndvi: v.ndvi, ndmi: v.ndmi, ndre: v.ndre, sd: v.sd };
    clean.add(sc.d);
  }
  s.fail = 0;
  const run = (list, fn, count) => Promise.all(list.map(x => q.add(() => fn(x)).catch(() => { s.fail++; }).then(() => {
    if (!live()) return;
    s[count]++; tick();
    if ((s.done + s.rdone) % 40 === 0) save(count === 'done' ? 's2' : 's1');
  })));

  const todo = scenes.filter(x => !(x.id in s.s2) && (x.cc == null || x.cc < 85)).sort((a, b) => a.d < b.d ? 1 : -1);
  const recent = A.iso(A.seasonStart(s.cur - 2, s.s0));
  const p1 = todo.filter(x => x.d >= recent), p2 = todo.filter(x => x.d < recent);
  s.total = todo.length; s.phase = 'Cargando'; status();

  await run(p1, oneS2, 'done'); if (!live()) return; await save('s2');
  await doZones(s, q, signal); if (!live()) return;
  await doPhotos(s, q, signal, s.cur - 2); if (!live()) return;
  await run(p2, oneS2, 'done'); if (!live()) return; await save('s2');
  s.ready = true; render();
  await doComps(s, q, signal); if (!live()) return;
  await doPhotos(s, q, signal, -Infinity); if (!live()) return;

  // radar
  try {
    const passes = await F.search('sentinel-1-rtc', s.bb, from, to, signal);
    if (!live()) return;
    const rt = passes.filter(x => !(x.id in s.s1)).sort((a, b) => a.d < b.d ? 1 : -1), minR = .8 * expectedPx(s, 10);
    s.rtotal = rt.length; status();
    await run(rt, async x => { const v = await F.s1vv(x.id, ring, signal); s.s1[x.id] = { d: x.d, orbit: x.orbit, db: v.n >= minR ? v.db : null }; }, 'rdone');
    if (!live()) return; await save('s1');
  } catch {}
  if (!live()) return;
  s.loading = false; render();
  status(`${s.series.length} imágenes despejadas · ${Object.values(s.s1).filter(r => r.db != null).length} pasadas de radar${s.fail ? ` · ${s.fail} sin respuesta, se reintentan al volver a abrir` : ''}`);
}

// Up to n items spread evenly through a list.
const thin = (a, n) => a.length <= n ? a : Array.from({ length: n }, (_, i) => a[Math.round(i * (a.length - 1) / (n - 1))]);

// Scenes that count for per-pixel work: the clear, undoubted dates of the series.
function okScenes(s) {
  const good = new Set(A.buildSeries(s.s2).filter(p => !p.flag).map(p => p.d));
  return Object.entries(s.s2).filter(([, r]) => r.ndvi != null && r.ndvi <= 1 && good.has(r.d)).map(([id, r]) => ({ id, ...r, t: A.T(r.d) }));
}
// Annual crops: each crop with its clear scenes close to the peak, oldest first.
function cycleGroups(s) {
  const recs = okScenes(s);
  return D.cropCycles(A.buildSeries(s.s2), s.s0).cycles.filter(c => c.main).map(c => {
    const d = new Date(c.tp);
    return { yr: c.yr, lab: `${A.MES[d.getUTCMonth()]} ${d.getUTCFullYear()}`,
      scenes: recs.filter(r => r.t >= (c.t0 ?? -Infinity) && r.t <= (c.t1 ?? Infinity) && r.ndvi >= .9 * c.peak).sort((x, y) => Math.abs(x.t - c.tp) - Math.abs(y.t - c.tp)) };
  }).filter(g => g.scenes.length);
}
// Permanent crops: each complete season with its clear scenes inside the vigour window, oldest first.
function seasonGroups(s) {
  const { w0, w1 } = s.prop, full = new Set(D.seasonStats(A.buildSeries(s.s2), s.s0, w0, w1).filter(r => r.full).map(r => r.yr)), by = new Map();
  for (const r of okScenes(s)) { if (!A.inWindow(r.t, w0, w1)) continue; const yr = A.seasonOf(r.t, s.s0); if (full.has(yr)) (by.get(yr) || by.set(yr, []).get(yr)).push(r); }
  return [...by].sort((a, b) => a[0] - b[0]).map(([yr, a]) => { a.sort((x, y) => x.t - y.t); const z = a.filter(r => !r.bad); return { yr, lab: A.seasonLabel(yr, s.s0), scenes: thin(z.length >= 3 ? z : a, 4) }; });
}
function geo(s) {
  const [kx, ky] = A.mPerDeg(s.lat), wm = (s.bb[2] - s.bb[0]) * kx, hm = (s.bb[3] - s.bb[1]) * ky;
  const W = Math.max(4, Math.min(240, Math.round(wm / 10))), H = Math.max(4, Math.min(240, Math.round(hm / 10)));
  return { W, H, pxHa: (wm / W) * (hm / H) / 1e4 };
}

// One mean-NDVI grid per season (or per crop), kept for the change map and the canopy-age reading.
async function doComps(s, q, signal) {
  const type = D.typeOf(s.prop), { W, H, pxHa } = geo(s), base = [type, s.prop.w0, s.prop.w1, W, H].join('|');
  const want = (type === 'anual' ? cycleGroups(s).slice(-8).map(g => ({ ...g, scenes: g.scenes.slice(0, 2) })) : seasonGroups(s)).map(g => ({ ...g, sig: g.scenes.map(r => r.id).join(',') }));
  const same = s.comps?.base === base, old = new Map(same ? s.comps.items.map(i => [i.sig, i]) : []);
  if (same && want.length === s.comps.items.length && want.every((g, i) => s.comps.items[i].sig === g.sig)) return;
  const { mask, n } = A.gridMask(s.prop.ring, s.bb, W, H);
  if (n < 40) { s.comps = { base, type, tiny: 1, items: [] }; return; }
  s.phase = 'Comparando temporadas'; status();
  const items = await Promise.all(want.map(async g => {
    if (old.has(g.sig)) return old.get(g.sig);
    const grids = (await Promise.all(g.scenes.map(r => q.add(() => F.s2grid(r.id, r.pb, s.bb, W, H, signal)).catch(() => null)))).filter(Boolean);
    return grids.length ? { sig: g.sig, yr: g.yr, lab: g.lab, g: A.meanGrid(grids, mask) } : null;
  }));
  if (st !== s || signal.aborted) return;
  s.comps = { base, type, W, H, bb: s.bb, pxHa, mask, items: items.filter(Boolean) }; s.px = null;
  putData(s.prop.id, 'comps', s.comps).catch(() => {});
  s.phase = 'Cargando'; render();
}

async function doZones(s, q, signal) {
  if (D.typeOf(s.prop) === 'anual') return doZonesAnnual(s, q, signal);
  const { w0, w1 } = s.prop, series = A.buildSeries(s.s2), flagged = new Set(series.filter(p => p.flag).map(p => p.d));
  const cand = Object.entries(s.s2).filter(([, r]) => r.ndvi != null && !flagged.has(r.d) && A.inWindow(A.T(r.d), w0, w1))
    .map(([id, r]) => ({ id, ...r, yr: A.seasonOf(A.T(r.d), s.s0) }));
  const yrs = [...new Set(cand.map(r => r.yr))].sort((a, b) => b - a).filter(yr => cand.filter(r => r.yr === yr).length >= 3).slice(0, 2);
  if (!yrs.length) { s.zones = { none: 1 }; return render(); }
  const pick = yr => { const a = cand.filter(r => r.yr === yr).sort((x, y) => x.d < y.d ? -1 : 1), z = a.filter(r => !r.bad); return thin(z.length >= 3 ? z : a, 10); };
  return zonesFrom(s, q, signal, yrs.map(pick), yrs, null, [w0, w1]);
}
async function doZonesAnnual(s, q, signal) {
  const g = cycleGroups(s).slice(-2).reverse();
  if (!g.length) { s.zones = { none: 1, anual: 1 }; return render(); }
  return zonesFrom(s, q, signal, g.map(x => x.scenes.slice(0, 6)), g.map(x => x.yr), g.map(x => x.lab), ['anual']);
}
// sel: scenes of the latest group and of the one before; labs: names of the groups when they are not seasons.
async function zonesFrom(s, q, signal, sel, yrs, labs, key) {
  const [kx, ky] = A.mPerDeg(s.lat), wm = (s.bb[2] - s.bb[0]) * kx, hm = (s.bb[3] - s.bb[1]) * ky;
  const W = Math.max(4, Math.min(240, Math.round(wm / 10))), H = Math.max(4, Math.min(240, Math.round(hm / 10)));
  const sig = [...key, W, H, ...sel.flat().map(r => r.id)].join('|');
  if (s.zones?.sig === sig) return;
  const { mask, n } = A.gridMask(s.prop.ring, s.bb, W, H);
  if (n < 40) { s.zones = { tiny: 1, sig }; return render(); }
  s.phase = 'Calculando zonas'; status();
  const grids = await Promise.all(sel.map(a => Promise.all(a.map(r => q.add(() => F.s2grid(r.id, r.pb, s.bb, W, H, signal)).catch(() => null)))));
  if (st !== s || signal.aborted) return;
  const gA = grids[0].filter(Boolean), gB = (grids[1] || []).filter(Boolean);
  if (!gA.length) return;
  const z = A.zones(gA, gB, mask, W, H, (wm / W) * (hm / H) / 1e4);
  s.zones = { sig, W, H, bb: s.bb, yrs, labs, nA: gA.length, nB: gB.length, ...z };
  putData(s.prop.id, 'zones', s.zones).catch(() => {});
  s.phase = 'Cargando'; render();
}

async function doPhotos(s, q, signal, minYr) {
  const { w0, w1 } = s.prop, by = new Map();
  for (const [id, r] of Object.entries(s.s2)) {
    if (r.ndvi == null) continue;
    const yr = A.seasonOf(A.T(r.d), s.s0);
    if (yr >= minYr && !s.photos[yr]) (by.get(yr) || by.set(yr, []).get(yr)).push({ id, ...r });
  }
  if (!by.size) return;
  const box = A.padBox(s.bb, .25), [kx, ky] = A.mPerDeg(s.lat), ar = ((box[2] - box[0]) * kx) / ((box[3] - box[1]) * ky);
  const W = ar >= 1 ? 512 : Math.round(512 * ar), H = ar >= 1 ? Math.round(512 / ar) : 512;
  await Promise.all([...by].map(([yr, a]) => {
    const inW = a.filter(r => A.inWindow(A.T(r.d), w0, w1)), pool = inW.length ? inW : a;
    const best = Math.min(...pool.map(r => r.bad || 0)), c = pool.filter(r => (r.bad || 0) === best).sort((x, y) => x.d < y.d ? -1 : 1);
    const r = c[c.length >> 1];
    return q.add(() => F.s2photo(r.id, box, W, H, signal)).then(url => { s.photos[yr] = { d: r.d, url, box }; }).catch(() => {});
  }));
  if (st !== s || signal.aborted) return;
  putData(s.prop.id, 'photos', s.photos).catch(() => {});
  render();
}

/* ---------- drawing ---------- */
function schedule() { if (!drawT) drawT = setTimeout(() => { drawT = 0; render(); }, 900); }

function render() {
  if (!st) return;
  const s = st, { w0, w1 } = s.prop;
  s.series = A.buildSeries(s.s2);
  $('#s-desc').textContent = C.IDX[s.idx].desc;
  C.seasonChart($('#ch-season'), $('#r-season'), $('#lg-season'), s.series, s.idx, s.s0, s.cur);
  s.band = A.historyBand(s.series, s.idx, s.s0, s.cur);
  C.historyChart($('#ch-hist'), $('#r-hist'), s.series, s.band, s.idx, s.s0, s.cur);

  s.an = analyse(s); renderDeep();

  const sc = A.scorecard(s.series, s.s0, w0, w1);
  $('#t-score').innerHTML = '<tr><th>Temporada</th><th>Imágenes</th><th>Vigor máx.</th><th>Fecha</th><th>Vigor en ventana</th><th>Uniformidad</th></tr>'
    + (sc.map(r => `<tr><td>${A.seasonLabel(r.yr, s.s0)}${r.yr === s.cur ? ' (en curso)' : ''}</td><td>${r.n}</td><td>${nf(r.peak, 2)}</td><td>${A.fdate(r.peakT).slice(0, -5)}</td><td>${nf(r.wmean, 2)}</td><td>${nf(r.wsd, 3)}</td></tr>`).join('')
      || '<tr><td colspan="6" class="mute">Aún sin imágenes despejadas.</td></tr>');

  const ph = Object.entries(s.photos).sort((a, b) => b[0] - a[0]), box = $('#photos');
  if (box.dataset.k !== ph.map(p => p[0] + p[1].d).join()) {
    box.dataset.k = ph.map(p => p[0] + p[1].d).join(); box.textContent = '';
    for (const [, p] of ph) {
      const f = document.createElement('figure'), i = new Image(), c = document.createElement('figcaption');
      i.src = p.url; i.alt = 'Foto satelital del ' + A.fdate(A.T(p.d)); c.textContent = A.fdate(A.T(p.d)); f.append(i, c); box.append(f);
    }
    if (!ph.length) box.innerHTML = '<p class="empty">Las fotos aparecen al terminar la primera carga.</p>';
  }

  s.wk = A.moisture(Object.values(s.s1), s.wx);
  C.moistChart($('#ch-moist'), $('#r-moist'), s.wk);

  $('#t-clima').innerHTML = '<tr><th>Temporada</th><th>Lluvia mm</th><th>ETo mm</th><th>Balance mm</th><th>Heladas</th><th>Días ≥32 °C</th><th>Grados-día</th></tr>'
    + (s.wx ? A.climate(s.wx, s.s0).map(r => `<tr><td>${A.seasonLabel(r.yr, s.s0)}${r.days < 355 ? ' (parcial)' : ''}</td><td>${nf(r.rain)}</td><td>${nf(r.et0)}</td><td>${nf(r.rain - r.et0)}</td><td>${r.frost}</td><td>${r.hot}</td><td>${nf(r.gdd)}</td></tr>`).join('')
      : '<tr><td colspan="7" class="mute">Cargando.</td></tr>');
  renderZones();
}

/* ---------- findings ---------- */
function analyse(s) {
  const type = D.typeOf(s.prop), cm = s.comps, ok = cm && cm.type === type && cm.items?.length >= 2, { w0, w1 } = s.prop;
  if (ok && s.px?.cm !== cm) {
    const a = [cm.items, cm.mask, cm.W, cm.H, cm.pxHa];
    if (type === 'anual') s.px = { cm, lp: D.lowPatches(...a) };
    else { const co = D.cohorts(...a); s.px = { cm, co, ch: D.pixelChange(...a, co?.skip) }; }
  }
  const px = ok ? s.px : null;
  if (type === 'anual') { const r = D.annualFindings({ series: s.series, s0: s.s0, cur: s.cur }); return { type, r, px, list: D.sortFindings([...r.findings, ...D.patchFindings(px?.lp)]) }; }
  const r = D.perennialFindings({ series: s.series, s0: s.s0, w0, w1, wx: s.wx, cur: s.cur, type, bare: px?.co?.bare });
  const cmp = type === 'vina' ? D.compareRows(REF, r.seasons, ok ? cm : null) : [];
  return { type, r, px, cmp, list: D.sortFindings([...D.compareFindings(REF, cmp, s.s0, s.ha), ...r.findings, ...D.changeFindings(px?.ch, s.s0), ...D.cohortFindings(px?.co, s.s0)]) };
}

// Colchagua reference: percentiles per summer, loaded once.
let REF = null;
fetch('data/colchagua.json').then(r => r.ok ? r.json() : null).then(j => { REF = j; if (st) schedule(); }).catch(() => {});

function renderCmp() {
  const s = st, rows = s.ready ? (s.an.cmp || []).filter(r => r.pv) : [], sec = $('#cmp-sec');
  sec.hidden = !rows.length; if (!rows.length) return;
  const L = rows[rows.length - 1], lab = yr => A.seasonLabel(yr, s.s0);
  const cls = x => !x ? '' : x.p <= 10 ? ' risk' : x.p <= 25 ? ' warn' : '';
  const tile = (x, name) => x ? `<div class="ctile${cls(x)}"><span>${name}</span><b>${D.pctLabel(x)}</b><i>percentil</i></div>` : '';
  const bar = x => x ? `<div class="ctrack${cls(x)}"><u></u><s style="left:${x.out < 0 ? 2 : x.out > 0 ? 98 : x.p}%"></s></div><em>${D.pctLabel(x)}</em>` : '–';
  $('#cmp-note').textContent = `Verano ${lab(L.yr)}: posición del cuartel entre los viñedos de Colchagua.`;
  $('#cmp-body').innerHTML = `<div class="ctiles">${tile(L.pv, 'Vigor')}${tile(L.pm, 'Agua en follaje')}${tile(L.pe, 'Uniformidad')}</div>`
    + '<div class="tscroll"><table class="ctab"><tr><th>Verano</th><th>Vigor</th><th>Agua</th><th>Uniformidad</th></tr>'
    + [...rows].reverse().map(r => `<tr><td>${lab(r.yr)}${r.weak ? ' ~' : ''}</td><td>${bar(r.pv)}</td><td>${bar(r.pm)}</td><td>${bar(r.pe)}</td></tr>`).join('')
    + '</table></div><p class="small mute">Percentil 50 es el centro del valle; la franja marca la mitad central de los viñedos. Percentil 10 quiere decir que 9 de cada 10 viñedos midieron más. La comparación es por cuartel: conviene dibujar un cuartel a la vez.'
    + (rows.some(r => r.weak) ? ' Los veranos con ~ tienen menos imágenes.' : '') + '</p>';
}

const LVL = { risk: 'Alerta', warn: 'Atención', good: 'Favorable', info: 'Dato' };
function renderDeep() {
  renderCmp();
  const s = st, a = s.an, box = $('#d-list'), extra = $('#d-extra'), lab = yr => A.seasonLabel(yr, s.s0);
  $('#d-more').hidden = (s.prop.years || 3) >= 11;
  if (!s.ready) { box.innerHTML = '<p class="empty">Los hallazgos aparecen al terminar la carga de imágenes.</p>'; extra.innerHTML = ''; $('#d-note').textContent = ''; return; }
  box.innerHTML = a.list.map(f => `<div class="find ${f.lvl}"><span class="tag">${LVL[f.lvl]}</span><b>${f.t}</b><p>${f.d}</p>${f.k ? `<p class="chk">En terreno: ${f.k}</p>` : ''}</div>`).join('');
  const d0 = s.series.length ? A.fdate(s.series[0].t) : '';
  if (a.type === 'anual') {
    const cy = [...a.r.cycles].reverse(), dt = (t, e) => t == null ? '–' : (e > 7 ? '~' : '') + A.fdate(t);
    $('#d-note').textContent = `${cy.filter(c => c.main).length} cultivos reconocidos desde el ${d0}.` + (a.px ? '' : s.loading ? ' Mapa de manchas en cálculo.' : '');
    extra.innerHTML = cy.length ? '<div class="tscroll"><table><tr><th>Temporada</th><th>Época</th><th>Desde</th><th>Máximo</th><th>Hasta</th><th>Días</th><th>NDVI máx.</th></tr>'
      + cy.map(c => `<tr${c.main ? '' : ' class="mute"'}><td>${lab(c.yr)}</td><td>${c.main ? c.kind : 'cubierta o maleza'}</td><td>${dt(c.t0, c.e0)}</td><td>${A.fdate(c.tp)}</td><td>${c.open ? 'en curso' : dt(c.t1, c.e1)}</td><td>${c.days}</td><td>${nf(c.peak, 2)}</td></tr>`).join('')
      + `</table></div><p class="small mute">Un ciclo es un período con NDVI sobre ${nf(a.r.thr, 2)}. Cuenta como cultivo si pasa de ${nf(a.r.mainT, 2)} y dura 45 días o más; el resto se anota como cubierta o maleza. Los umbrales salen del rango propio del campo (suelo ${nf(a.r.base, 2)}, máximo ${nf(a.r.top, 2)}). Las fechas con ~ tienen más de una semana de incertidumbre por nubes. Dos cultivos seguidos sin suelo descubierto entre medio se leen como uno.</p>` : '';
  } else {
    const F = a.r.seasons.filter(r => r.full).reverse(), rain = a.r.rain;
    $('#d-note').textContent = `${F.length} ${F.length === 1 ? 'temporada completa' : 'temporadas completas'} desde el ${d0}.` + (a.px ? '' : s.loading ? ' Mapa de cambio en cálculo.' : '');
    extra.innerHTML = F.length ? `<div class="tscroll"><table><tr><th>Temporada</th><th>Vigor ${A.MES[s.prop.w0]}–${A.MES[s.prop.w1]}</th><th>Agua en follaje</th><th>Lluvia 12 meses antes</th></tr>`
      + F.map(r => `<tr><td>${lab(r.yr)}</td><td>${nf(r.v, 2)}</td><td>${nf(r.m, 2)}</td><td>${rain.has(r.yr) ? nf(rain.get(r.yr)) + ' mm' : '–'}</td></tr>`).join('')
      + '</table></div><p class="small mute">Vigor y agua en follaje: NDVI y NDMI medios de la ventana de vigor. Lluvia: suma de los 12 meses que terminan al empezar la ventana, de datos modelados para la ubicación. Los hallazgos describen lo medido; las causas se confirman en terreno.</p>' : '';
  }
}

/* ---------- vigour map ---------- */
function setupMap() {
  if (!zmap) {
    zmap = L.map('zmap', { zoomControl: false, dragging: !L.Browser.mobile, scrollWheelZoom: false });
    baseLayer().addTo(zmap);
    zmap.on('click', e => readout(e.latlng));
  }
  zshape?.remove(); zimg?.remove(); zimg = null;
  zshape = L.polygon(latlngs(st.prop.ring), { color: '#fff', weight: 2, fill: false, interactive: false }).addTo(zmap);
  zmap.invalidateSize();
  zmap.fitBounds(zshape.getBounds(), { padding: [14, 14], animate: false });
  $('#z-read').textContent = 'Toca el mapa para ver el valor de un punto.';
}

const CCOL = { 1: [192, 88, 58], 2: [46, 125, 70], 3: [27, 106, 166] };
// Change layer: sectors that fell (1) or rose (2) against the rest, and those replanted within the record (3).
function changeURL(cm, px) {
  const c = document.createElement('canvas'); c.width = cm.W; c.height = cm.H;
  const x = c.getContext('2d'), im = x.createImageData(cm.W, cm.H), mark = px.lp?.mark || px.ch?.mark, skip = px.co?.skip;
  for (let i = 0; i < cm.mask.length; i++) {
    if (!cm.mask[i]) continue;
    const k = skip?.[i] ? 3 : mark?.[i] || 0;
    im.data.set(k ? [...CCOL[k], 235] : [240, 240, 240, 70], i * 4);
  }
  x.putImageData(im, 0, 0);
  return c.toDataURL();
}

function overlayURL(z, layer) {
  const c = document.createElement('canvas'); c.width = z.W; c.height = z.H;
  const x = c.getContext('2d'), im = x.createImageData(z.W, z.H), d = im.data;
  let lo = 0, hi = 1;
  if (layer === 'detail') { const v = [...z.mA].filter(q => !isNaN(q)).sort((a, b) => a - b); lo = A.pct(v, .02); hi = A.pct(v, .98); }
  for (let i = 0; i < z.zone.length; i++) {
    if (!z.zone[i]) continue;
    let rgb;
    if (layer === 'zones') rgb = ZCOL[z.zone[i]];
    else {
      const t = Math.min(1, Math.max(0, (z.mA[i] - lo) / (hi - lo || 1))), [a, b, u] = t < .5 ? [ZCOL[1], ZCOL[2], t * 2] : [ZCOL[2], ZCOL[3], t * 2 - 1];
      rgb = a.map((q, k) => Math.round(q + (b[k] - q) * u));
    }
    d.set([...rgb, 255], i * 4);
  }
  x.putImageData(im, 0, 0);
  return c.toDataURL();
}

function renderZones() {
  const s = st, z = s.zones, body = $('#z-body'), lab = (yr, i) => z?.labs?.[i] ?? A.seasonLabel(yr, s.s0);
  const anual = D.typeOf(s.prop) === 'anual', win = `${A.MES[s.prop.w0]} a ${A.MES[s.prop.w1]}`;
  zimg?.remove(); zimg = null;
  const px = s.an?.px, cm = px?.cm, bCh = $('#z-layer [data-l=change]');
  bCh.hidden = !cm; bCh.textContent = anual ? 'Manchas' : 'Cambio';
  if (s.layer === 'change' && !cm) { s.layer = 'zones'; document.querySelectorAll('#z-layer button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.l === 'zones'))); }
  if (s.layer === 'change') {
    zimg = L.imageOverlay(changeURL(cm, px), [[cm.bb[1], cm.bb[0]], [cm.bb[3], cm.bb[2]]], { className: 'pix', opacity: .85, interactive: false }).addTo(zmap);
    const sw = (k, t) => `<span><i class="sw" style="background:rgb(${CCOL[k]})"></i>${t}</span>`, it = cm.items;
    body.innerHTML = anual
      ? `<div class="legend">${sw(1, 'Bajo el 85% de la mediana en ' + px.lp.need + ' o más de ' + px.lp.n + ' cultivos')}</div><p class="small mute">Cada cultivo se mira en su momento de máximo vigor: ${it.map(i => i.lab).join(', ')}.</p>`
      : `<div class="legend">${sw(1, 'Perdió vigor frente al resto')}${sw(2, 'Ganó vigor')}${px.co?.groups.length ? sw(3, 'Follaje nuevo en el período') : ''}</div><p class="small mute">${px.ch ? `Compara ${px.ch.from.map(y => A.seasonLabel(y, s.s0)).join(' y ')} con ${px.ch.to.map(y => A.seasonLabel(y, s.s0)).join(' y ')}, ${win}. Cada temporada se centra en la mediana del campo, así que un año alto o bajo en todo el campo no cuenta como cambio. Se marcan diferencias de ${nf(D.CHANGE_T, 2)} de NDVI o más en manchas de al menos ${nf(Math.max(.15, px.ch.total * .01), 1)} ha.` : 'Hacen falta al menos dos temporadas completas.'}</p>`;
    return;
  }
  if (!z || z.none || z.tiny) {
    body.innerHTML = `<p class="empty">${!z ? 'Las zonas aparecen cuando termina la carga de las dos últimas temporadas.' : z.tiny ? 'La propiedad es muy pequeña para separar zonas con pixeles de 10 m.' : z.anual ? 'No se reconoce ningún cultivo en las temporadas cargadas.' : `No hay al menos tres imágenes despejadas entre ${win} en ninguna temporada cargada.`}</p>`;
    return;
  }
  if (s.layer !== 'none') zimg = L.imageOverlay(overlayURL(z, s.layer), [[z.bb[1], z.bb[0]], [z.bb[3], z.bb[2]]], { className: 'pix', opacity: .8, interactive: false }).addTo(zmap);
  const two = z.yrs.length > 1;
  body.innerHTML = `<div class="tscroll"><table><tr><th>Zona</th><th>Superficie</th><th>NDVI ${lab(z.yrs[0], 0)}</th>${two ? `<th>NDVI ${lab(z.yrs[1], 1)}</th>` : ''}</tr>`
    + [3, 2, 1].map(k => { const r = z.zs[k - 1]; return `<tr><td><i class="sw" style="background:var(--z${k})"></i>${ZNAME[k]}</td><td>${nf(r.ha, 1)} ha</td><td>${nf(r.a, 2)}</td>${two ? `<td>${nf(r.b, 2)}</td>` : ''}</tr>`; }).join('')
    + `</table></div><p class="small mute">${z.labs ? `Promedio de ${z.nA} imágenes en el máximo del cultivo de ${lab(z.yrs[0], 0)}${two ? ` y ${z.nB} en el de ${lab(z.yrs[1], 1)}` : ''}` : `Promedio de ${z.nA} imágenes de ${win} ${lab(z.yrs[0], 0)}${two ? ` y ${z.nB} de ${lab(z.yrs[1], 1)}` : ''}`}; el campo se divide en tercios.`
    + (z.same != null ? ` El ${nf(z.same * 100)}% de los puntos quedó en el mismo tercio las dos veces (r = ${nf(z.r, 2)}).` : ' Con una sola temporada no se puede saber si las zonas son estables.')
    + ' Los caminos interiores y el borde pueden aparecer como zona baja.</p>';
}

function readout(ll) {
  const z = st?.zones, out = $('#z-read'), px = st?.an?.px, cm = px?.cm;
  if (st?.layer === 'change' && cm) {
    const c = Math.floor((ll.lng - cm.bb[0]) / (cm.bb[2] - cm.bb[0]) * cm.W), r = Math.floor((cm.bb[3] - ll.lat) / (cm.bb[3] - cm.bb[1]) * cm.H), i = r * cm.W + c;
    if (c < 0 || r < 0 || c >= cm.W || r >= cm.H || !cm.mask[i]) { out.textContent = 'Fuera del área analizada.'; return; }
    out.textContent = cm.items.map(it => `${it.lab} ${isNaN(it.g[i]) ? '–' : nf(it.g[i], 2)}`).join(' · ');
    return;
  }
  if (!z?.zone) return;
  const c = Math.floor((ll.lng - z.bb[0]) / (z.bb[2] - z.bb[0]) * z.W), r = Math.floor((z.bb[3] - ll.lat) / (z.bb[3] - z.bb[1]) * z.H), i = r * z.W + c;
  if (c < 0 || r < 0 || c >= z.W || r >= z.H || !z.zone[i]) { out.textContent = 'Fuera del área analizada.'; return; }
  const zl = k => z.labs?.[k] ?? A.seasonLabel(z.yrs[k], st.s0);
  out.textContent = `Zona ${ZNAME[z.zone[i]].toLowerCase()} · NDVI ${nf(z.mA[i], 2)} (${zl(0)})` + (z.mB && !isNaN(z.mB[i]) ? ` · ${nf(z.mB[i], 2)} (${zl(1)})` : '');
}

/* ---------- controls ---------- */
function seg(id, attr, fn) {
  $(id).addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || !st) return;
    $(id).querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    fn(b.dataset[attr]);
  });
}
seg('#s-idx', 'i', v => { st.idx = v; render(); });
seg('#z-layer', 'l', v => { st.layer = v; renderZones(); });
seg('#p-years', 'y', async v => { st.prop.years = +v; st.ready = false; await saveProp(st.prop); restart(); });
seg('#p-type', 't', async v => { st.prop.type = v; await saveProp(st.prop); header(); render(); restart(); });
$('#d-more').onclick = async () => { if (!st) return; st.prop.years = 11; st.ready = false; await saveProp(st.prop); header(); restart(); };
new ResizeObserver(() => { if (st) schedule(); }).observe($('#ch-season'));
$('#p-share').onclick = () => { if (st) openShare(st); };
