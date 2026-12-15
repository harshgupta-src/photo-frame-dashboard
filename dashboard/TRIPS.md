# Trips tab

The Trips tab shows **Trip Desk**, Harsh's itinerary app: a log of trips, each day as a list and on a map, every
booking, what still needs booking, and Fare Hawk's flight options and price history. It's on phones, iPads and
browsers; the frame never shows it (`js/views/trips.js` removes the tab when the kiosk's `window.HomeHQ` is present).
The same app also runs on its own at `/trips/` (open `https://frame-data.<subdomain>.workers.dev/trips/?key=<READ_KEY>`
once; the key becomes the usual `frame_key` cookie) and as a Mac app.

```
phone ─▶ Home HQ (Trips tab) ─iframe─▶ /trips/ ─▶ frame-data Worker (worker/src/trips.js)
                                                    ├─ app files: KV, uploaded by trip-desk (npm run deploy:web)
                                                    ├─ itineraries: Home Brain gateway, token trip-desk (Areas/Travel only)
                                                    ├─ places: Nominatim, cached in KV
                                                    └─ flights: KV, pushed every minute by Fare Hawk on the VM
```

- The app's code lives in the private `trip-desk` repo, not here. This repo only has the Worker routes and the tab.
  `npm run deploy:web` in trip-desk builds it with base `/trips/` and uploads it (`PUT /trips/api/assets`, Bearer
  `TRIPS_KEY`); the Worker keeps the files in KV and serves them. Hashed assets are cached for a year, `index.html`
  never.
- Itinerary notes are `Areas/Travel/Itineraries/*.md` in the vault (format in that folder's `Itineraries.md`). Reads
  and writes go through the gateway with the `trip-desk` token, which may only list, read and write under
  `Areas/Travel`; the Worker also refuses any path outside the itineraries folder. Writes carry `ifMatch`; a stale
  version comes back as 409 and the app re-reads and retries once.
- Fare Hawk (`fare-hawk sync-web`, `fare-hawk-web.timer`, every minute on the VM) pushes its export to
  `PUT /trips/api/flights` when it changed (and at least every 30 min), and picks up **Search now** requests from
  `GET /trips/api/flights/requests`. A request is queued → active → done/failed; one Fare Hawk hasn't finished
  after 2 h is reported failed.
- The tab passes Home HQ's theme (`?theme=dark`) and `?embed=1` (the dashboard owns the safe areas).

Worker secrets (in the VM's `/etc/frame-data/secrets.env`, kept across deploys):

| Name              | Value                                                                  |
| ----------------- | ---------------------------------------------------------------------- |
| `VAULT_MCP_URL`   | Gateway MCP URL (shared with Recipes)                                  |
| `TRIPS_MCP_TOKEN` | The gateway's `trip-desk` token                                        |
| `TRIPS_KEY`       | Push key for Fare Hawk and trip-desk's deploy (default: derived from `PUSH_TOKEN`) |
| `TRIPS_PATH`      | Optional vault folder (default `Areas/Travel/Itineraries`)            |

The same `TRIPS_KEY` is in `~/.config/homehq/trip-desk.env` (for `deploy:web`) and in Fare Hawk's env on the VM.
