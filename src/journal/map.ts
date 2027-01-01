/** Worldwide Leaflet map for the travel journal, independent of the Explore map. */
import { addBasemap, BasemapHandle } from '../basemap';
import { Trip } from './store';

interface LatLng { lat: number; lng: number }
interface Marker {
  addTo(map: MapInstance): Marker;
  on(event: string, fn: () => void): Marker;
  remove(): void;
}
interface MapInstance {
  remove(): void;
  setView(center: [number, number], zoom: number): MapInstance;
  fitBounds(bounds: [number, number][], options: Record<string, unknown>): void;
  flyTo(center: [number, number], zoom: number, options?: Record<string, unknown>): void;
  getZoom(): number;
  invalidateSize(): void;
  on(event: string, fn: (e: { latlng: LatLng }) => void): void;
  attributionControl?: { setPrefix(prefix: string | false): void };
}
declare const L: {
  map(el: HTMLElement, options: Record<string, unknown>): MapInstance;
  marker(at: [number, number], options: Record<string, unknown>): Marker;
  divIcon(options: Record<string, unknown>): unknown;
  control: { zoom(options: Record<string, unknown>): { addTo(map: MapInstance): void } };
};

function pin(color: string, selected: boolean): unknown {
  return L.divIcon({
    className: `wilderness-marker-wrap${selected ? ' is-selected' : ''}`,
    html: `<div class="wilderness-marker" style="--marker-color:${color}">
      <svg class="wilderness-marker-pin" viewBox="0 0 28 36" aria-hidden="true">
        <path d="M14 0C6.3 0 0 6.3 0 14c0 10.5 14 22 14 22s14-11.5 14-22C28 6.3 21.7 0 14 0z" fill="currentColor"/>
        <circle cx="14" cy="14" r="4" fill="#fff"/></svg>
      ${selected ? '<span class="wilderness-marker-pulse"></span>' : ''}</div>`,
    iconSize: [28, 36],
    iconAnchor: [14, 36]
  });
}

export class JournalMap {
  private map: MapInstance | null = null;
  private markers: Marker[] = [];
  private draft: Marker | null = null;
  private basemap: BasemapHandle | null = null;

  constructor(
    private container: HTMLElement,
    private onPick: (lat: number, lng: number) => void,
    private onSelect: (id: string) => void
  ) {
    if (typeof L === 'undefined') {
      container.innerHTML = '<div class="map-offline"><p>Connect to the internet to load the map.</p></div>';
      return;
    }
    const map = L.map(container, { zoomControl: false, minZoom: 2, maxZoom: 17, zoomSnap: 0.5, worldCopyJump: true });
    map.setView([37, -96], 3);
    this.map = map;
    this.basemap = addBasemap(map, () => this.map === map);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    map.on('click', e => {
      const lng = ((((e.latlng.lng + 180) % 360) + 360) % 360) - 180;
      this.onPick(Math.max(-85, Math.min(85, e.latlng.lat)), lng);
    });
  }

  setTrips(trips: Trip[], selectedId: string | null): void {
    const map = this.map;
    if (!map) return;
    this.markers.forEach(m => m.remove());
    this.markers = trips.map(trip =>
      L.marker([trip.lat, trip.lng], {
        icon: pin('#f7a35c', trip.id === selectedId),
        title: trip.title,
        alt: trip.title,
        riseOnHover: true,
        zIndexOffset: trip.id === selectedId ? 500 : 0
      }).addTo(map).on('click', () => this.onSelect(trip.id)));
  }

  setDraft(at: [number, number] | null): void {
    this.draft?.remove();
    this.draft = null;
    if (this.map && at) {
      this.draft = L.marker(at, { icon: pin('#52d593', true), interactive: false, zIndexOffset: 1000 }).addTo(this.map);
    }
  }

  setPicking(picking: boolean): void {
    this.container.classList.toggle('is-picking', picking);
  }

  fit(trips: Trip[]): void {
    if (!this.map || !trips.length) return;
    this.map.invalidateSize();
    this.map.fitBounds(trips.map(t => [t.lat, t.lng]), { padding: [50, 50], maxZoom: 9 });
  }

  focus(lat: number, lng: number, minZoom = 7): void {
    if (!this.map) return;
    this.map.invalidateSize();
    this.map.flyTo([lat, lng], Math.max(this.map.getZoom(), minZoom), { duration: 0.8 });
  }

  resize(): void {
    this.map?.invalidateSize();
  }

  destroy(): void {
    this.basemap?.destroy();
    this.basemap = null;
    this.map?.remove();
    this.map = null;
    this.markers = [];
    this.draft = null;
  }
}
