/**
 * Signed-in journal sync. Trips stay readable offline from IndexedDB;
 * this module copies them to the signed-in account and back.
 */
import { createClient, Session, SupabaseClient, User } from '@supabase/supabase-js';
import { JOURNAL_MEDIA_BUCKET, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../supabase.config';
import { SharedJournal } from './share';
import { newId, sortTrips, Trip, TripMedia } from './store';

/** Read before the client consumes the magic-link fragment. */
const authHash = new URLSearchParams(location.hash.startsWith('#') ? location.hash.slice(1) : '');
const authQuery = new URLSearchParams(location.search);
export const authReturnError = (authHash.get('error_description') || authQuery.get('error_description') || '').replace(/\+/g, ' ');
export const authReturnPending = Boolean(
  authHash.get('access_token') || authHash.get('error') || authQuery.get('code') || authReturnError
);

const client: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' }
});

interface TripRow {
  id: string;
  title: string;
  place: string;
  trip_date: string | null;
  notes: string;
  lat: number;
  lng: number;
  created_at: number;
}

interface MediaRow {
  id: string;
  trip_id: string;
  kind: 'photo' | 'video' | 'youtube';
  name: string;
  youtube_id: string | null;
  storage_path: string | null;
  content_type: string | null;
  byte_size: number;
  sort_order: number;
}

export interface JournalAccount {
  user: User;
  journalName: string;
  shareEnabled: boolean;
  shareToken: string | null;
}

function fail(error: { message: string } | null, fallback: string): never {
  throw new Error(error?.message || fallback);
}

export function onAuthChange(handler: (session: Session | null) => void): void {
  client.auth.onAuthStateChange((_event, session) => handler(session));
}

export async function currentSession(): Promise<Session | null> {
  const { data } = await client.auth.getSession();
  return data.session;
}

export async function sendLoginEmail(email: string): Promise<void> {
  const { error } = await client.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: true, emailRedirectTo: `${location.origin}${location.pathname}` }
  });
  if (error) fail(error, 'Couldn’t send the sign-in email.');
}

export async function verifyLoginCode(email: string, token: string): Promise<void> {
  const { error } = await client.auth.verifyOtp({ email, token, type: 'email' });
  if (error) throw new Error('That code didn’t work. Open the link in the email, or request a new one.');
}

export async function signInWithGoogle(): Promise<void> {
  try {
    const settings = await fetch(`${SUPABASE_URL}/auth/v1/settings`, {
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY }
    });
    if (settings.ok) {
      const body = await settings.json() as { external?: { google?: boolean } };
      if (!body.external?.google) throw new Error('Google sign-in isn’t turned on for this journal yet.');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('isn’t turned on')) throw err;
  }
  const { error } = await client.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: `${location.origin}${location.pathname}` }
  });
  if (!error) return;
  if (/not enabled|unsupported provider/i.test(error.message)) {
    throw new Error('Google sign-in isn’t turned on for this journal yet.');
  }
  fail(error, 'Couldn’t start Google sign-in.');
}

export async function signOut(): Promise<void> {
  const { error } = await client.auth.signOut();
  if (error) fail(error, 'Couldn’t sign out.');
}

async function requireUser(): Promise<User> {
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) throw new Error('Sign in to sync your journal.');
  return data.user;
}

export async function loadAccount(): Promise<JournalAccount> {
  const user = await requireUser();
  const { data, error } = await client.from('journal_profiles').select('journal_name, share_enabled, share_token').eq('id', user.id).maybeSingle();
  if (error) fail(error, 'Couldn’t load your account.');
  if (!data) {
    const created = await client.from('journal_profiles').insert({ id: user.id }).select('journal_name, share_enabled, share_token').single();
    if (created.error) fail(created.error, 'Couldn’t create your journal account.');
    return { user, journalName: created.data.journal_name, shareEnabled: created.data.share_enabled, shareToken: created.data.share_token };
  }
  return { user, journalName: data.journal_name, shareEnabled: data.share_enabled, shareToken: data.share_token };
}

export async function saveJournalName(name: string): Promise<void> {
  const user = await requireUser();
  const { error } = await client.from('journal_profiles').update({ journal_name: name, updated_at: new Date().toISOString() }).eq('id', user.id);
  if (error) fail(error, 'Couldn’t save the journal name.');
}

function shareToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export async function setShareEnabled(enabled: boolean): Promise<JournalAccount> {
  const account = await loadAccount();
  const token = account.shareToken ?? shareToken();
  const { error } = await client.from('journal_profiles').update({
    share_enabled: enabled,
    share_token: token,
    updated_at: new Date().toISOString()
  }).eq('id', account.user.id);
  if (error) fail(error, 'Couldn’t update sharing.');
  return { ...account, shareEnabled: enabled, shareToken: token };
}

export function liveShareLink(token: string): string {
  return `${location.origin}${location.pathname}#share=${token}`;
}

async function downloadMedia(row: MediaRow): Promise<TripMedia | null> {
  if (row.kind === 'youtube' && row.youtube_id) return { id: row.id, kind: 'youtube', youtubeId: row.youtube_id };
  if (!row.storage_path || (row.kind !== 'photo' && row.kind !== 'video')) return null;
  const { data, error } = await client.storage.from(JOURNAL_MEDIA_BUCKET).download(row.storage_path);
  if (error || !data) return null;
  return { id: row.id, kind: row.kind, name: row.name, blob: data };
}

export async function loadCloudTrips(): Promise<Trip[]> {
  const user = await requireUser();
  const trips = await client.from('journal_trips').select('id, title, place, trip_date, notes, lat, lng, created_at').eq('user_id', user.id);
  if (trips.error) fail(trips.error, 'Couldn’t load your trips.');
  const media = await client.from('journal_media').select('id, trip_id, kind, name, youtube_id, storage_path, content_type, byte_size, sort_order').eq('user_id', user.id).order('sort_order');
  if (media.error) fail(media.error, 'Couldn’t load trip photos and videos.');
  const byTrip = new Map<string, MediaRow[]>();
  for (const row of (media.data ?? []) as MediaRow[]) {
    const list = byTrip.get(row.trip_id) ?? [];
    list.push(row);
    byTrip.set(row.trip_id, list);
  }
  const loaded: Trip[] = [];
  for (const row of (trips.data ?? []) as TripRow[]) {
    const items: TripMedia[] = [];
    for (const mediaRow of byTrip.get(row.id) ?? []) {
      const item = await downloadMedia(mediaRow);
      if (item) items.push(item);
    }
    loaded.push({
      id: row.id,
      title: row.title,
      place: row.place,
      date: row.trip_date ?? '',
      notes: row.notes,
      lat: row.lat,
      lng: row.lng,
      media: items,
      createdAt: Number(row.created_at)
    });
  }
  return sortTrips(loaded);
}

async function usedBytes(userId: string, exceptTripId?: string): Promise<number> {
  let query = client.from('journal_media').select('byte_size, trip_id').eq('user_id', userId);
  const { data, error } = await query;
  if (error) fail(error, 'Couldn’t check journal storage.');
  return (data ?? []).reduce((sum, row) => sum + (row.trip_id === exceptTripId ? 0 : Number(row.byte_size)), 0);
}

export async function saveCloudTrip(trip: Trip): Promise<void> {
  const user = await requireUser();
  const uploadBytes = trip.media.reduce((sum, m) => sum + (m.kind === 'youtube' ? 0 : m.blob.size), 0);
  if (await usedBytes(user.id, trip.id) + uploadBytes > 500 * 1024 * 1024) {
    throw new Error('This journal is over the 500 MB storage limit. Remove some photos or videos.');
  }

  const tripWrite = await client.from('journal_trips').upsert({
    id: trip.id,
    user_id: user.id,
    title: trip.title,
    place: trip.place,
    trip_date: trip.date || null,
    notes: trip.notes,
    lat: trip.lat,
    lng: trip.lng,
    created_at: trip.createdAt,
    updated_at: new Date().toISOString()
  });
  if (tripWrite.error) fail(tripWrite.error, 'Couldn’t save this trip to your account.');

  const existing = await client.from('journal_media').select('id, storage_path').eq('trip_id', trip.id).eq('user_id', user.id);
  if (existing.error) fail(existing.error, 'Couldn’t update trip media.');
  const keep = new Set(trip.media.map(m => m.id));
  const removed = (existing.data ?? []).filter(row => !keep.has(row.id));
  if (removed.length) {
    const paths = removed.map(row => row.storage_path).filter((path): path is string => Boolean(path));
    if (paths.length) await client.storage.from(JOURNAL_MEDIA_BUCKET).remove(paths);
    const del = await client.from('journal_media').delete().in('id', removed.map(row => row.id));
    if (del.error) fail(del.error, 'Couldn’t remove old trip media.');
  }

  for (const [index, media] of trip.media.entries()) {
    if (media.kind === 'youtube') {
      const row = await client.from('journal_media').upsert({
        id: media.id, trip_id: trip.id, user_id: user.id, kind: 'youtube', name: '',
        youtube_id: media.youtubeId, storage_path: null, content_type: null, byte_size: 0, sort_order: index
      });
      if (row.error) fail(row.error, 'Couldn’t save a YouTube video.');
      continue;
    }
    const path = `${user.id}/${media.id}`;
    const uploaded = await client.storage.from(JOURNAL_MEDIA_BUCKET).upload(path, media.blob, {
      upsert: true,
      contentType: media.blob.type || (media.kind === 'photo' ? 'image/jpeg' : 'video/mp4')
    });
    if (uploaded.error) fail(uploaded.error, `Couldn’t upload “${media.name}”.`);
    const row = await client.from('journal_media').upsert({
      id: media.id, trip_id: trip.id, user_id: user.id, kind: media.kind, name: media.name,
      youtube_id: null, storage_path: path, content_type: media.blob.type || null, byte_size: media.blob.size, sort_order: index
    });
    if (row.error) fail(row.error, 'Couldn’t save trip media.');
  }
}

export async function deleteCloudTrip(id: string): Promise<void> {
  const user = await requireUser();
  const media = await client.from('journal_media').select('storage_path').eq('trip_id', id).eq('user_id', user.id);
  if (media.error) fail(media.error, 'Couldn’t delete this trip.');
  const paths = (media.data ?? []).map(row => row.storage_path).filter((path): path is string => Boolean(path));
  const del = await client.from('journal_trips').delete().eq('id', id).eq('user_id', user.id);
  if (del.error) fail(del.error, 'Couldn’t delete this trip.');
  if (paths.length) await client.storage.from(JOURNAL_MEDIA_BUCKET).remove(paths);
}

/** Uploads trips that exist only on this device, then returns the account copy. */
export async function mergeLocalTrips(local: Trip[]): Promise<Trip[]> {
  const cloud = await loadCloudTrips();
  const known = new Set(cloud.map(t => t.id));
  for (const trip of local) {
    if (!known.has(trip.id)) await saveCloudTrip(trip);
  }
  return loadCloudTrips();
}

interface SharedMedia {
  id: string;
  kind: 'photo' | 'video' | 'youtube';
  name?: string;
  youtubeId?: string | null;
}

interface SharedTrip {
  id: string;
  title: string;
  place: string;
  date: string;
  notes: string;
  lat: number;
  lng: number;
  createdAt: number;
  media: SharedMedia[];
}

export async function loadLiveShare(token: string): Promise<SharedJournal> {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/shared-journal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_PUBLISHABLE_KEY },
    body: JSON.stringify({ token })
  });
  if (!res.ok) throw new Error('That shared journal is unavailable or the link was turned off.');
  const body = await res.json() as { journal: { name: string; trips: SharedTrip[] }; urls: Record<string, string> };
  const trips: Trip[] = [];
  for (const trip of body.journal.trips ?? []) {
    const media: TripMedia[] = [];
    for (const item of trip.media ?? []) {
      if (item.kind === 'youtube' && item.youtubeId) {
        media.push({ id: item.id || newId(), kind: 'youtube', youtubeId: item.youtubeId });
        continue;
      }
      const url = body.urls[item.id];
      if (!url || (item.kind !== 'photo' && item.kind !== 'video')) continue;
      const file = await fetch(url);
      if (!file.ok) continue;
      media.push({ id: item.id || newId(), kind: item.kind, name: item.name ?? '', blob: await file.blob() });
    }
    trips.push({
      id: trip.id || newId(),
      title: trip.title || 'Untitled trip',
      place: trip.place ?? '',
      date: trip.date ?? '',
      notes: trip.notes ?? '',
      lat: trip.lat,
      lng: trip.lng,
      media,
      createdAt: Number(trip.createdAt) || Date.now()
    });
  }
  return { name: body.journal.name || 'Travel journal', trips: sortTrips(trips) };
}
