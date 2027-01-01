/**
 * Keyless OpenFreeMap vector basemap shared by the Explore and Journal maps.
 * CARTO's raster tiles now require an API key.
 * Each preview theme recolors the land, water, roads, and labels.
 */
interface BasemapTarget {
  attributionControl?: { setPrefix(prefix: string | false): void };
}

interface MaplibreMap {
  setStyle(style: unknown): void;
}

interface MaplibreLayer {
  addTo(map: BasemapTarget): MaplibreLayer;
  remove(): void;
  getMaplibreMap?(): MaplibreMap | undefined;
}

interface BasemapStyle {
  layers: BasemapLayer[];
}

interface BasemapLayer {
  id: string;
  type: string;
  paint?: Record<string, unknown>;
}

export interface BasemapHandle {
  destroy(): void;
}

interface ThemeMapPalette {
  land: string;
  landAlt: string;
  water: string;
  park: string;
  road: string;
  roadCasing: string;
  boundary: string;
  label: string;
  mutedLabel: string;
  halo: string;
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

const styleCache = new Map<string, Promise<BasemapStyle>>();

export const THEME_CHANGE_EVENT = 'mapwilderness-theme';

/** True when the active preview theme is a light palette. */
export function isLightMapTheme(): boolean {
  return document.documentElement.dataset.themeMode === 'light';
}

/** Reads a theme CSS custom property, with a fallback before tokens are applied. */
export function themeCssColor(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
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

/** Style URL for the current theme scheme. */
function styleUrlForTheme(): string {
  return isLightMapTheme() ? LIGHT_STYLE_URL : DARK_STYLE_URL;
}

/** Parses #rgb, #rrggbb, rgb(), rgba(), hsl(), or hsla() into RGBA channels. */
function parseColor(input: string): [number, number, number, number] | null {
  const value = input.trim();
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const raw = hex[1].length === 3 ? hex[1].split('').map(c => c + c).join('') : hex[1];
    const num = parseInt(raw, 16);
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255, 1];
  }

  const rgb = value.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])];
  }

  const hsl = value.match(/^hsla?\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (!hsl) return null;
  const h = Number(hsl[1]) / 360;
  const s = Number(hsl[2]) / 100;
  const l = Number(hsl[3]) / 100;
  const a = hsl[4] === undefined ? 1 : Number(hsl[4]);
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v, a];
  }
  const hue = (p: number, q: number, t: number) => {
    let tone = t;
    if (tone < 0) tone += 1;
    if (tone > 1) tone -= 1;
    if (tone < 1 / 6) return p + (q - p) * 6 * tone;
    if (tone < 1 / 2) return q;
    if (tone < 2 / 3) return p + (q - p) * (2 / 3 - tone) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue(p, q, h + 1 / 3) * 255),
    Math.round(hue(p, q, h) * 255),
    Math.round(hue(p, q, h - 1 / 3) * 255),
    a
  ];
}

/** Mixes two CSS colors. `amount` is how much of the second color to use. */
function mixColors(from: string, to: string, amount: number): string {
  const a = parseColor(from);
  const b = parseColor(to);
  if (!a || !b) return from;
  const t = Math.max(0, Math.min(1, amount));
  const ch = (i: number) => Math.round(a[i] + (b[i] - a[i]) * t);
  return `rgba(${ch(0)}, ${ch(1)}, ${ch(2)}, ${a[3] + (b[3] - a[3]) * t})`;
}

/** Builds the map palette from the active theme tokens. */
function readThemeMapPalette(): ThemeMapPalette {
  const light = isLightMapTheme();
  const bg = themeCssColor('--bg', light ? '#e8f0f5' : '#061318');
  const bgEnd = themeCssColor('--bg-end', bg);
  const panel = themeCssColor('--panel', light ? '#ffffff' : '#0d2229');
  const panelStrong = themeCssColor('--panel-strong', panel);
  const text = themeCssColor('--text', light ? '#152530' : '#f1fbfd');
  const muted = themeCssColor('--muted', light ? '#5a7080' : '#a9c2c9');
  const accent = themeCssColor('--accent', '#52d593');
  const sky = themeCssColor('--sky', '#68d8ff');
  const land = light ? mixColors(bg, '#ffffff', 0.28) : mixColors(bgEnd, panel, 0.35);

  return {
    land,
    landAlt: light ? mixColors(panelStrong, bg, 0.35) : mixColors(panel, bg, 0.25),
    water: mixColors(sky, light ? '#d7e6ee' : bgEnd, light ? 0.42 : 0.58),
    park: mixColors(accent, land, light ? 0.72 : 0.78),
    road: light ? mixColors(muted, land, 0.45) : mixColors(muted, land, 0.55),
    roadCasing: light ? mixColors(muted, land, 0.2) : mixColors(panelStrong, land, 0.35),
    boundary: mixColors(muted, land, 0.25),
    label: light ? text : mixColors(text, muted, 0.28),
    mutedLabel: muted,
    halo: land
  };
}

/** True when a string looks like a MapLibre color. */
function isColorString(value: string): boolean {
  return Boolean(parseColor(value) || /^#|^rgba?\(|^hsla?\(/i.test(value.trim()));
}

/** Replaces every color string inside a paint value, including interpolate stops. */
function recolorValue(value: unknown, color: string): unknown {
  if (typeof value === 'string') return isColorString(value) ? color : value;
  if (Array.isArray(value)) return value.map(item => recolorValue(item, color));
  return value;
}

/** Chooses which theme color a basemap layer should use. */
function colorForLayer(layer: BasemapLayer, palette: ThemeMapPalette): { fill?: string; line?: string; text?: string; halo?: string } {
  const id = layer.id;
  if (layer.type === 'background' || /background|ice_shelf|glacier|pier|aeroway-area/.test(id)) {
    return { fill: palette.land };
  }
  if (/water/.test(id) && layer.type !== 'symbol') return { fill: palette.water, line: palette.water };
  if (/park|wood|landcover/.test(id)) return { fill: palette.park };
  if (/residential|building/.test(id)) return { fill: palette.landAlt, line: palette.roadCasing };
  if (/boundary/.test(id)) return { line: palette.boundary };
  if (/highway|road|railway|aeroway|tunnel|transport/.test(id) && layer.type !== 'symbol') {
    return { fill: palette.land, line: /casing/.test(id) ? palette.roadCasing : palette.road };
  }
  if (layer.type === 'symbol') {
    return {
      text: /water/.test(id) ? palette.mutedLabel : palette.label,
      halo: palette.halo
    };
  }
  if (layer.type === 'fill') return { fill: palette.landAlt };
  if (layer.type === 'line') return { line: palette.road };
  return {};
}

/** Recolors a cloned basemap style so land, water, and labels follow the theme. */
function tintStyle(style: BasemapStyle): BasemapStyle {
  const palette = readThemeMapPalette();
  const tinted = structuredClone(style);

  for (const layer of tinted.layers) {
    if (!layer.paint) continue;
    const colors = colorForLayer(layer, palette);
    const paint = layer.paint;

    if (colors.fill) {
      if ('background-color' in paint) paint['background-color'] = recolorValue(paint['background-color'], colors.fill);
      if ('fill-color' in paint) paint['fill-color'] = recolorValue(paint['fill-color'], colors.fill);
      if ('fill-outline-color' in paint) paint['fill-outline-color'] = recolorValue(paint['fill-outline-color'], colors.line ?? palette.roadCasing);
    }
    if (colors.line && 'line-color' in paint) paint['line-color'] = recolorValue(paint['line-color'], colors.line);
    if (colors.text && 'text-color' in paint) paint['text-color'] = recolorValue(paint['text-color'], colors.text);
    if (colors.halo && 'text-halo-color' in paint) paint['text-halo-color'] = recolorValue(paint['text-halo-color'], colors.halo);
  }

  return tinted;
}

/** Loads and caches a base OpenFreeMap style. */
function loadBaseStyle(url: string): Promise<BasemapStyle> {
  const cached = styleCache.get(url);
  if (cached) return cached;
  const request = fetch(url).then(res => {
    if (!res.ok) throw new Error(`Basemap style request failed (${res.status})`);
    return res.json() as Promise<BasemapStyle>;
  }).catch(err => {
    styleCache.delete(url);
    throw err;
  });
  styleCache.set(url, request);
  return request;
}

/**
 * Adds the basemap and recolors it whenever the preview theme changes.
 * On failure the map keeps its plain background.
 */
export function addBasemap(map: BasemapTarget, isActive: () => boolean): BasemapHandle {
  map.attributionControl?.setPrefix(false);

  let layer: MaplibreLayer | null = null;
  let requestId = 0;
  let loadedScheme: 'light' | 'dark' | null = null;
  let loadedTheme: string | null = null;

  const load = (): void => {
    if (typeof maplibregl === 'undefined' || !L.maplibreGL || !supportsWebGL()) {
      console.warn('Basemap unavailable: MapLibre or WebGL is missing.');
      return;
    }

    const scheme = isLightMapTheme() ? 'light' : 'dark';
    const theme = document.documentElement.dataset.theme ?? '';
    if (scheme === loadedScheme && theme === loadedTheme && layer) return;

    const id = ++requestId;
    loadBaseStyle(styleUrlForTheme())
      .then(style => {
        if (id !== requestId || !isActive() || !L.maplibreGL) return;
        const tinted = tintStyle(style);
        const glMap = layer?.getMaplibreMap?.();
        if (layer && glMap && scheme === loadedScheme) {
          glMap.setStyle(tinted);
        } else {
          layer?.remove();
          layer = L.maplibreGL({
            style: tinted,
            attributionControl: { customAttribution: BASEMAP_ATTRIBUTION }
          }).addTo(map);
        }
        loadedScheme = scheme;
        loadedTheme = theme;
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
      loadedTheme = null;
    }
  };
}
