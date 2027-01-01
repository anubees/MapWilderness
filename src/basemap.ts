/**
 * Keyless OpenFreeMap vector basemap shared by the Explore and Journal maps.
 * CARTO's raster tiles now require an API key.
 */
interface BasemapTarget {
  attributionControl?: { setPrefix(prefix: string | false): void };
}

interface MaplibreLayer {
  addTo(map: BasemapTarget): MaplibreLayer;
  remove(): void;
}

interface BasemapStyle {
  layers: { id: string; type: string; paint?: Record<string, unknown> }[];
}

export interface BasemapHandle {
  destroy(): void;
}

declare const L: {
  /** Added by the maplibre-gl-leaflet plugin; missing if its CDN script failed. */
  maplibreGL?(options: Record<string, unknown>): MaplibreLayer;
};
declare const maplibregl: unknown;

const DARK_STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';
const LIGHT_STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
const BASEMAP_ATTRIBUTION =
  '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> ' +
  '<a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">&copy; OpenMapTiles</a> ' +
  'Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';

export const THEME_CHANGE_EVENT = 'mapwilderness-theme';

/** True when the active preview theme is a light palette. */
export function isLightMapTheme(): boolean {
  return document.documentElement.dataset.themeMode === 'light';
}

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

/** Style URL for the current theme. Light themes use Positron so the map is not black. */
function styleUrlForTheme(): string {
  return isLightMapTheme() ? LIGHT_STYLE_URL : DARK_STYLE_URL;
}

/** Brightens place labels on the dark style so they stay readable beneath the state fills. */
function tuneStyle(style: BasemapStyle): void {
  if (isLightMapTheme()) return;
  for (const layer of style.layers) {
    if (layer.type === 'symbol' && layer.id.startsWith('place_') && layer.paint) {
      layer.paint['text-color'] = '#c4c4c4';
    }
  }
}

/**
 * Adds the basemap and swaps it when the theme switches between light and dark.
 * On failure the map keeps its plain background.
 */
export function addBasemap(map: BasemapTarget, isActive: () => boolean): BasemapHandle {
  map.attributionControl?.setPrefix(false);

  let layer: MaplibreLayer | null = null;
  let requestId = 0;
  let loadedScheme: 'light' | 'dark' | null = null;

  const load = (): void => {
    if (typeof maplibregl === 'undefined' || !L.maplibreGL || !supportsWebGL()) {
      console.warn('Basemap unavailable: MapLibre or WebGL is missing.');
      return;
    }

    const scheme = isLightMapTheme() ? 'light' : 'dark';
    if (scheme === loadedScheme && layer) return;

    const id = ++requestId;
    fetch(styleUrlForTheme())
      .then(res => {
        if (!res.ok) throw new Error(`Basemap style request failed (${res.status})`);
        return res.json() as Promise<BasemapStyle>;
      })
      .then(style => {
        if (id !== requestId || !isActive() || !L.maplibreGL) return;
        tuneStyle(style);
        layer?.remove();
        layer = L.maplibreGL({
          style,
          attributionControl: { customAttribution: BASEMAP_ATTRIBUTION }
        }).addTo(map);
        loadedScheme = scheme;
      })
      .catch(err => console.warn('Basemap failed to load:', err));
  };

  const onThemeChange = (): void => {
    if (!isActive()) return;
    load();
  };

  window.addEventListener(THEME_CHANGE_EVENT, onThemeChange);
  load();

  return {
    destroy(): void {
      requestId += 1;
      window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange);
      layer?.remove();
      layer = null;
      loadedScheme = null;
    }
  };
}
