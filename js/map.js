// Shared map layers (Leaflet is loaded as the global L).
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
export const baseLayer = () => L.tileLayer(ESRI + 'World_Imagery/MapServer/tile/{z}/{y}/{x}', {
  maxZoom: 20, maxNativeZoom: 18, attribution: 'Imágenes: Esri, Maxar, Earthstar Geographics',
});
export const labelLayer = () => L.tileLayer(ESRI + 'Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
  maxZoom: 20, maxNativeZoom: 18, opacity: .9,
});
export const latlngs = ring => ring.map(([x, y]) => [y, x]);
export const ZCOL = { 1: [192, 88, 58], 2: [227, 184, 74], 3: [46, 125, 70] };
export const ZNAME = { 1: 'Baja', 2: 'Media', 3: 'Alta' };
