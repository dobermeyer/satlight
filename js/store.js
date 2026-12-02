// Saved properties and cached results, kept in the phone's IndexedDB.
let dbp;
function db() {
  return dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('satlight', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('props', { keyPath: 'id' });
      r.result.createObjectStore('data');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const rq = fn(t.objectStore(store));
    t.oncomplete = () => res(rq?.result);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}

export const listProps = () => tx('props', 'readonly', s => s.getAll());
export const getProp = id => tx('props', 'readonly', s => s.get(id));
export const saveProp = p => tx('props', 'readwrite', s => s.put(p));
export async function deleteProp(id) {
  await tx('props', 'readwrite', s => s.delete(id));
  await clearData(id);
}
export const getData = (id, kind) => tx('data', 'readonly', s => s.get(id + ':' + kind));
export const putData = (id, kind, v) => tx('data', 'readwrite', s => s.put(v, id + ':' + kind));
export const clearData = id => tx('data', 'readwrite', s => s.delete(IDBKeyRange.bound(id + ':', id + ':￿')));

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// Ask the browser not to evict our data (granted silently for home-screen apps).
export function askPersist() { try { navigator.storage?.persist?.(); } catch {} }

const FIELDS = ['name', 'crop', 'variety', 'type', 'contact', 'water', 'notes', 'w0', 'w1', 'years', 'created'];

export function toGeoJSON(props) {
  return {
    type: 'FeatureCollection',
    features: props.map(p => ({
      type: 'Feature',
      id: p.id,
      properties: Object.fromEntries(FIELDS.filter(k => p[k] != null).map(k => [k, p[k]])),
      geometry: { type: 'Polygon', coordinates: [p.ring] },
    })),
  };
}

// Accepts our own export or any GeoJSON with Polygon / MultiPolygon features.
export function fromGeoJSON(gj) {
  const feats = gj.type === 'FeatureCollection' ? gj.features : gj.type === 'Feature' ? [gj] : [{ type: 'Feature', properties: {}, geometry: gj }];
  const out = [];
  for (const f of feats) {
    const g = f.geometry;
    if (!g) continue;
    const ring = g.type === 'Polygon' ? g.coordinates[0] : g.type === 'MultiPolygon' ? g.coordinates[0][0] : null;
    if (!ring || ring.length < 4) continue;
    const pr = f.properties || {};
    const p = { id: typeof f.id === 'string' ? f.id : newId(), ring: ring.map(c => [+c[0], +c[1]]), created: pr.created || new Date().toISOString() };
    for (const k of FIELDS) if (pr[k] != null && k !== 'created') p[k] = pr[k];
    p.name = String(pr.name || pr.Name || 'Propiedad importada').slice(0, 80);
    out.push(p);
  }
  return out;
}
