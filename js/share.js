// Summary card (image) plus a short Spanish text, sent through the phone's share sheet.
import * as A from './analysis.js';
import { ZCOL, ZNAME } from './map.js';

const $ = s => document.querySelector(s);
const { nf } = A;
const INK = '#17201a', MUTE = '#5d6a61', LINE = '#dfe5e0', BAND = '#14321f', ACC = '#1f6b3b', PREV = '#a9b3ac';
const rgb = a => `rgb(${a.join(',')})`;
const FONT = (px, w = 400) => `${w} ${px}px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif`;
const img = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });

function relation(s) {
  const last = [...s.series].reverse().find(p => !p.flag);
  if (!last) return { last: null, txt: '' };
  const b = A.historyBand(s.series, 'ndvi', s.s0, s.cur);
  if (A.seasonOf(last.t, s.s0) !== s.cur || !b.bins.length) return { last, txt: '' };
  const d = (last.t - A.seasonStart(s.cur, s.s0)) / A.DAY, bin = b.bins.reduce((a, q) => Math.abs(q.x - d) < Math.abs(a.x - d) ? q : a, b.bins[0]);
  if (Math.abs(bin.x - d) > 12) return { last, txt: '' };
  const pos = last.ndvi > bin.hi ? 'sobre el' : last.ndvi < bin.lo ? 'bajo el' : 'dentro del';
  return { last, txt: `${pos} rango de las ${bin.n} temporadas anteriores para esta fecha (${nf(bin.lo, 2)} a ${nf(bin.hi, 2)})` };
}

function summaryText(s, rel) {
  const p = s.prop, z = s.zones, L = [`${p.name} (${nf(s.ha, 1)} ha${p.crop ? ', ' + p.crop : ''})`];
  if (z?.zs) L.push(`Zonas de vigor: alta ${nf(z.zs[2].ha, 1)} ha, media ${nf(z.zs[1].ha, 1)} ha, baja ${nf(z.zs[0].ha, 1)} ha.`);
  if (rel.last) L.push(`Vigor (NDVI) al ${A.fdate(rel.last.t)}: ${nf(rel.last.ndvi, 2)}${rel.txt ? ', ' + rel.txt : ''}.`);
  const all = s.ready ? (s.an?.list || []) : [], top = all.filter(f => f.lvl !== 'info').slice(0, 3);
  const pos = all.find(f => f.cmp === 'pos'); if (pos && !top.includes(pos)) top.unshift(pos);   // the Colchagua position always goes
  if (top.length) L.push('', ...top.map(f => `• ${f.t}. ${f.d}`));
  return L.join('\n');
}

async function card(s, rel) {
  const W = 1080, H = 1350, c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d'), p = s.prop, z = s.zones;
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
  x.fillStyle = BAND; x.fillRect(0, 0, W, 170);
  x.fillStyle = '#fff'; x.textBaseline = 'alphabetic';
  x.font = FONT(58, 700); x.fillText(p.name, 60, 88, W - 120);
  x.font = FONT(30); x.globalAlpha = .88;
  x.fillText([nf(s.ha, 1) + ' ha', p.crop, p.variety, A.fdate(Date.now())].filter(Boolean).join(' · '), 60, 136, W - 120); x.globalAlpha = 1;

  // map: photo, zones, outline
  const M = { x: 60, y: 210, s: 500 }, ph = Object.entries(s.photos).sort((a, b) => b[0] - a[0])[0]?.[1];
  const box = ph?.box || A.padBox(s.bb, .25), [kx, ky] = A.mPerDeg(s.lat);
  const bw = (box[2] - box[0]) * kx, bh = (box[3] - box[1]) * ky, k = M.s / Math.max(bw, bh), ox = M.x + (M.s - bw * k) / 2, oy = M.y + (M.s - bh * k) / 2;
  const px = lon => ox + (lon - box[0]) * kx * k, py = lat => oy + (box[3] - lat) * ky * k;
  x.fillStyle = '#1d2420'; x.fillRect(M.x, M.y, M.s, M.s);
  if (ph) { try { x.drawImage(await img(ph.url), ox, oy, bw * k, bh * k); } catch {} }
  if (z?.zone) {
    const t = document.createElement('canvas'); t.width = z.W; t.height = z.H;
    const tx = t.getContext('2d'), im = tx.createImageData(z.W, z.H);
    for (let i = 0; i < z.zone.length; i++) if (z.zone[i]) im.data.set([...ZCOL[z.zone[i]], 215], i * 4);
    tx.putImageData(im, 0, 0);
    x.imageSmoothingEnabled = false;
    x.drawImage(t, px(z.bb[0]), py(z.bb[3]), px(z.bb[2]) - px(z.bb[0]), py(z.bb[1]) - py(z.bb[3]));
    x.imageSmoothingEnabled = true;
  }
  x.beginPath(); p.ring.forEach(([lo, la], i) => i ? x.lineTo(px(lo), py(la)) : x.moveTo(px(lo), py(la))); x.closePath();
  x.strokeStyle = '#fff'; x.lineWidth = 4; x.stroke();

  // right column
  let rx = 610, ry = 250;
  x.fillStyle = INK; x.font = FONT(36, 700); x.fillText('Zonas de vigor', rx, ry);
  if (z?.zs) {
    for (const kz of [3, 2, 1]) {
      ry += 62; x.fillStyle = rgb(ZCOL[kz]); x.fillRect(rx, ry - 30, 34, 34);
      x.fillStyle = INK; x.font = FONT(32); x.fillText(ZNAME[kz], rx + 52, ry - 3);
      x.font = FONT(32, 600); x.textAlign = 'right'; x.fillText(nf(z.zs[kz - 1].ha, 1) + ' ha', W - 60, ry - 3); x.textAlign = 'left';
    }
    ry += 46; x.fillStyle = MUTE; x.font = FONT(23);
    x.fillText(z.labs ? `En el máximo de ${[...z.labs].reverse().join(' y ')}` : `${A.MES[p.w0]} a ${A.MES[p.w1]}, ${z.yrs.map(y => A.seasonLabel(y, s.s0)).reverse().join(' y ')}`, rx, ry);
  } else { ry += 56; x.fillStyle = MUTE; x.font = FONT(26); x.fillText('Sin zonas todavía', rx, ry); }
  if (rel.last) {
    ry += 84; x.fillStyle = INK; x.font = FONT(36, 700); x.fillText('Vigor actual', rx, ry);
    ry += 84; x.font = FONT(84, 700); x.fillStyle = ACC; x.fillText(nf(rel.last.ndvi, 2), rx, ry);
    x.font = FONT(26); x.fillStyle = MUTE; x.fillText('NDVI · ' + A.fdate(rel.last.t), rx + 190, ry - 8);
    if (rel.txt) { ry += 44; x.font = FONT(23); wrap(x, rel.txt.charAt(0).toUpperCase() + rel.txt.slice(1), rx, ry, W - 60 - rx, 30); }
  }

  // season chart
  const G = { x: 60, y: 800, w: 960, h: 440 }, m = { l: 70, r: 10, t: 56, b: 44 };
  x.fillStyle = INK; x.font = FONT(36, 700); x.fillText('Vigor por temporada (NDVI)', G.x, G.y + 30);
  const pts = s.series.filter(q => !q.flag);
  if (pts.length > 1) {
    const lo = Math.floor((Math.min(...pts.map(q => q.ndvi)) - .03) * 10) / 10, hi = Math.ceil((Math.max(...pts.map(q => q.ndvi)) + .03) * 10) / 10;
    const X = d => G.x + m.l + d / 365 * (G.w - m.l - m.r), Y = v => G.y + G.h - m.b - (v - lo) / (hi - lo) * (G.h - m.t - m.b);
    x.font = FONT(22); x.fillStyle = MUTE; x.strokeStyle = LINE; x.lineWidth = 2;
    const step = hi - lo > .65 ? .2 : .1;
    for (let v = lo; v <= hi + 1e-9; v += step) { x.beginPath(); x.moveTo(G.x + m.l, Y(v)); x.lineTo(G.x + G.w - m.r, Y(v)); x.stroke(); x.textAlign = 'right'; x.fillText(nf(v, 1), G.x + m.l - 12, Y(v) + 8); }
    x.textAlign = 'center'; for (let i = 0; i < 12; i++) x.fillText(A.MES[(s.s0 + i) % 12], X(i * 30.42 + 15), G.y + G.h - 8);
    x.textAlign = 'left';
    const yrs = [...new Set(pts.map(q => A.seasonOf(q.t, s.s0)))].sort((a, b) => a - b);
    for (const yr of yrs) {
      const a = pts.filter(q => A.seasonOf(q.t, s.s0) === yr), now = yr === s.cur || yr === yrs[yrs.length - 1];
      x.beginPath(); a.forEach((q, i) => { const xx = X((q.t - A.seasonStart(yr, s.s0)) / A.DAY), yy = Y(q.ndvi); i ? x.lineTo(xx, yy) : x.moveTo(xx, yy); });
      x.strokeStyle = now ? ACC : PREV; x.lineWidth = now ? 6 : 3; x.lineJoin = 'round'; x.stroke();
    }
    const last = yrs[yrs.length - 1];
    x.font = FONT(22); x.fillStyle = ACC; x.fillRect(G.x + G.w - 390, G.y + 12, 36, 6); x.fillText(A.seasonLabel(last, s.s0), G.x + G.w - 345, G.y + 24);
    if (yrs.length > 1) { x.fillStyle = PREV; x.fillRect(G.x + G.w - 220, G.y + 12, 36, 4); x.fillStyle = MUTE; x.fillText('anteriores', G.x + G.w - 175, G.y + 24); }
  } else { x.fillStyle = MUTE; x.font = FONT(26); x.fillText('Aún sin imágenes despejadas.', G.x, G.y + 90); }

  x.fillStyle = MUTE; x.font = FONT(20);
  x.fillText('Contiene datos modificados de Copernicus Sentinel (2016-2026).', 60, H - 40);
  return c;
}
function wrap(x, text, px, py, maxW, lh) {
  let line = '';
  for (const w of text.split(' ')) { if (x.measureText(line + w).width > maxW && line) { x.fillText(line.trim(), px, py); py += lh; line = ''; } line += w + ' '; }
  x.fillText(line.trim(), px, py);
}

let file = null;
export async function openShare(s) {
  const rel = relation(s), c = await card(s, rel);
  $('#share-text').value = summaryText(s, rel);
  $('#share-img').src = c.toDataURL('image/png');
  const blob = await new Promise(r => c.toBlob(r, 'image/png'));
  file = new File([blob], s.prop.name.replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 40) + '.png', { type: 'image/png' });
  const can = !!navigator.canShare?.({ files: [file] });
  $('#share-go').hidden = !can;
  $('#share-note').textContent = can
    ? 'Al enviar, el texto queda copiado: si WhatsApp manda solo la imagen, pégalo como mensaje.'
    : 'Este navegador no comparte imágenes directamente. Mantén presionada la imagen para guardarla o copiarla.';
  updWa(); $('#sheet-share').hidden = false;
}
const updWa = () => { $('#share-wa').href = 'https://wa.me/?text=' + encodeURIComponent($('#share-text').value); };
$('#share-text').addEventListener('input', updWa);
$('#share-go').onclick = async () => {
  const text = $('#share-text').value;
  try { await navigator.clipboard?.writeText(text); } catch {}
  try { await navigator.share({ files: [file], text }); } catch {}
};
