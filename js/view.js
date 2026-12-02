// Property screen: loads satellite data in stages, caches it, and draws the analysis.
import * as F from './fetch.js';
import * as A from './analysis.js';
import * as C from './charts.js';
import { getData, putData, saveProp } from './store.js';
import { baseLayer, latlngs, ZCOL, ZNAME } from './map.js';
import { openShare } from './share.js';

const $ = s => document.querySelector(s);
const { DAY, nf } = A;
const KINDS = ['s2', 's1', 'wx', 'zones', 'photos'];
let st = null, zmap = null, zshape = null, zimg = null, drawT = 0;

/* ---------- open / close ---------- */
export async function openProp(prop) {
  closeProp();
  const bb = A.bboxOf(prop.ring), [lon, lat] = A.center(bb), s0 = lat < 0 ? 6 : 0;
  const s = st = {
    prop, bb, lon, lat, s0, cur: A.seasonOf(Date.now(), s0), ha: A.areaHa(prop.ring),
    ac: new AbortController(), s2: {}, s1: {}, wx: null, zones: null, photos: {},
    idx: 'ndvi', layer: 'zones', done: 0, total: 0, rdone: 0, rtotal: 0, phase: '', series: [],
  };
  header(); $('#scr-prop').scrollTop = 0;
  const got = await Promise.all(KINDS.map(k => getData(prop.id, k).catch(() => null)));
  if (st !== s) return;
  KINDS.forEach((k, i) => { if (got[i]) s[k] = got[i]; });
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

async function doZones(s, q, signal) {
  const { w0, w1 } = s.prop, series = A.buildSeries(s.s2), flagged = new Set(series.filter(p => p.flag).map(p => p.d));
  const cand = Object.entries(s.s2).filter(([, r]) => r.ndvi != null && !flagged.has(r.d) && A.inWindow(A.T(r.d), w0, w1))
    .map(([id, r]) => ({ id, ...r, yr: A.seasonOf(A.T(r.d), s.s0) }));
  const yrs = [...new Set(cand.map(r => r.yr))].sort((a, b) => b - a).filter(yr => cand.filter(r => r.yr === yr).length >= 3).slice(0, 2);
  if (!yrs.length) { s.zones = { none: 1 }; return render(); }
  const pick = yr => { const a = cand.filter(r => r.yr === yr).sort((x, y) => x.d < y.d ? -1 : 1), z = a.filter(r => !r.bad); return thin(z.length >= 3 ? z : a, 10); };
  const sel = yrs.map(pick);
  const [kx, ky] = A.mPerDeg(s.lat), wm = (s.bb[2] - s.bb[0]) * kx, hm = (s.bb[3] - s.bb[1]) * ky;
  const W = Math.max(4, Math.min(240, Math.round(wm / 10))), H = Math.max(4, Math.min(240, Math.round(hm / 10)));
  const sig = [w0, w1, W, H, ...sel.flat().map(r => r.id)].join('|');
  if (s.zones?.sig === sig) return;
  const { mask, n } = A.gridMask(s.prop.ring, s.bb, W, H);
  if (n < 40) { s.zones = { tiny: 1, sig }; return render(); }
  s.phase = 'Calculando zonas'; status();
  const grids = await Promise.all(sel.map(a => Promise.all(a.map(r => q.add(() => F.s2grid(r.id, r.pb, s.bb, W, H, signal)).catch(() => null)))));
  if (st !== s || signal.aborted) return;
  const gA = grids[0].filter(Boolean), gB = (grids[1] || []).filter(Boolean);
  if (!gA.length) return;
  const z = A.zones(gA, gB, mask, W, H, (wm / W) * (hm / H) / 1e4);
  s.zones = { sig, W, H, bb: s.bb, yrs, nA: gA.length, nB: gB.length, ...z };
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
  const s = st, z = s.zones, body = $('#z-body'), lab = yr => A.seasonLabel(yr, s.s0);
  const win = `${A.MES[s.prop.w0]} a ${A.MES[s.prop.w1]}`;
  zimg?.remove(); zimg = null;
  if (!z || z.none || z.tiny) {
    body.innerHTML = `<p class="empty">${!z ? 'Las zonas aparecen cuando termina la carga de las dos últimas temporadas.' : z.tiny ? 'La propiedad es muy pequeña para separar zonas con pixeles de 10 m.' : `No hay al menos tres imágenes despejadas entre ${win} en ninguna temporada cargada.`}</p>`;
    return;
  }
  if (s.layer !== 'none') zimg = L.imageOverlay(overlayURL(z, s.layer), [[z.bb[1], z.bb[0]], [z.bb[3], z.bb[2]]], { className: 'pix', opacity: .8, interactive: false }).addTo(zmap);
  const two = z.yrs.length > 1;
  body.innerHTML = `<div class="tscroll"><table><tr><th>Zona</th><th>Superficie</th><th>NDVI ${lab(z.yrs[0])}</th>${two ? `<th>NDVI ${lab(z.yrs[1])}</th>` : ''}</tr>`
    + [3, 2, 1].map(k => { const r = z.zs[k - 1]; return `<tr><td><i class="sw" style="background:var(--z${k})"></i>${ZNAME[k]}</td><td>${nf(r.ha, 1)} ha</td><td>${nf(r.a, 2)}</td>${two ? `<td>${nf(r.b, 2)}</td>` : ''}</tr>`; }).join('')
    + `</table></div><p class="small mute">Promedio de ${z.nA} imágenes de ${win} ${lab(z.yrs[0])}${two ? ` y ${z.nB} de ${lab(z.yrs[1])}` : ''}; el campo se divide en tercios.`
    + (z.same != null ? ` El ${nf(z.same * 100)}% de los puntos quedó en el mismo tercio en las dos temporadas (r = ${nf(z.r, 2)}).` : ' Con una sola temporada no se puede saber si las zonas son estables.')
    + ' Los caminos interiores y el borde pueden aparecer como zona baja.</p>';
}

function readout(ll) {
  const z = st?.zones, out = $('#z-read');
  if (!z?.zone) return;
  const c = Math.floor((ll.lng - z.bb[0]) / (z.bb[2] - z.bb[0]) * z.W), r = Math.floor((z.bb[3] - ll.lat) / (z.bb[3] - z.bb[1]) * z.H), i = r * z.W + c;
  if (c < 0 || r < 0 || c >= z.W || r >= z.H || !z.zone[i]) { out.textContent = 'Fuera del área analizada.'; return; }
  out.textContent = `Zona ${ZNAME[z.zone[i]].toLowerCase()} · NDVI ${nf(z.mA[i], 2)} (${A.seasonLabel(z.yrs[0], st.s0)})` + (z.mB && !isNaN(z.mB[i]) ? ` · ${nf(z.mB[i], 2)} (${A.seasonLabel(z.yrs[1], st.s0)})` : '');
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
seg('#p-years', 'y', async v => { st.prop.years = +v; await saveProp(st.prop); restart(); });
new ResizeObserver(() => { if (st) schedule(); }).observe($('#ch-season'));
$('#p-share').onclick = () => { if (st) openShare(st); };
