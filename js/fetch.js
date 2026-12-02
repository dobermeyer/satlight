// All network access: scene search, per-polygon statistics, pixel grids, photos, radar, weather.
const P = 'https://planetarycomputer.microsoft.com/api';
const JH = { 'Content-Type': 'application/json' };
const wait = ms => new Promise(r => setTimeout(r, ms));

// Runs jobs a few at a time. Drops to 4 in parallel if errors pile up.
export class Queue {
  constructor(n = 8) { this.n = n; this.active = 0; this.q = []; this.fails = 0; }
  add(fn) { return new Promise((res, rej) => { this.q.push({ fn, res, rej }); this.pump(); }); }
  pump() {
    while (this.active < this.n && this.q.length) {
      const j = this.q.shift();
      this.active++;
      j.fn().then(j.res, e => { if (e?.name !== 'AbortError' && ++this.fails >= 6) this.n = 4; j.rej(e); })
        .finally(() => { this.active--; this.pump(); });
    }
  }
  clear() { this.q.length = 0; }
}

// One retry, then give up on this call.
async function req(url, opts, signal) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { ...opts, signal });
      if (r.ok) return r;
      if (i || [400, 404, 422].includes(r.status)) throw new Error('HTTP ' + r.status);
    } catch (e) {
      if (e.name === 'AbortError' || i) throw e;
    }
    await wait(900);
  }
}
const jget = async (url, opts, signal) => (await req(url, opts, signal)).json();

export async function search(collection, bbox, from, to, signal) {
  let url = P + '/stac/v1/search';
  let body = {
    collections: [collection], bbox, datetime: `${from}T00:00:00Z/${to}T23:59:59Z`, limit: 250,
    fields: { include: ['id', 'properties.datetime', 'properties.eo:cloud_cover', 'properties.s2:processing_baseline', 'properties.sat:relative_orbit'], exclude: ['assets', 'links', 'geometry', 'bbox', 'stac_extensions', 'collection'] },
  };
  const out = [];
  for (let page = 0; page < 40; page++) {
    const j = await jget(url, { method: 'POST', headers: JH, body: JSON.stringify(body) }, signal);
    for (const f of j.features || []) {
      const p = f.properties || {};
      out.push({ id: f.id, d: p.datetime.slice(0, 10), cc: p['eo:cloud_cover'], pb: p['s2:processing_baseline'], orbit: p['sat:relative_orbit'] });
    }
    const nx = (j.links || []).find(l => l.rel === 'next');
    if (!nx || !(j.features || []).length) break;
    url = nx.href;
    if (nx.body) body = nx.merge ? { ...body, ...nx.body } : nx.body;
  }
  return out;
}

const feat = ring => JSON.stringify({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } });
const stat = (col, item, q, ring, signal) =>
  jget(`${P}/data/v1/item/statistics?collection=${col}&item=${item}${q}`, { method: 'POST', headers: JH, body: feat(ring) }, signal)
    .then(j => Object.values(j.properties.statistics));

// Scene classification over the polygon: share of pixels that are cloud, shadow, cirrus, saturated or missing.
const BAD = new Set([0, 1, 3, 8, 9, 10]);
export async function s2clouds(item, ring, signal) {
  const [s] = await stat('sentinel-2-l2a', item, '&assets=SCL&categorical=true', ring, signal);
  const [counts, vals] = s.histogram;
  let bad = 0, n = 0;
  counts.forEach((c, i) => { n += c; if (BAD.has(Math.round(vals[i]))) bad += c; });
  return { bad: n ? bad / n : 1, n };
}

// Reflectance offset of -1000 per band from processing baseline 04.00 on.
const off = pb => (pb && pb >= '04.00') ? '-2000' : '';
const nd = (a, b, pb) => `(${a}-${b})/(${a}+${b}${off(pb)})`;

export async function s2indices(item, pb, ring, signal) {
  const ex = [nd('B08', 'B04', pb), nd('B8A', 'B11', pb), nd('B8A', 'B05', pb)].join(';');
  const q = '&assets=B04&assets=B08&assets=B05&assets=B8A&assets=B11&asset_as_band=true&expression=' + encodeURIComponent(ex);
  const [a, b, c] = await stat('sentinel-2-l2a', item, q, ring, signal);
  return { ndvi: a.mean, sd: a.std, ndmi: b.mean, ndre: c.mean, n: a.count };
}

async function bitmap(url, signal) {
  const blob = await (await req(url, {}, signal)).blob();
  return { blob, bm: await createImageBitmap(blob) };
}

// Per-pixel NDVI over a box as bytes: 0 = no data, otherwise NDVI = v / 255.
export async function s2grid(item, pb, bbox, W, H, signal) {
  const url = `${P}/data/v1/item/bbox/${bbox.join(',')}/${W}x${H}.png?collection=sentinel-2-l2a&item=${item}&assets=B04&assets=B08&asset_as_band=true&expression=${encodeURIComponent(nd('B08', 'B04', pb))}&rescale=0,1`;
  const { bm } = await bitmap(url, signal);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(bm, 0, 0, W, H);
  const d = x.getImageData(0, 0, W, H).data, out = new Uint8Array(W * H);
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4 + 3] > 127 ? Math.max(1, d[i * 4]) : 0;
  return out;
}

// True-colour photo of a box, returned as a data URL so it can be cached.
export async function s2photo(item, bbox, W, H, signal) {
  const url = `${P}/data/v1/item/bbox/${bbox.join(',')}/${W}x${H}.jpg?collection=sentinel-2-l2a&item=${item}&assets=visual`;
  const { blob } = await bitmap(url, signal);
  return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
}

// Radar backscatter (VV) over the polygon, in dB.
export async function s1vv(item, ring, signal) {
  const [s] = await stat('sentinel-1-rtc', item, '&assets=vv', ring, signal);
  return { db: s.mean > 0 ? 10 * Math.log10(s.mean) : null, n: s.count };
}

export async function weather(lat, lon, from, to, signal) {
  const u = `https://archive-api.open-meteo.com/v1/archive?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&start_date=${from}&end_date=${to}&daily=precipitation_sum,et0_fao_evapotranspiration,temperature_2m_min,temperature_2m_max&timezone=auto`;
  const j = await jget(u, {}, signal);
  const d = j.daily;
  return { t: d.time, rain: d.precipitation_sum, et0: d.et0_fao_evapotranspiration, tmin: d.temperature_2m_min, tmax: d.temperature_2m_max };
}
