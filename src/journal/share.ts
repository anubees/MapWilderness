/**
 * Serverless sharing for the travel journal.
 * - Links carry trips and YouTube videos inside the URL fragment, which is never sent to a server.
 * - Files are standalone web pages that also embed uploaded photos and videos.
 */
import { newId, sortTrips, Trip, TripMedia } from './store';

export interface SharedJournal {
  name: string;
  trips: Trip[];
}

interface WireTrip {
  t: string;
  p?: string;
  d?: string;
  n?: string;
  a: number;
  o: number;
  y?: string[];
  m?: { k: 'photo' | 'video'; n: string; u: string }[];
}

interface WireJournal {
  v: 1;
  name: string;
  trips: WireTrip[];
}

const HASH_PREFIX = '#journal=';
const LIVE_PREFIX = '#share=';
const DATA_ID = 'mapwilderness-journal-data';
const MAX_LINK_JSON = 1024 * 1024;
const SAFE_MEDIA = /^data:(image\/(?:jpeg|png|webp|gif)|video\/[\w.+-]+);base64,([A-Za-z0-9+/=]*)$/;

function toWire(name: string, trips: Trip[]): WireJournal {
  return {
    v: 1,
    name,
    trips: trips.map(trip => ({
      t: trip.title,
      p: trip.place || undefined,
      d: trip.date || undefined,
      n: trip.notes || undefined,
      a: Number(trip.lat.toFixed(5)),
      o: Number(trip.lng.toFixed(5)),
      y: trip.media.flatMap(m => (m.kind === 'youtube' ? [m.youtubeId] : []))
    }))
  };
}

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');

function dataUrlToBlob(url: unknown, kind: 'photo' | 'video'): Blob | null {
  const match = typeof url === 'string' ? url.match(SAFE_MEDIA) : null;
  if (!match || !match[1].startsWith(kind === 'photo' ? 'image/' : 'video/')) return null;
  try {
    const raw = atob(match[2]);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return new Blob([bytes], { type: match[1] });
  } catch {
    return null;
  }
}

/** Validates untrusted shared data. */
function fromWire(data: unknown, allowMedia: boolean): SharedJournal {
  const wire = data as Partial<WireJournal> | null;
  if (!wire || wire.v !== 1 || !Array.isArray(wire.trips)) throw new Error('Not a travel journal');
  const now = Date.now();
  const trips: Trip[] = [];
  wire.trips.slice(0, 1000).forEach((w, i) => {
    if (!w || typeof w.a !== 'number' || typeof w.o !== 'number') return;
    if (!(Math.abs(w.a) <= 90 && Math.abs(w.o) <= 180)) return;
    const media: TripMedia[] = [];
    if (allowMedia && Array.isArray(w.m)) {
      for (const item of w.m) {
        if (!item || (item.k !== 'photo' && item.k !== 'video')) continue;
        const blob = dataUrlToBlob(item.u, item.k);
        if (blob) media.push({ id: newId(), kind: item.k, name: text(item.n, 200), blob });
      }
    }
    if (Array.isArray(w.y)) {
      for (const id of w.y.slice(0, 50)) {
        if (typeof id === 'string' && /^[\w-]{11}$/.test(id)) media.push({ id: newId(), kind: 'youtube', youtubeId: id });
      }
    }
    const date = text(w.d, 10);
    trips.push({
      id: newId(),
      title: text(w.t, 100) || 'Untitled trip',
      place: text(w.p, 150),
      date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '',
      notes: text(w.n, 5000),
      lat: w.a,
      lng: w.o,
      media,
      createdAt: now - i
    });
  });
  return { name: text(wire.name, 80) || 'Travel journal', trips: sortTrips(trips) };
}

async function pipe(bytes: Uint8Array, transform: CompressionStream | DecompressionStream, limit: number): Promise<Uint8Array> {
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(transform).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error('Journal is too large');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export async function buildShareLink(name: string, trips: Trip[]): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(toWire(name, trips)));
  const packed = await pipe(json, new CompressionStream('deflate-raw'), Infinity);
  let raw = '';
  packed.forEach(b => (raw += String.fromCharCode(b)));
  const encoded = btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${location.origin}${location.pathname}${HASH_PREFIX}${encoded}`;
}

export function hasShareLink(): boolean {
  return location.hash.startsWith(HASH_PREFIX) || location.hash.startsWith(LIVE_PREFIX);
}

export function liveShareToken(): string | null {
  if (!location.hash.startsWith(LIVE_PREFIX)) return null;
  const token = location.hash.slice(LIVE_PREFIX.length);
  return /^[a-f0-9]{32}$/.test(token) ? token : null;
}

export async function readShareLink(): Promise<SharedJournal> {
  const encoded = location.hash.slice(HASH_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/');
  const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  const json = await pipe(bytes, new DecompressionStream('deflate-raw'), MAX_LINK_JSON);
  return fromWire(JSON.parse(new TextDecoder().decode(json)), false);
}

export function clearShareLink(): void {
  if (hasShareLink()) history.replaceState(null, '', location.pathname + location.search);
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/;[^,]*;base64,/, ';base64,'));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Runs inside the exported file, so it must not reference anything outside itself. */
function standaloneViewer(wire: WireJournal): void {
  const el = (tag: string, cls?: string, content?: string): HTMLElement => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (content) node.textContent = content;
    return node;
  };
  const safe = (u: string, k: string) =>
    (k === 'photo' ? /^data:image\/(jpeg|png|webp|gif);base64,/ : /^data:video\/[\w.+-]+;base64,/).test(u);

  document.title = wire.name;
  document.getElementById('title')!.textContent = wire.name;
  const list = document.getElementById('list')!;
  const leaflet = (window as any).L;
  const mapEl = document.getElementById('map')!;
  let map: any = null;
  if (leaflet) {
    map = leaflet.map(mapEl, { worldCopyJump: true }).setView([30, -40], 2);
    const gl = (window as any).maplibregl;
    if (gl && leaflet.maplibreGL) {
      try {
        leaflet.maplibreGL({
          style: 'https://tiles.openfreemap.org/styles/dark',
          attributionControl: {
            customAttribution: '<a href="https://openfreemap.org">OpenFreeMap</a> <a href="https://www.openmaptiles.org/">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          }
        }).addTo(map);
      } catch { /* pins still work without a basemap */ }
    }
  } else {
    mapEl.textContent = 'Connect to the internet to see the map.';
    mapEl.className = 'nomap';
  }

  const points: number[][] = [];
  for (const trip of wire.trips) {
    const card = el('article');
    card.appendChild(el('h2', '', trip.t));
    const meta = [trip.p, trip.d].filter(Boolean).join(' · ');
    if (meta) card.appendChild(el('p', 'meta', meta));
    if (trip.n) card.appendChild(el('p', 'notes', trip.n));
    const gallery = el('div', 'gallery');
    for (const item of trip.m || []) {
      if (!safe(item.u, item.k)) continue;
      if (item.k === 'photo') {
        const img = el('img') as HTMLImageElement;
        img.src = item.u;
        img.alt = trip.t;
        img.onclick = () => img.classList.toggle('big');
        gallery.appendChild(img);
      } else {
        const video = el('video') as HTMLVideoElement;
        video.src = item.u;
        video.controls = true;
        video.preload = 'metadata';
        video.playsInline = true;
        gallery.appendChild(video);
      }
    }
    for (const id of trip.y || []) {
      if (!/^[\w-]{11}$/.test(id)) continue;
      // YouTube refuses embeds from local files, so link out.
      const link = el('a', 'yt', '▶ Watch on YouTube') as HTMLAnchorElement;
      link.href = 'https://www.youtube.com/watch?v=' + id;
      link.target = '_blank';
      link.rel = 'noopener';
      gallery.appendChild(link);
    }
    card.appendChild(gallery);
    list.appendChild(card);

    if (map) {
      const point = [trip.a, trip.o];
      points.push(point);
      leaflet.circleMarker(point, { radius: 9, color: '#fff', weight: 2, fillColor: '#f7a35c', fillOpacity: 1 })
        .addTo(map)
        .bindTooltip(el('span', '', trip.t))
        .on('click', () => card.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      const show = el('button', '', 'Show on map');
      show.onclick = () => {
        map.setView(point, 10);
        mapEl.scrollIntoView({ behavior: 'smooth' });
      };
      card.appendChild(show);
    }
  }
  if (map && points.length) map.fitBounds(points, { padding: [40, 40], maxZoom: 10 });
}

export async function buildShareFile(name: string, trips: Trip[]): Promise<File> {
  const wire = toWire(name, trips);
  for (let i = 0; i < trips.length; i++) {
    const media: NonNullable<WireTrip['m']> = [];
    for (const m of trips[i].media) {
      if (m.kind !== 'youtube') media.push({ k: m.kind, n: m.name, u: await blobToDataUrl(m.blob) });
    }
    wire.trips[i].m = media;
  }
  const json = JSON.stringify(wire).replace(/</g, '\\u003c');
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Travel journal</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" integrity="sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=" crossorigin="">
<link rel="stylesheet" href="https://unpkg.com/maplibre-gl@5.24.2/dist/maplibre-gl.css" integrity="sha256-qx5w1Z7EBGW65+cDDaLzzPKBM/1QLmK9WY7vut/XpzI=" crossorigin="">
<style>
body{margin:0;background:#061318;color:#f1fbfd;font-family:system-ui,sans-serif}
main{max-width:960px;margin:auto;padding:16px}h1{font-size:1.6rem}h2{margin:0 0 4px;font-size:1.2rem}
#map{height:55vh;border-radius:14px;background:#071820}.nomap{display:grid;place-items:center;height:120px!important}
article{background:#0d2229;border-radius:14px;padding:16px;margin-top:16px;overflow-wrap:anywhere}
.meta{color:#a9c2c9;margin:0}.notes{white-space:pre-wrap;line-height:1.5}
.gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:8px;margin:12px 0}
img,video{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:10px;background:#000}img{cursor:zoom-in}
img.big{grid-column:1/-1;aspect-ratio:auto;object-fit:contain;cursor:zoom-out}video{object-fit:contain}
.yt,button{padding:10px 14px;border-radius:10px;border:0;background:#14333d;color:#f1fbfd;font:inherit;font-weight:700;text-decoration:none;cursor:pointer}
</style></head><body><main><h1 id="title"></h1><div id="map"></div><div id="list"></div></main>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" integrity="sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=" crossorigin=""></script>
<script src="https://unpkg.com/maplibre-gl@5.24.2/dist/maplibre-gl.js" integrity="sha256-6ZgdNFWrBbxJPxG37BYUjURFM1ci3B9I7/uKvM+Jbbk=" crossorigin=""></script>
<script src="https://unpkg.com/@maplibre/maplibre-gl-leaflet@0.1.4/leaflet-maplibre-gl.js" integrity="sha256-Hmz4yz61/ZCYeaob82o4P7UGyaWy27+rq85lopTdH8s=" crossorigin=""></script>
<script type="application/json" id="${DATA_ID}">${json}</script>
<script>(${standaloneViewer.toString()})(JSON.parse(document.getElementById('${DATA_ID}').textContent));</script>
</body></html>`;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'travel-journal';
  return new File([html], `${slug}.html`, { type: 'text/html' });
}

/** Reads the data block out of an exported file without executing it. */
export async function readShareFile(file: File): Promise<SharedJournal> {
  const html = await file.text();
  const open = `<script type="application/json" id="${DATA_ID}">`;
  const start = html.indexOf(open);
  const end = start < 0 ? -1 : html.indexOf('</script>', start);
  if (end < 0) throw new Error('Not a travel journal');
  return fromWire(JSON.parse(html.slice(start + open.length, end)), true);
}
