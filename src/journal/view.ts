/** Journal tab: list, add, edit, and share personal trips. */
import { JournalMap } from './map';
import {
  authReturnError, authReturnPending, currentSession, JournalAccount, liveShareLink, loadAccount, loadCloudTrips, loadLiveShare,
  mergeLocalTrips, onAuthChange, saveCloudTrip, saveJournalName, sendLoginEmail, setShareEnabled,
  signInWithGoogle, signOut, deleteCloudTrip, verifyLoginCode
} from './cloud';
import { buildShareFile, buildShareLink, clearShareLink, hasShareLink, liveShareToken, readShareFile, readShareLink, SharedJournal } from './share';
import { clearTrips, deleteMissingTrips, deleteTrip, loadTrips, mediaFromFile, newId, parseYoutubeId, saveTrip, sortTrips, Trip, TripMedia } from './store';
import { mapsDirectionsUrl } from '../maps-link';

const NAME_KEY = 'journalName';
const SIGNED_IN_KEY = 'journalSignedIn';
const PENDING_EMAIL_KEY = 'journalPendingEmail';

function readPendingEmail(): string {
  try { return sessionStorage.getItem(PENDING_EMAIL_KEY) ?? ''; }
  catch { return ''; }
}

interface Draft {
  trip: Trip;
  isNew: boolean;
  placed: boolean;
  /** Field values a prefilled draft started with, to tell whether the user edited it. */
  prefill?: string;
}

const draftSnapshot = (t: Trip): string => JSON.stringify([t.title, t.place, t.date, t.notes, t.lat, t.lng, t.media.length]);

const esc = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function formatDate(date: string): string {
  if (!date) return '';
  const d = new Date(`${date}T00:00:00`);
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

const tripMeta = (t: Trip) => [t.place, formatDate(t.date)].filter(Boolean).join(' · ');
const youtubeThumb = (id: string) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

function today(): string {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export class JournalView {
  private root: HTMLElement | null = null;
  private map: JournalMap | null = null;
  private trips: Trip[] = [];
  private shared: SharedJournal | null = null;
  private selectedId: string | null = null;
  private draft: Draft | null = null;
  private sharing = false;
  private loaded: Promise<void> | null = null;
  private account: JournalAccount | null = null;
  private pendingEmail = readPendingEmail();
  private authWatching = false;
  private signedIn = false;
  private leaving: Promise<void> | null = null;
  private urls = new Map<string, string>();
  private pendingMedia = 0;
  private fitted = false;

  /** Reads a share link from the address bar, if present. */
  async openFromLink(): Promise<void> {
    this.draft = null;
    this.sharing = false;
    this.selectedId = null;
    this.fitted = false;
    try {
      const token = liveShareToken();
      this.shared = token ? await loadLiveShare(token) : await readShareLink();
      this.refresh();
    } catch {
      this.shared = null;
      clearShareLink();
      this.refresh();
      this.status('That journal link is incomplete, damaged, or turned off. Ask your friend to send it again.', true);
    }
  }

  mount(root: HTMLElement): void {
    this.unmount();
    this.root = root;
    root.innerHTML = `
      <div class="journal-layout">
        <div class="journal-map-wrap">
          <div class="journal-map" role="application" aria-label="Travel journal map"></div>
          <div class="map-discover-banner journal-hint" role="status"></div>
          <div class="map-controls">
            <button type="button" class="map-control-btn" data-action="fit" aria-label="Show all trips on map">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M4 15v5h5M15 20h5v-5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
              <span class="map-control-label">Fit trips</span>
            </button>
          </div>
        </div>
        <div class="journal-side">
          <p class="journal-status" role="status" hidden></p>
          <div class="journal-panel"></div>
        </div>
      </div>
      <input type="file" class="journal-import" accept=".html,text/html" hidden>`;
    root.addEventListener('click', this.onClick);
    root.addEventListener('submit', this.onSubmit);
    root.addEventListener('input', this.onInput);
    root.addEventListener('change', this.onChange);
    root.addEventListener('keydown', this.onKey);
  }

  unmount(): void {
    this.root?.removeEventListener('click', this.onClick);
    this.root?.removeEventListener('submit', this.onSubmit);
    this.root?.removeEventListener('input', this.onInput);
    this.root?.removeEventListener('change', this.onChange);
    this.root?.removeEventListener('keydown', this.onKey);
    this.map?.destroy();
    this.map = null;
    this.root = null;
    this.fitted = false;
    this.urls.forEach(u => URL.revokeObjectURL(u));
    this.urls.clear();
  }

  /** Called when the tab becomes visible; the map is created lazily. */
  async show(): Promise<void> {
    this.watchAuth();
    this.loaded ??= this.reloadTrips().catch(() => {
      this.loaded = null;
      this.status('This browser blocked storage, so trips can’t be saved here.', true);
    });
    await this.loaded;
    const container = this.find('.journal-map');
    if (!container) return;
    if (!this.map) {
      this.map = new JournalMap(container, (lat, lng) => this.pick(lat, lng), id => {
        if (!this.draft) this.select(id, false);
      });
    }
    this.map.resize();
    this.refresh();
    if (authReturnError) this.status(authReturnError, true);
    else if (authReturnPending && this.account) this.status('Signed in. Your trips are saved to this account.');
  }

  private rememberSignedIn(on: boolean): void {
    try {
      if (on) localStorage.setItem(SIGNED_IN_KEY, '1');
      else localStorage.removeItem(SIGNED_IN_KEY);
    } catch { /* The journal still works without this marker. */ }
  }

  private hadAccountCache(): boolean {
    try { return localStorage.getItem(SIGNED_IN_KEY) === '1'; }
    catch { return false; }
  }

  private setPendingEmail(email: string): void {
    this.pendingEmail = email;
    try {
      if (email) sessionStorage.setItem(PENDING_EMAIL_KEY, email);
      else sessionStorage.removeItem(PENDING_EMAIL_KEY);
    } catch { /* The waiting message is enough if this tab cannot store it. */ }
  }

  /** Opens a new trip draft at a known location. Call after the tab is visible. */
  async startTripAt(title: string, place: string, lat: number, lng: number): Promise<void> {
    await this.show();
    if (!this.map) return;
    if (this.shared) this.leaveShared();

    const open = this.draft;
    if (open) {
      const t = open.trip;
      const untouched = open.isNew && !this.pendingMedia && (open.prefill
        ? open.prefill === draftSnapshot(t)
        : !open.placed && !t.title.trim() && !t.place.trim() && !t.notes.trim() && !t.media.length);
      if (!untouched && !confirm('Discard the trip you’re editing and start a new one?')) {
        this.revealPanel();
        return;
      }
    }

    this.sharing = false;
    this.selectedId = null;
    const trip: Trip = {
      id: newId(), title: title.slice(0, 100), place: place.slice(0, 150), date: today(),
      notes: '', lat, lng, media: [], createdAt: Date.now()
    };
    this.draft = { trip, isNew: true, placed: true, prefill: draftSnapshot(trip) };
    if (this.loaded) this.status('');
    this.refresh();
    this.map.focus(lat, lng, 8);
    this.revealPanel();
  }

  hide(): void {
    this.root?.querySelectorAll('video').forEach(v => v.pause());
    this.root?.querySelectorAll<HTMLIFrameElement>('iframe').forEach(f => { f.src = f.src; });
  }

  private watchAuth(): void {
    if (this.authWatching) return;
    this.authWatching = true;
    onAuthChange(session => {
      if (session) {
        this.setPendingEmail('');
        this.signedIn = true;
        this.loaded = null;
        if (this.root && !this.root.closest('.view-panel:not(.active)')) void this.show();
        return;
      }
      if (!this.signedIn) return;
      this.signedIn = false;
      void this.leaveAccount();
    });
  }

  /** Drops the signed-in account copy from this device and clears the journal map. */
  private leaveAccount(): Promise<void> {
    this.leaving ??= this.forgetSignedInTrips().finally(() => { this.leaving = null; });
    return this.leaving;
  }

  private async forgetSignedInTrips(): Promise<void> {
    this.account = null;
    this.signedIn = false;
    this.selectedId = null;
    this.draft = null;
    this.sharing = false;
    this.trips = [];
    this.fitted = false;
    this.urls.forEach(url => URL.revokeObjectURL(url));
    this.urls.clear();
    this.loaded = null;
    this.rememberSignedIn(false);
    try { localStorage.removeItem(NAME_KEY); }
    catch { /* The journal can reopen without a saved name. */ }
    await clearTrips();
    if (this.root && !this.root.closest('.view-panel:not(.active)')) await this.show();
    else this.refresh();
  }

  private async reloadTrips(): Promise<void> {
    const session = await currentSession();
    if (!session) {
      this.account = null;
      this.signedIn = false;
      if (this.hadAccountCache()) {
        this.rememberSignedIn(false);
        try { localStorage.removeItem(NAME_KEY); }
        catch { /* The journal can reopen without a saved name. */ }
        await clearTrips();
      }
      this.trips = await loadTrips();
      return;
    }
    this.setPendingEmail('');
    this.signedIn = true;
    this.rememberSignedIn(true);
    this.account = await loadAccount();
    const local = await loadTrips();
    this.trips = await mergeLocalTrips(local);
    await deleteMissingTrips(new Set(this.trips.map(t => t.id)));
    for (const trip of this.trips) await saveTrip(trip);
    localStorage.setItem(NAME_KEY, this.account.journalName);
  }

  private async persistTrip(trip: Trip): Promise<void> {
    if (this.account) await saveCloudTrip(trip);
    await saveTrip(trip);
  }

  private async removeTrip(id: string): Promise<void> {
    if (this.account) await deleteCloudTrip(id);
    await deleteTrip(id);
  }

  private get visible(): Trip[] {
    return this.shared ? this.shared.trips : this.trips;
  }

  private find<T extends HTMLElement = HTMLElement>(selector: string): T | null {
    return this.root?.querySelector<T>(selector) ?? null;
  }

  private url(m: TripMedia): string {
    if (m.kind === 'youtube') return youtubeThumb(m.youtubeId);
    let url = this.urls.get(m.id);
    if (!url) {
      url = URL.createObjectURL(m.blob);
      this.urls.set(m.id, url);
    }
    return url;
  }

  private status(message: string, error = false): void {
    const el = this.find('.journal-status');
    if (!el) return;
    el.textContent = message;
    el.hidden = !message;
    el.classList.toggle('is-error', error);
  }

  private refresh(): void {
    const panel = this.find('.journal-panel');
    if (!panel || !this.map) return;
    const trips = this.visible;
    const selected = trips.find(t => t.id === this.selectedId);
    if (!selected) this.selectedId = null;

    const hint = this.find('.journal-hint')!;
    hint.hidden = !this.draft && (trips.length > 0 || Boolean(this.shared));
    hint.textContent = this.draft ? 'Tap the map to place your pin' : 'Tap the map to add your first trip';
    this.map.setPicking(!this.shared && (Boolean(this.draft) || trips.length === 0));
    this.map.setTrips(this.draft && !this.draft.isNew ? trips.filter(t => t.id !== this.draft!.trip.id) : trips, this.selectedId);
    this.map.setDraft(this.draft?.placed ? [this.draft.trip.lat, this.draft.trip.lng] : null);
    if (!this.fitted) {
      this.map.fit(trips);
      this.fitted = true;
    }

    if (this.draft) panel.innerHTML = this.formHtml(this.draft);
    else if (this.sharing) panel.innerHTML = this.shareHtml();
    else if (selected) panel.innerHTML = this.detailHtml(selected);
    else panel.innerHTML = this.listHtml();
  }

  private thumb(t: Trip): string {
    const m = t.media.find(x => x.kind !== 'video') ?? t.media[0];
    if (!m) return '<span class="journal-thumb" aria-hidden="true">📍</span>';
    if (m.kind === 'video') return `<span class="journal-thumb"><video src="${this.url(m)}#t=0.1" muted preload="metadata"></video></span>`;
    return `<span class="journal-thumb"><img src="${this.url(m)}" alt="" loading="lazy"></span>`;
  }

  private listHtml(): string {
    const trips = this.visible;
    const header = this.shared
      ? `<p class="eyebrow">Shared with you · view only</p><h2>${esc(this.shared.name)}</h2>
         <p class="journal-muted">${plural(trips.length, 'trip')}</p>
         <div class="journal-actions">
           <button type="button" class="secondary-button compact-button" data-action="leave">Go to my journal</button>
           ${trips.length ? '<button type="button" class="secondary-button compact-button" data-action="copy-shared">Save a copy</button>' : ''}
         </div>`
      : `<p class="eyebrow">${this.account ? esc(this.account.user.email ?? 'Signed in') : 'On this device'}</p><h2>My travel journal</h2>
         ${this.accountHtml()}
         <div class="journal-actions">
           <button type="button" class="primary-button compact-button" data-action="add">+ Add trip</button>
           ${trips.length ? '<button type="button" class="secondary-button compact-button" data-action="share">Share</button>' : ''}
           <button type="button" class="secondary-button compact-button" data-action="import">Open shared file</button>
         </div>`;
    const body = trips.length
      ? `<ul class="journal-list">${trips.map(t => `
          <li><button type="button" class="journal-item" data-action="select" data-id="${t.id}">
            ${this.thumb(t)}
            <span class="journal-item-text"><strong>${esc(t.title)}</strong>
              <span>${esc(tripMeta(t))}</span>
              ${t.media.length ? `<span>${this.mediaSummary(t)}</span>` : ''}</span>
          </button></li>`).join('')}</ul>`
      : `<div class="carousel-empty"><strong>${this.shared ? 'No trips here' : 'No trips yet'}</strong>
         <p>${this.shared ? 'This journal is empty.' : 'Pin a place you’ve been and add your photos, videos, and notes.'}</p></div>`;
    return header + body;
  }

  private accountHtml(): string {
    if (this.account) {
      return `<p class="journal-muted">Signed in. Trips sync to this account, up to 500 MB of photos and videos.</p>
        <div class="journal-actions"><button type="button" class="secondary-button compact-button" data-action="sign-out">Sign out</button></div>`;
    }
    if (this.pendingEmail) {
      return `<div class="journal-account">
          ${this.googleButton()}
          <form class="journal-form" data-form="login-code">
            <p class="journal-muted">Open the link in the email sent to ${esc(this.pendingEmail)}. The first email confirms the address. If that email also includes a code, enter it here.</p>
            <label>Code, if the email has one<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="8"></label>
            <div class="journal-actions">
              <button type="submit" class="secondary-button compact-button">Sign in with code</button>
              <button type="button" class="secondary-button compact-button" data-action="cancel-login">Use a different email</button>
            </div>
          </form>
        </div>`;
    }
    return `<div class="journal-account">
        <p class="journal-muted">Sign in to keep this journal on your other devices. You can still add trips without an account.</p>
        ${this.googleButton()}
        <p class="journal-or">or</p>
        <form class="journal-form" data-form="login">
          <label>Email<input name="email" type="email" autocomplete="email" required placeholder="you@example.com"></label>
          <div class="journal-actions"><button type="submit" class="secondary-button compact-button">Email me a sign-in link</button></div>
        </form>
      </div>`;
  }

  private googleButton(): string {
    return `<button type="button" class="secondary-button compact-button journal-google" data-action="google-login">
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5c-.3 1.5-1.1 2.8-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7z"/><path fill="#34A853" d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.9-3c-1.1.7-2.4 1.2-4 1.2-3.1 0-5.7-2.1-6.6-4.9H1.4v3.1C3.4 21.3 7.4 24 12 24z"/><path fill="#FBBC05" d="M5.4 14.4c-.2-.7-.4-1.5-.4-2.4s.1-1.6.4-2.4V6.5H1.4C.5 8.2 0 10 0 12s.5 3.8 1.4 5.5l4-3.1z"/><path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4C17.9 1.2 15.2 0 12 0 7.4 0 3.4 2.7 1.4 6.5l4 3.1C6.3 6.8 8.9 4.8 12 4.8z"/></svg>
      Continue with Google
    </button>`;
  }

  private mediaSummary(t: Trip): string {
    const photos = t.media.filter(m => m.kind === 'photo').length;
    const videos = t.media.length - photos;
    return [photos && plural(photos, 'photo'), videos && plural(videos, 'video')].filter(Boolean).join(' · ');
  }

  private detailHtml(t: Trip): string {
    const media = t.media.map(m => {
      if (m.kind === 'photo') return `<button type="button" class="journal-photo" data-action="zoom" aria-label="Enlarge photo"><img src="${this.url(m)}" alt="${esc(t.title)}"></button>`;
      if (m.kind === 'video') return `<video class="journal-wide" src="${this.url(m)}" controls playsinline preload="metadata"></video>`;
      return `<iframe class="journal-wide" src="https://www.youtube-nocookie.com/embed/${m.youtubeId}?rel=0&playsinline=1" title="YouTube video from ${esc(t.title)}" loading="lazy" allow="encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`;
    }).join('');
    return `
      <button type="button" class="detail-back-btn" data-action="back">← All trips</button>
      <h2 class="journal-title">${esc(t.title)}</h2>
      <p class="journal-muted">${esc(tripMeta(t))}</p>
      ${t.notes ? `<p class="journal-notes">${esc(t.notes)}</p>` : ''}
      ${media ? `<div class="journal-gallery">${media}</div>` : ''}
      <div class="journal-actions">
        <a class="secondary-button compact-button" href="${mapsDirectionsUrl(t.lat, t.lng)}" target="_blank" rel="noopener noreferrer">Open in Maps</a>
        ${this.shared ? '' : `<button type="button" class="secondary-button compact-button" data-action="edit">Edit</button>
        <button type="button" class="secondary-button compact-button danger-button" data-action="delete">Delete</button>`}
      </div>`;
  }

  private locationText(d: Draft): string {
    return d.placed ? `Pinned at ${d.trip.lat.toFixed(3)}, ${d.trip.lng.toFixed(3)}` : 'Search, tap the map, or use your location.';
  }

  private draftMediaHtml(): string {
    return (this.draft?.trip.media ?? []).map(m => `
      <div class="journal-draft-media">
        ${m.kind === 'video' ? `<video src="${this.url(m)}#t=0.1" muted preload="metadata"></video>` : `<img src="${this.url(m)}" alt="">`}
        ${m.kind !== 'photo' ? '<span aria-hidden="true">▶</span>' : ''}
        <button type="button" data-action="remove-media" data-id="${m.id}" aria-label="Remove ${m.kind === 'photo' ? 'photo' : 'video'}">✕</button>
      </div>`).join('');
  }

  private formHtml(d: Draft): string {
    const t = d.trip;
    return `
      <form class="journal-form" data-form="trip">
        <h2>${d.isNew ? 'Add a trip' : 'Edit trip'}</h2>
        <label>Title<input name="title" required maxlength="100" value="${esc(t.title)}" placeholder="Weekend in Yosemite"></label>
        <div class="journal-field">
          <label for="journalPlace">Place</label>
          <div class="journal-row">
            <input id="journalPlace" name="place" maxlength="150" value="${esc(t.place)}" placeholder="Search for a place" autocomplete="off">
            <button type="button" class="secondary-button compact-button" data-action="search">Search</button>
          </div>
          <ul class="journal-results"></ul>
          <div class="journal-row journal-between">
            <span class="journal-muted journal-location">${this.locationText(d)}</span>
            <button type="button" class="journal-link" data-action="locate">Use my location</button>
          </div>
        </div>
        <label>Date<input type="date" name="date" value="${esc(t.date)}"></label>
        <label>Notes<textarea name="notes" rows="4" maxlength="5000" placeholder="What made this trip memorable?">${esc(t.notes)}</textarea></label>
        <div class="journal-field">
          <span class="journal-label">Photos and videos</span>
          <div class="journal-draft-grid">${this.draftMediaHtml()}</div>
          <label class="secondary-button compact-button journal-upload">Add photos or videos
            <input type="file" class="visually-hidden journal-files" accept="image/*,video/*" multiple></label>
          <div class="journal-row">
            <input class="journal-youtube" type="url" inputmode="url" placeholder="Or paste a YouTube link" aria-label="YouTube link" form="journal-none">
            <button type="button" class="secondary-button compact-button" data-action="youtube">Add</button>
          </div>
        </div>
        <div class="journal-actions">
          <button type="submit" class="primary-button compact-button">Save trip</button>
          <button type="button" class="secondary-button compact-button" data-action="cancel">Cancel</button>
        </div>
      </form>`;
  }

  private shareHtml(): string {
    const name = localStorage.getItem(NAME_KEY) ?? 'My travel journal';
    const uploads = this.trips.flatMap(t => t.media).filter(m => m.kind !== 'youtube');
    const mb = uploads.reduce((sum, m) => sum + m.blob.size, 0) / 1048576 * 1.37;
    return `
      <button type="button" class="detail-back-btn" data-action="back">← All trips</button>
      <div class="journal-form">
        <h2>Share your journal</h2>
        <p class="journal-muted">Friends get a view-only copy. They do not need an account.</p>
        <label>Journal name<input class="journal-name" maxlength="80" value="${esc(name)}"></label>
        ${this.account ? `<section class="journal-share-option">
          <h3>Live link</h3>
          <p class="journal-muted">Shows your current trips, including uploaded photos and videos. Turn it off anytime.</p>
          <button type="button" class="${this.account.shareEnabled ? 'secondary-button' : 'primary-button'} compact-button" data-action="toggle-live-share">${this.account.shareEnabled ? 'Turn off live link' : 'Create live link'}</button>
          ${this.account.shareEnabled && this.account.shareToken ? `<input class="journal-share-url journal-live-url" readonly aria-label="Live share link" value="${esc(liveShareLink(this.account.shareToken))}">` : ''}
        </section>` : ''}
        <section class="journal-share-option">
          <h3>Snapshot link</h3>
          <p class="journal-muted">Includes pins, notes, and YouTube videos as they are now.${uploads.length ? ' Uploaded photos and videos are left out.' : ''}</p>
          <button type="button" class="${this.account ? 'secondary-button' : 'primary-button'} compact-button" data-action="share-link">Create link</button>
          <input class="journal-share-url" readonly aria-label="Share link" hidden>
        </section>
        <section class="journal-share-option">
          <h3>File with photos and videos</h3>
          <p class="journal-muted">A single web page (${mb < 1 ? 'under 1' : `about ${Math.round(mb)}`} MB) that opens in any browser. It also works as a backup.</p>
          <button type="button" class="secondary-button compact-button" data-action="share-file">Download file</button>
        </section>
      </div>`;
  }

  private select(id: string, fly: boolean): void {
    this.selectedId = id;
    this.sharing = false;
    this.status('');
    this.refresh();
    const trip = this.visible.find(t => t.id === id);
    if (trip && fly) this.map?.focus(trip.lat, trip.lng);
    if (!fly) this.revealPanel();
  }

  private revealPanel(): void {
    const side = this.find('.journal-side');
    if (side) {
      side.scrollTop = 0;
      if (window.matchMedia('(max-width: 900px)').matches) side.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  private startDraft(trip?: Trip): void {
    this.draft = trip
      ? { trip: { ...trip, media: [...trip.media] }, isNew: false, placed: true }
      : { trip: { id: newId(), title: '', place: '', date: today(), notes: '', lat: 0, lng: 0, media: [], createdAt: Date.now() }, isNew: true, placed: false };
    this.status('');
    this.refresh();
  }

  private pick(lat: number, lng: number): void {
    if (this.shared || this.sharing) return;
    if (!this.draft) {
      if (this.trips.length) return;
      this.startDraft();
      this.revealPanel();
    }
    this.place(lat, lng);
  }

  private place(lat: number, lng: number): void {
    if (!this.draft) return;
    this.draft.trip.lat = lat;
    this.draft.trip.lng = lng;
    this.draft.placed = true;
    this.map?.setDraft([lat, lng]);
    const label = this.find('.journal-location');
    if (label) label.textContent = this.locationText(this.draft);
  }

  private async search(): Promise<void> {
    const query = this.draft?.trip.place.trim();
    const list = this.find('.journal-results');
    if (!list) return;
    if (!query) return this.status('Type a place to search for.', true);
    this.status('');
    list.innerHTML = '<li class="journal-muted">Searching…</li>';
    try {
      const res = await fetch(`https://photon.komoot.io/api/?limit=5&lang=en&q=${encodeURIComponent(query)}`);
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json() as { features: { properties: Record<string, string>; geometry: { coordinates: [number, number] } }[] };
      const seen = new Set<string>();
      const items = data.features.map(({ properties: p, geometry }) => {
        const label = [...new Set([p.name ?? p.street, p.city, p.state, p.country].filter(Boolean))].join(', ');
        if (!label || seen.has(label)) return '';
        seen.add(label);
        const [lng, lat] = geometry.coordinates;
        return `<li><button type="button" data-action="result" data-lat="${Number(lat)}" data-lng="${Number(lng)}">${esc(label)}</button></li>`;
      }).join('');
      list.innerHTML = items || '<li class="journal-muted">No places found. Try another name or tap the map.</li>';
    } catch {
      list.innerHTML = '<li class="journal-muted">Search isn’t available right now. Tap the map to place your pin.</li>';
    }
  }

  private syncDraftMedia(): void {
    const grid = this.find('.journal-draft-grid');
    if (grid) grid.innerHTML = this.draftMediaHtml();
  }

  private addYoutube(): void {
    const input = this.find<HTMLInputElement>('.journal-youtube');
    if (!input || !this.draft) return;
    const youtubeId = parseYoutubeId(input.value);
    if (!youtubeId) return this.status('That doesn’t look like a YouTube video link.', true);
    this.draft.trip.media.push({ id: newId(), kind: 'youtube', youtubeId });
    input.value = '';
    this.status('');
    this.syncDraftMedia();
  }

  private async addFiles(files: File[]): Promise<void> {
    const draft = this.draft;
    if (!draft) return;
    const errors: string[] = [];
    this.pendingMedia++;
    this.status('Adding files…');
    for (const file of files) {
      try {
        draft.trip.media.push(await mediaFromFile(file));
        this.syncDraftMedia();
      } catch (err) {
        errors.push((err as Error).message);
      }
    }
    this.pendingMedia--;
    this.status(errors.join(' '), errors.length > 0);
  }

  private journalName(): string {
    const name = this.find<HTMLInputElement>('.journal-name')?.value.trim() || 'My travel journal';
    localStorage.setItem(NAME_KEY, name);
    if (this.account) void saveJournalName(name).catch(() => undefined);
    return name;
  }

  private async shareLink(): Promise<void> {
    const name = this.journalName();
    const url = await buildShareLink(name, this.trips);
    const field = this.find<HTMLInputElement>('.journal-share-url');
    if (field) {
      field.value = url;
      field.hidden = false;
      field.select();
    }
    const long = url.length > 8000 ? ' This link is long and some apps may cut it off. The file is safer.' : '';
    if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
      try {
        await navigator.share({ title: name, url });
        return this.status(long.trim());
      } catch (err) {
        if ((err as Error).name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      this.status(`Link copied.${long}`);
    } catch {
      this.status(`Copy the link below.${long}`);
    }
  }

  private async shareFile(button: HTMLButtonElement): Promise<void> {
    button.disabled = true;
    this.status('Preparing file…');
    try {
      const file = await buildShareFile(this.journalName(), this.trips);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      this.status(`Downloaded ${file.name}. Send it to your friends.`);
    } catch {
      this.status('The file couldn’t be created. Try removing large videos.', true);
    } finally {
      button.disabled = false;
    }
  }

  private leaveShared(): void {
    clearShareLink();
    this.shared = null;
    this.selectedId = null;
    this.fitted = false;
    this.refresh();
  }

  private onInput = (e: Event): void => {
    const el = e.target as HTMLInputElement;
    if (!this.draft || !el.closest('[data-form="trip"]')) return;
    if (el.name === 'title' || el.name === 'place' || el.name === 'date' || el.name === 'notes') {
      this.draft.trip[el.name] = el.value;
    }
  };

  private onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Enter') return;
    const el = e.target as HTMLElement;
    if (el.id === 'journalPlace') {
      e.preventDefault();
      void this.search();
    } else if (el.classList.contains('journal-youtube')) {
      e.preventDefault();
      this.addYoutube();
    }
  };

  private onChange = async (e: Event): Promise<void> => {
    const el = e.target as HTMLInputElement;
    if (el.type !== 'file' || !el.files?.length) return;
    const files = [...el.files];
    el.value = '';
    if (el.classList.contains('journal-files')) return this.addFiles(files);
    try {
      this.shared = await readShareFile(files[0]);
      this.selectedId = null;
      this.fitted = false;
      this.status('');
      this.refresh();
    } catch {
      this.status('That file isn’t a travel journal exported from this app.', true);
    }
  };

  private onSubmit = async (e: Event): Promise<void> => {
    e.preventDefault();
    const form = (e.target as HTMLElement).closest('form');
    if (form?.dataset.form === 'login') {
      const email = this.find<HTMLInputElement>('[data-form="login"] [name="email"]')?.value.trim() ?? '';
      if (!email) return this.status('Enter your email address.', true);
      try {
        await sendLoginEmail(email);
        this.setPendingEmail(email);
        this.status('Check your email and open the link to finish signing in.');
        this.refresh();
      } catch (err) {
        this.status(err instanceof Error ? err.message : 'Couldn’t send the sign-in email.', true);
      }
      return;
    }
    if (form?.dataset.form === 'login-code') {
      const code = this.find<HTMLInputElement>('[name="code"]')?.value.trim() ?? '';
      if (!code) return this.status('Open the link in the email, or enter the code if the email includes one.', true);
      try {
        await verifyLoginCode(this.pendingEmail, code);
        this.setPendingEmail('');
        this.loaded = null;
        await this.show();
        this.status('Signed in. Your trips are saved to this account.');
      } catch (err) {
        this.status(err instanceof Error ? err.message : 'That code didn’t work.', true);
      }
      return;
    }
    const draft = this.draft;
    if (!draft) return;
    if (this.pendingMedia) return this.status('Wait for your files to finish loading.', true);
    if (this.find<HTMLInputElement>('.journal-youtube')?.value.trim()) {
      this.addYoutube();
      if (this.find<HTMLInputElement>('.journal-youtube')?.value) return;
    }
    const trip = { ...draft.trip, title: draft.trip.title.trim(), place: draft.trip.place.trim(), notes: draft.trip.notes.trim() };
    if (!trip.title) return this.status('Give your trip a title.', true);
    if (!draft.placed) return this.status('Choose a location for this trip first.', true);
    try {
      await this.persistTrip(trip);
    } catch (err) {
      return this.status(err instanceof Error ? err.message : 'Couldn’t save this trip. Your device may be out of storage.', true);
    }
    this.trips = sortTrips([trip, ...this.trips.filter(t => t.id !== trip.id)]);
    this.draft = null;
    this.select(trip.id, false);
    this.status('Trip saved.');
  };

  private onClick = async (e: Event): Promise<void> => {
    const target = e.target as HTMLElement;
    if (target.classList.contains('journal-share-url')) (target as HTMLInputElement).select();
    const button = target.closest<HTMLButtonElement>('[data-action]');
    if (!button) return;
    const { action, id = '' } = button.dataset;
    const selected = this.visible.find(t => t.id === this.selectedId);

    switch (action) {
      case 'fit': return this.map?.fit(this.visible);
      case 'add': this.startDraft(); return this.find<HTMLInputElement>('[name="title"]')?.focus();
      case 'select': return this.select(id, true);
      case 'back':
        this.selectedId = null;
        this.sharing = false;
        this.status('');
        return this.refresh();
      case 'edit': return selected && this.startDraft(selected);
      case 'cancel':
        this.draft = null;
        this.status('');
        return this.refresh();
      case 'delete':
        if (!selected || !confirm(`Delete "${selected.title}" and its photos and videos?`)) return;
        try {
          await this.removeTrip(selected.id);
        } catch (err) {
          return this.status(err instanceof Error ? err.message : 'Couldn’t delete this trip.', true);
        }
        this.trips = this.trips.filter(t => t.id !== selected.id);
        this.refresh();
        return this.status('Trip deleted.');
      case 'zoom': {
        const big = button.classList.toggle('journal-wide');
        button.setAttribute('aria-label', big ? 'Shrink photo' : 'Enlarge photo');
        return;
      }
      case 'search': return this.search();
      case 'result': {
        if (!this.draft) return;
        const lat = Number(button.dataset.lat);
        const lng = Number(button.dataset.lng);
        this.draft.trip.place = (button.textContent ?? '').slice(0, 150);
        this.find<HTMLInputElement>('#journalPlace')!.value = this.draft.trip.place;
        this.find('.journal-results')!.innerHTML = '';
        this.place(lat, lng);
        return this.map?.focus(lat, lng, 9);
      }
      case 'locate':
        if (!navigator.geolocation) return this.status('Location isn’t available on this device.', true);
        navigator.geolocation.getCurrentPosition(
          ({ coords }) => {
            this.place(coords.latitude, coords.longitude);
            this.map?.focus(coords.latitude, coords.longitude, 11);
          },
          () => this.status('Couldn’t get your location. Search or tap the map instead.', true),
          { timeout: 12000 });
        return;
      case 'youtube': return this.addYoutube();
      case 'remove-media':
        if (this.draft) this.draft.trip.media = this.draft.trip.media.filter(m => m.id !== id);
        return this.syncDraftMedia();
      case 'share':
        this.sharing = true;
        this.status('');
        return this.refresh();
      case 'share-link':
        return this.shareLink().catch(() => this.status('This browser can’t create a link. Try the file instead.', true));
      case 'share-file': return this.shareFile(button);
      case 'import': return this.find<HTMLInputElement>('.journal-import')?.click();
      case 'google-login':
        try {
          this.status('Opening Google sign-in…');
          await signInWithGoogle();
        } catch (err) {
          this.status(err instanceof Error ? err.message : 'Couldn’t start Google sign-in.', true);
        }
        return;
      case 'cancel-login':
        this.setPendingEmail('');
        this.status('');
        return this.refresh();
      case 'sign-out':
        try {
          await signOut();
          await this.leaveAccount();
          this.status('Signed out. Account trips are no longer on this device.');
        } catch (err) {
          this.status(err instanceof Error ? err.message : 'Couldn’t sign out.', true);
        }
        return;
      case 'toggle-live-share':
        if (!this.account) return;
        try {
          this.account = await setShareEnabled(!this.account.shareEnabled);
          this.refresh();
          this.status(this.account.shareEnabled ? 'Live link is on. Anyone with the link can view this journal.' : 'Live link is off.');
        } catch (err) {
          this.status(err instanceof Error ? err.message : 'Couldn’t update sharing.', true);
        }
        return;
      case 'leave':
        this.status('');
        return this.leaveShared();
      case 'copy-shared': {
        if (!this.shared || !confirm(`Add ${plural(this.shared.trips.length, 'trip')} to your own journal?`)) return;
        try {
          for (const trip of this.shared.trips) await this.persistTrip(trip);
        } catch {
          this.trips = this.account ? await loadCloudTrips().catch(() => loadTrips()) : await loadTrips();
          return this.status('Couldn’t save every trip. Your device may be out of storage.', true);
        }
        this.trips = this.account ? await loadCloudTrips() : await loadTrips();
        this.leaveShared();
        return this.status('Saved to your journal.');
      }
    }
  };
}

export { hasShareLink };
