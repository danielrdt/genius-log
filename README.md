# Genius Logger

Docker service that connects to the `/ws/logger` WebSocket of the
[Genius Gateway](https://github.com/hmbacher/genius-gateway) (Hekatron Genius Plus X), stores all radio
packets permanently as JSONL files and re-implements the Packet Visualizer as a web UI. The logger/visualizer of
the gateway itself is only available temporarily in the browser.

* SvelteKit 2 + Svelte 5, `adapter-node`; no runtime dependencies (the WebSocket client is the one built into Node 22)
* Live data via SSE, storage as daily files in `./data`
* Decodes the known Genius telegrams, including the radio link supervision telegrams found by observation
  (with a confidence per telegram type, see [docs](docs/genius-telegramme.md))
* Source code of the gateway (reference only, not part of the build): `genius-gateway/`

## Getting started

### Ready-made image (GitHub Container Registry)

On every push to the main branch and on every tag `vX.Y.Z`, GitHub Actions builds a multi-arch image
(`linux/amd64`, `linux/arm64`, i.e. also Raspberry Pi and ARM NAS) and publishes it as
`ghcr.io/danielrdt/genius-log` (tags `latest`, version, commit).

```bash
cp .env.example .env      # adjust GATEWAY_URL, GG_USER, GG_PASSWORD
mkdir -p data
docker run -d --name genius-logger --restart unless-stopped \
  --env-file .env -p 3000:3000 -v "$PWD/data:/data" \
  ghcr.io/danielrdt/genius-log:latest
```

With Docker Compose (uses the same image):

```bash
docker compose pull && docker compose up -d
```

### Build it yourself

Needs BuildKit (the default in current Docker versions; the legacy builder cannot parse `$BUILDPLATFORM`).

```bash
cp .env.example .env      # adjust GATEWAY_URL, GG_USER, GG_PASSWORD
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

Then open `http://<host>:3000`. Data: `data/packets-YYYY-MM-DD.jsonl`, `data/events-YYYY-MM-DD.jsonl`
(days follow the container time zone `TZ`).

Without Docker: `npm install && npm run build && node build` (Node >= 22; set the variables from `.env.example` as environment).

## Configuration (`.env`)

| Variable | Default | Meaning |
|---|---|---|
| `GATEWAY_URL` | – (required) | Base URL of the gateway |
| `GG_USER`, `GG_PASSWORD` | – (required) | Admin login (`POST /rest/signIn`) |
| `GG_ENABLE_LOGGER` | `true` | Switch the logger on via `/rest/wslogger` if it is off |
| `GG_LOG_EVENTS` | `true` | Also record `/ws/events` |
| `GG_EVENTS` | alarm, alarm-state-change, … | Events to subscribe to |
| `GG_EVENTS_SUBSCRIBE_FORMAT` | `{"event":"subscribe","data":{"id":"%s"}}` | Subscribe message |
| `GG_STORE_RAW` | `false` | Additionally store the complete 80-byte frame |
| `GROUP_GAP_MS` | `3000` | Burst grouping: identical packets closer together than this belong to one burst |
| `UI_USER`, `UI_PASSWORD` | empty | Basic auth for the UI (set both) |
| `PORT`, `TZ` | `3000`, `Europe/Berlin` | |

`/healthz` is always reachable without auth (Docker health check).

> Run only **one** logger client on the gateway: it sends packets synchronously to all clients,
> additional clients can cost packets. Ideally use a dedicated admin account.

> If the gateway sits behind a reverse proxy, raise its read timeout for the WebSocket paths (nginx:
> `proxy_read_timeout 3600s;`), otherwise the connection is dropped every 60 s while the radio is quiet.
> Connection drops and re-connects are logged under *Events*.

## Layout

| Path | Content |
|---|---|
| `src/lib/protocol.js` | Decoder for `cc1101_packet_t` (80 B), RSSI/CRC, Genius base format (27 B), type detection, field layout |
| `src/lib/grouper.js` | Burst grouping (Rem-TX is ignored) |
| `src/lib/server/` | `config`, `store` (JSONL), `collector` (login, reconnect backoff 1–30 s, connection log), `live`, `app` (singletons) |
| `src/hooks.server.js` | starts the collector, optional basic auth |
| `src/routes/api/` | `status`, `live` (SSE), `groups`, `days`, `events`, `download` |
| `src/routes/+page.svelte`, `src/lib/components/` | Live / Archive / Events tabs, filters, hex view with field colours |
| `scripts/mock-gateway.js` | Fake gateway for development (`node scripts/mock-gateway.js 8080`, login admin/admin) |
| `test/` | vitest: decoder, grouping, collector against the mock gateway, routes and auth (`npm test`) |

### Storage format

```jsonc
// packets-YYYY-MM-DD.jsonl
{"t":1794098281234,"ts":15501000,"len":36,"hex":"02cc18...","rssi":-58,"lqi":60,"crc":true}
// t = receive time (ms, epoch), ts = gateway time (µs since boot), lm:1 = length byte != length field
// events-YYYY-MM-DD.jsonl
{"t":1794098281234,"event":"alarm","data":{"isAlarming":true}}
{"t":1794098281999,"event":"connection.logger","data":{"state":"disconnected","upSeconds":60}}   // connection log
```

## Checked against the gateway repo

Verified in `genius-gateway/` (`WSLogger.cpp`, `cc1101.c`, `AuthenticationService.cpp`,
`WSLoggerSettingsService.h`, packet visualizer, `protocol-analysis.md`):

* Frame: offset 8 = length byte N, payload from 9, RSSI at `9+N`, LQI/CRC at `10+N`, length field (uint32) at 76.
* RSSI in dBm: `raw/2 − 74` (two's complement), like `cc1101_rssi_dbm()`.
* `/rest/signIn` returns `{"access_token": …}`; the token is passed as `?access_token=` to the WebSockets.
* `/rest/wslogger` uses the field **`wsLoggerEnabled`** (the HTTP documentation wrongly says `enabled`).
* Type detection like the visualizer: type byte `data[27]` plus length as validator.

## Second radio protocol (not Genius)

Telegrams with a different layout run on the same frequency. They are not decoded as Genius but shown as their own types
(derived from captures, undocumented, vendor unconfirmed):

| Byte | Content |
|---|---|
| 0 | `0E` query hub → device · `0C` reply device → hub · `14` beacon (broadcast) |
| 1 | Counter (changes with every transmission, ignored when grouping) |
| 2–5 / 6–9 | Sender / recipient (4 bytes); the hub is contained in every telegram |
| 10… | Payload in 16-byte blocks (16/32/48 B), unreadable (probably encrypted) |

These packets are **hidden by default** (live and archive). The checkbox "Show non-Genius packets" shows them; the
choice is kept in the browser, and the line below shows how many bursts are hidden. The archive API has the
parameter `other=1` for this, the response contains `hidden`.
Filter: search for a device number in hex (e.g. `090ca19c`) and tick the checkbox.

## Telegram types with confidence

Besides the documented telegrams the parser also recognises those found in operation (status changes with set and
cleared flags such as radio link fault, muted and battery low, radio link series, "module missing", 0x11, 0x22). Every type carries a meaning and a confidence
(high / medium / low) in the detail view. The complete overview is in
[docs/genius-telegramme.md](docs/genius-telegramme.md); raw frames of the radio link supervision are in
[docs/captures-radio-link-supervision.md](docs/captures-radio-link-supervision.md).

## Storage errors

`/api/status` contains `store` (`ok`, `errors`, `lastError`). On write errors the UI shows a red banner, the store
re-opens the file on the next packet. At start the container fixes the owner of `/data` (entrypoint as root, then
`su-exec node`); with a bind mount `./data` owned by someone else this is otherwise the most common cause.

## Notes

* The subscribe format of `/ws/events` is taken from the documentation and can be changed with `GG_EVENTS_SUBSCRIBE_FORMAT`.
* The captures and findings come from a Genius Plus X installation with one two-module line and one six-module line;
  telegram interpretations are marked with a confidence and may be wrong.
