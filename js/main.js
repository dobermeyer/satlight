// Map screen: location, drawing, saved properties, backup.
import * as S from './store.js';
import { areaHa, bboxOf, center, nf, MES } from './analysis.js';
import { TYPES, typeOf, guessType } from './deep.js';
import { baseLayer, labelLayer, latlngs } from './map.js';
import { openProp, closeProp, propChanged } from './view.js';

const $ = s => document.querySelector(s);
let map, props = [], shapes = new Map(), me = null, meAcc = null, watchId = null, follow = false;
let draw = null, editing = null;

/* ---------- helpers ---------- */
let toastT;
function toast(msg, ms = 3500) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms); }
const sheet = (id, on) => { $(id).hidden = !on; };
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => { b.closest('.sheet').hidden = true; });

/* ---------- map ---------- */
function initMap() {
  map = L.map('map', { zoomControl: false });
  baseLayer().addTo(map); labelLayer().addTo(map);
  let v = null; try { v = JSON.parse(localStorage.getItem('sl.view')); } catch {}
  if (v) map.setView([v[0], v[1]], v[2]); else { map.setView([-34.5, -71.2], 8); locate(); }
  map.on('moveend', () => { const c = map.getCenter(); try { localStorage.setItem('sl.view', JSON.stringify([c.lat, c.lng, map.getZoom()])); } catch {} });
  map.on('click', e => { if (draw) addVertex(e.latlng); });
  map.on('dragstart', () => { follow = false; $('#btn-loc').classList.remove('on'); });
}

function locate() {
  if (!navigator.geolocation) return toast('Este navegador no entrega ubicación.');
  follow = true; $('#btn-loc').classList.add('on');
  if (me) map.setView(me.getLatLng(), Math.max(map.getZoom(), 16));
  if (watchId != null) return;
  watchId = navigator.geolocation.watchPosition(p => {
    const ll = [p.coords.latitude, p.coords.longitude];
    if (!me) {
      meAcc = L.circle(ll, { radius: p.coords.accuracy, color: '#2a7fff', weight: 1, fillOpacity: .12, interactive: false }).addTo(map);
      me = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), interactive: false, keyboard: false }).addTo(map);
    } else { me.setLatLng(ll); meAcc.setLatLng(ll).setRadius(p.coords.accuracy); }
    if (follow) { map.setView(ll, Math.max(map.getZoom(), 16)); follow = false; }
  }, e => {
    navigator.geolocation.clearWatch(watchId); watchId = null; $('#btn-loc').classList.remove('on');
    toast(e.code === 1 ? 'Ubicación bloqueada. Actívala para este sitio en los ajustes de Safari.' : 'No se pudo obtener la ubicación.');
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
}

/* ---------- saved shapes ---------- */
function drawShapes() {
  shapes.forEach(l => l.remove()); shapes.clear();
  for (const p of props) {
    const l = L.polygon(latlngs(p.ring), { color: '#fff', weight: 2.5, fillColor: '#5cc281', fillOpacity: .18 }).addTo(map);
    l.bindTooltip(p.name, { permanent: true, direction: 'center', className: 'plabel' });
    l.on('click', e => { if (draw) { addVertex(e.latlng); return; } show(p); });
    shapes.set(p.id, l);
  }
  $('#n-props').textContent = props.length;
}
async function reload() { props = (await S.listProps()).sort((a, b) => (b.created || '').localeCompare(a.created || '')); drawShapes(); }

function show(p) {
  sheet('#sheet-list', false);
  $('#scr-prop').hidden = false; $('#scr-map').hidden = true;
  history.pushState({ p: p.id }, '', '#propiedad');
  openProp(p);
}
function backToMap() {
  closeProp();
  $('#scr-prop').hidden = true; $('#scr-map').hidden = false;
  map.invalidateSize();
}
window.addEventListener('popstate', () => { if (!$('#scr-prop').hidden) backToMap(); });
$('#p-back').onclick = () => history.back();

/* ---------- drawing ---------- */
function startDraw() {
  draw = { pts: [], marks: [], shape: L.polygon([], { color: '#fff', weight: 3, fillColor: '#5cc281', fillOpacity: .2, interactive: false }).addTo(map) };
  $('#fabs').hidden = true; $('#drawbar').hidden = false; updDraw();
}
function addVertex(ll) {
  const i = draw.pts.length;
  draw.pts.push([ll.lng, ll.lat]);
  const m = L.marker(ll, { draggable: true, icon: L.divIcon({ className: '', html: '<div class="vx"></div>', iconSize: [0, 0] }) }).addTo(map);
  m.on('drag', () => { const q = m.getLatLng(); draw.pts[i] = [q.lng, q.lat]; updDraw(); });
  draw.marks.push(m); updDraw();
}
function updDraw() {
  const n = draw.pts.length;
  draw.shape.setLatLngs(latlngs(draw.pts));
  $('#draw-done').disabled = n < 3; $('#draw-undo').disabled = !n;
  $('#draw-hint').textContent = n < 3 ? 'Toca el mapa en cada esquina' : 'Arrastra un punto para ajustarlo';
  $('#draw-ha').textContent = n >= 3 ? nf(areaHa(draw.pts), 1) + ' ha' : '';
}
function endDraw() {
  if (!draw) return;
  draw.marks.forEach(m => m.remove()); draw.shape.remove(); draw = null;
  $('#fabs').hidden = false; $('#drawbar').hidden = true;
}
$('#btn-draw').onclick = startDraw;
$('#draw-undo').onclick = () => { draw.pts.pop(); draw.marks.pop()?.remove(); updDraw(); };
$('#draw-cancel').onclick = endDraw;
$('#draw-done').onclick = () => openForm(null, draw.pts.map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]));

/* ---------- form ---------- */
const FIELDS = ['name', 'crop', 'variety', 'contact', 'water', 'notes'];
for (const id of ['#f-w0', '#f-w1']) $(id).innerHTML = MES.map((m, i) => `<option value="${i}">${m}</option>`).join('');

function openForm(p, ring) {
  editing = p ? { p } : { ring };
  const lat = center(bboxOf(p ? p.ring : ring))[1];
  $('#form-title').textContent = p ? 'Editar propiedad' : `Nueva propiedad · ${nf(areaHa(ring), 1)} ha`;
  for (const k of FIELDS) $('#f-' + k).value = p?.[k] || '';
  editing.lat = lat; editing.auto = !p;               // on a new property the type follows the crop name until it is picked by hand
  $('#f-type').value = p ? typeOf(p) : 'vina';
  $('#f-w0').value = p?.w0 ?? (lat < 0 ? 11 : 5);
  $('#f-w1').value = p?.w1 ?? (lat < 0 ? 2 : 8);
  $('#f-delete').hidden = !p;
  sheet('#sheet-form', true);
  if (!p) setTimeout(() => $('#f-name').focus(), 50);
}
// Default vigour window of a type; six months later north of the equator.
function typeWindow(t) { const sh = editing.lat < 0 ? 0 : 6, [a, b] = TYPES[t].w; $('#f-w0').value = (a + sh) % 12; $('#f-w1').value = (b + sh) % 12; }
$('#f-type').onchange = () => { editing.auto = false; typeWindow($('#f-type').value); };
$('#f-crop').oninput = () => { if (!editing?.auto) return; const t = guessType($('#f-crop').value); if (t !== $('#f-type').value) { $('#f-type').value = t; typeWindow(t); } };
$('#pform').onsubmit = async e => {
  e.preventDefault();
  const isNew = !editing.p;
  const p = isNew ? { id: S.newId(), ring: [...editing.ring, editing.ring[0]], created: new Date().toISOString(), years: 3 } : editing.p;
  for (const k of FIELDS) p[k] = $('#f-' + k).value.trim();
  p.w0 = +$('#f-w0').value; p.w1 = +$('#f-w1').value; p.type = $('#f-type').value;
  await S.saveProp(p); S.askPersist();
  sheet('#sheet-form', false);
  await reload();
  if (isNew) { endDraw(); show(p); } else propChanged(p);
};
$('#f-delete').onclick = async () => {
  const p = editing.p;
  if (!confirm(`¿Eliminar "${p.name}" y sus datos guardados?`)) return;
  await S.deleteProp(p.id);
  sheet('#sheet-form', false);
  await reload();
  if (!$('#scr-prop').hidden) history.back();
};
$('#p-edit').onclick = () => { const id = history.state?.p; const p = props.find(x => x.id === id); if (p) openForm(p, p.ring); };

/* ---------- list, export, import ---------- */
$('#btn-list').onclick = () => {
  $('#plist').innerHTML = props.length ? '' : '<p class="empty pad">Todavía no hay propiedades. Dibuja la primera en el mapa.</p>';
  for (const p of props) {
    const b = document.createElement('button'); b.className = 'pitem';
    const l = document.createElement('span'); const n = document.createElement('b'); n.textContent = p.name;
    const s = document.createElement('span'); s.className = 'small mute'; s.textContent = [p.crop, p.variety].filter(Boolean).join(' · ');
    l.append(n, s);
    const r = document.createElement('span'); r.className = 'mute'; r.textContent = nf(areaHa(p.ring), 1) + ' ha';
    b.append(l, r); b.onclick = () => show(p);
    $('#plist').append(b);
  }
  sheet('#sheet-list', true);
};
$('#btn-export').onclick = () => {
  if (!props.length) return;
  const blob = new Blob([JSON.stringify(S.toGeoJSON(props))], { type: 'application/geo+json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = `satlight-propiedades-${new Date().toISOString().slice(0, 10)}.geojson`;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
$('#in-import').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const list = S.fromGeoJSON(JSON.parse(await f.text()));
    if (!list.length) throw 0;
    for (const p of list) await S.saveProp(p);
    await reload(); sheet('#sheet-list', false);
    const bb = bboxOf(list.flatMap(p => p.ring)); map.fitBounds([[bb[1], bb[0]], [bb[3], bb[2]]], { padding: [40, 40] });
    toast(`${list.length} ${list.length === 1 ? 'propiedad importada' : 'propiedades importadas'}`);
  } catch { sheet('#sheet-list', false); toast('El archivo no tiene polígonos que se puedan leer.'); }
};

/* ---------- start ---------- */
$('#btn-loc').onclick = locate;
initMap();
reload();
if (location.hash) history.replaceState(null, '', location.pathname);
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
