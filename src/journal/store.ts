/**
 * Travel journal data, kept in IndexedDB so photos and videos fit.
 * Fully separate from the wilderness catalog and its localStorage keys.
 */

export type TripMedia =
  | { id: string; kind: 'photo'; name: string; blob: Blob }
  | { id: string; kind: 'video'; name: string; blob: Blob }
  | { id: string; kind: 'youtube'; youtubeId: string };

export interface Trip {
  id: string;
  title: string;
  place: string;
  /** YYYY-MM-DD or empty. */
  date: string;
  notes: string;
  lat: number;
  lng: number;
  media: TripMedia[];
  createdAt: number;
}

export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const MAX_PHOTO_EDGE = 1600;

export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

/** Newest trips first; undated trips last. */
export function sortTrips(trips: Trip[]): Trip[] {
  return [...trips].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('mapwilderness-journal', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('trips', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch(err => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

async function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction('trips', mode);
    const req = run(tx.objectStore('trips'));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Storage was interrupted.'));
  });
}

export async function loadTrips(): Promise<Trip[]> {
  return sortTrips(await transact<Trip[]>('readonly', s => s.getAll()));
}

export async function saveTrip(trip: Trip): Promise<void> {
  await transact('readwrite', s => s.put(trip));
  // Ask the browser not to evict journal data under storage pressure.
  navigator.storage?.persist?.().catch(() => undefined);
}

export async function deleteTrip(id: string): Promise<void> {
  await transact('readwrite', s => s.delete(id));
}

/** Removes every trip cached on this device. */
export async function clearTrips(): Promise<void> {
  await transact('readwrite', s => s.clear());
}

/** Drops cached trips that are no longer in the signed-in journal. */
export async function deleteMissingTrips(keep: Set<string>): Promise<void> {
  const trips = await loadTrips();
  for (const trip of trips) {
    if (!keep.has(trip.id)) await deleteTrip(trip.id);
  }
}

/** Extracts the 11-character id from common YouTube link formats. */
export function parseYoutubeId(input: string): string | null {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  let id: string | null = null;
  if (host === 'youtu.be') {
    id = url.pathname.split('/')[1];
  } else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = url.searchParams.get('v') ?? url.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/]+)/)?.[1] ?? null;
  }
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

/** Downscales a photo and re-encodes it, which also strips embedded GPS metadata. */
async function shrinkPhoto(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, MAX_PHOTO_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('encode failed'))), 'image/jpeg', 0.85));
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function mediaFromFile(file: File): Promise<TripMedia> {
  if (file.type.startsWith('image/')) {
    try {
      return { id: newId(), kind: 'photo', name: file.name, blob: await shrinkPhoto(file) };
    } catch {
      throw new Error(`"${file.name}" couldn't be read. Try a JPEG or PNG photo.`);
    }
  }
  if (file.type.startsWith('video/')) {
    if (file.size > MAX_VIDEO_BYTES) throw new Error(`"${file.name}" is over 100 MB. Use a shorter clip or a YouTube link.`);
    return { id: newId(), kind: 'video', name: file.name, blob: file };
  }
  throw new Error(`"${file.name}" isn't a photo or video.`);
}
