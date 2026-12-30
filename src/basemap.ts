/**
 * Keyless OpenFreeMap vector basemap shared by the Explore and Journal maps.
 * CARTO's raster tiles now require an API key.
 */
interface BasemapTarget {
  attributionControl?: { setPrefix(prefix: string | false): void };
}

interface BasemapStyle {
  layers: { id: string; type: string; paint?: Record<string, unknown> }[];
}

declare const L: {
  /** Added by the maplibre-gl-leaflet plugin; missing if its CDN script failed. */
  maplibreGL?(options: Record<string, unknown>): { addTo(map: BasemapTarget): unknown };
};
declare const maplibregl: unknown;

const BASEMAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';
const BASEMAP_ATTRIBUTION =
  '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> ' +
  '<a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">&copy; OpenMapTiles</a> ' +
  'Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';

/** True when the browser can create the WebGL context MapLibre needs. */
function supportsWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return Boolean(gl);
  } catch {
    return false;
  }
}

/** Adds the basemap. On failure the map keeps its plain background. */
export function addBasemap(map: BasemapTarget, isActive: () => boolean): void {
  map.attributionControl?.setPrefix(false);
  if (typeof maplibregl === 'undefined' || !L.maplibreGL || !supportsWebGL()) {
    console.warn('Basemap unavailable: MapLibre or WebGL is missing.');
    return;
  }

  fetch(BASEMAP_STYLE_URL)
    .then(res => {
      if (!res.ok) throw new Error(`Basemap style request failed (${res.status})`);
      return res.json() as Promise<BasemapStyle>;
    })
    .then(style => {
      if (!isActive() || !L.maplibreGL) return;

      // Brighten place labels so they stay readable beneath the state fills.
      for (const layer of style.layers) {
        if (layer.type === 'symbol' && layer.id.startsWith('place_') && layer.paint) {
          layer.paint['text-color'] = '#c4c4c4';
        }
      }

      L.maplibreGL({
        style,
        attributionControl: { customAttribution: BASEMAP_ATTRIBUTION }
      }).addTo(map);
    })
    .catch(err => console.warn('Basemap failed to load:', err));
}
