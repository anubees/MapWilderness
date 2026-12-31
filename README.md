# MapWilderness

Curated wilderness videos on an interactive map. Fully offline, installable, with favorites stored locally.

Built with TypeScript and esbuild. Journal sign-in uses Supabase.

## Features

- **334 curated videos** across all 50 US states (plus a separate **preferred** catalog for featured picks)
- **7 wilderness categories** — lush green, mountains, red rock, desert, caves, canyons, and glaciers
- **Interactive map** — click states, explore wilderness markers, watch in-app
- **Real YouTube links** to wilderness hiking and backpacking content
- **Offline-first** — app shell cached via service worker
- **Installable** — add to home screen on mobile and desktop
- **Favorites** — saved in `localStorage`
- **Want to go** — a separate list of places you plan to visit, kept apart from saved videos
- **Open in Maps** — directions to a hike or journal pin in Apple Maps or Google Maps
- **Travel journal** — a separate tab for your own trips, photos, and videos. Without an account, trips stay in IndexedDB on this device. Sign in with Google or the email link to sync them across devices, up to 500 MB. Signing out clears the account trips from this device and from the journal map. The first email confirms the address. Add this site’s URL to the Supabase Auth redirect list so Google and the email link return here. Google also needs a Web client ID and secret on the Supabase Google provider, with the Supabase callback URL registered in Google Cloud. Share a snapshot link, a live link when signed in, or a standalone HTML file. Place search uses [Photon](https://photon.komoot.io).
- **Visited map** — journal trips appear as orange pins on Explore, with a count of states hiked
- **I’ve been here** — start a prefilled journal entry from any video’s detail page
- **Search & filters** — search by place, title, creator, tags, category, or state, and filter by difficulty, hike length, nearby distance, category, and state
- **30 themes** — preview via the header theme toggle

## Quick Start

```bash
npm install
npm run build
npm run serve
```

Open [http://localhost:8000](http://localhost:8000)

### Development

```bash
npm run dev      # Watch mode (rebuilds on save)
npm run serve    # Serve dist/ on port 8000
```

## Project Structure

```
src/
├── app.ts              # Entry point + service worker registration
├── ui.ts               # UI renderer
├── map.ts              # Leaflet map + state boundaries
├── data.ts             # Catalog filter/search layer
├── catalog/            # Video catalog loader
├── journal/            # Personal travel journal
├── supabase.config.ts  # Public Supabase URL and publishable key
├── geo/                # Map regions (US today; extensible)
├── videos.catalog.json           # Main curated wilderness list
├── preferred.videos.catalog.json # Featured picks (shown first; empty by default)
├── types.ts            # TypeScript interfaces
├── service-worker.ts   # Cache strategy
├── index.html
├── manifest.json
├── styles.css
├── assets/geo/         # Local US state boundaries (GeoJSON)
└── assets/icons/
dist/                   # Build output (generated)
```

## Testing the PWA

1. Run `npm run build && npm run serve`
2. Open DevTools → Application → Service Workers
3. Toggle **Offline** and reload — the app shell should still load
4. Use Chrome/Edge **Install** prompt to add to home screen

## Deploy

Build with `npm run build`, then deploy the `dist/` folder to any static host (Netlify, GitHub Pages, Cloudflare Pages, etc.).

Serve over HTTPS for full PWA install support.
