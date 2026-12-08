# Duo — Private Two-Person Chat

Duo is a mobile-first, private two-person chat web app (PWA) designed exclusively for couples. One person creates a password-protected room and shares the link; once the second person joins, the room is permanently closed to any third device.

- **No public discovery** (`robots.txt` disallows all, `noindex` meta tag)
- **No analytics or third-party trackers**
- **Encrypted at rest** using AES-256-GCM with per-message random IVs

---

## Features

- **2-Member Room Lock**: Enforced atomically inside a MySQL `FOR UPDATE` transaction; room passwords hashed with `argon2id`; join attempts rate-limited to 5 failed attempts per 10 minutes per IP + room.
- **Realtime Chat**: Socket.io with ack callbacks, client-generated `clientId` idempotency, optimistic UI, offline send queue, per-room draft persistence, and automatic missed-message resync on reconnect.
- **Rich Media & Lightbox**: Auto-detects image URLs, video URLs, YouTube embeds (`youtube-nocookie.com`), and extension-less image URLs (with `onerror` fallback to plain links). Tap any media to open a full-screen lightbox with pinch/double-tap zoom, swipe-down close, left/right navigation, native video controls, download/open-original, and Esc/back-button close.
- **Direct Media & Voice Notes (v1.5)**: Authenticated uploads via `multer` with MIME validation, size limits, WebP thumbnail generation via `sharp`, and MediaRecorder voice notes.
- **Chat Interactions**: Emoji reactions (double-tap for `❤️`, long-press/menu for picker, tap chip to toggle), swipe-right to reply, edit/delete own messages, animated typing indicator, online/last-seen presence, delivery + read ticks, upward infinite scroll with scroll-anchoring, and unread badge + jump-to-latest.
- **PWA, Web Push & Sounds**: Service worker with `push` and `notificationclick`, configurable `"Hide message content in notifications"` (`"New message 💌"`), iOS Home Screen install guide, and synthesized Web Audio in-app tones with mute/volume controls.

---

## Tech Stack

- **Backend**: Node.js 20+, TypeScript, Express, Socket.io, MySQL (`mysql2`), `argon2`, `jsonwebtoken`, `helmet`, `express-rate-limit`, `zod`, `web-push`, `multer`, `sharp`
- **Frontend**: React, TypeScript, Vite, Tailwind CSS, `vite-plugin-pwa` (Workbox `injectManifest`)

---

## Local Setup

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Create `.env`**
   ```bash
   cp .env.example .env
   ```
   Fill in your MySQL credentials (`DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`) and generate secrets:
   ```bash
   # 64-char hex MESSAGE_KEY (32 bytes for AES-256-GCM)
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

   # JWT_SECRET
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

   # VAPID keys for Web Push
   npx web-push generate-vapid-keys
   ```

3. **Create the MySQL database & run migrations**
   ```sql
   CREATE DATABASE duo CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   ```
   ```bash
   npm run migrate
   npm run seed   # optional: seeds demo room "demo-duo-room" (password: duo-love-123)
   ```

4. **Run in development**
   ```bash
   npm run dev
   ```
   - Client: `http://localhost:5173`
   - Server API/Socket: `http://localhost:3001`

5. **Run build & tests**
   ```bash
   npm run build
   npm test
   ```

---

## Environment Variables

| Variable | Description | Default |
|---|---|---|
| `NODE_ENV` | `development`, `test`, or `production` | `development` |
| `PORT` | HTTP server port | `3001` |
| `APP_URL` | Public base URL used for share links | `http://localhost:5173` |
| `CLIENT_ORIGIN` | Allowed CORS origin(s), comma-separated | `http://localhost:5173` |
| `COOKIE_SECURE` | Force `Secure` flag on session cookies (`true` over HTTPS) | Auto (`true` in prod HTTPS) |
| `DB_HOST` | MySQL host | `127.0.0.1` |
| `DB_PORT` | MySQL port | `3306` |
| `DB_USER` | MySQL username | `root` |
| `DB_PASSWORD` | MySQL password | `""` |
| `DB_NAME` | MySQL database name | `duo` |
| `JWT_SECRET` | Secret signing per-member session JWTs (16+ chars) | — |
| `MESSAGE_KEY` | 64-char hex key (32 bytes) for AES-256-GCM message encryption | — |
| `VAPID_PUBLIC_KEY` | Web Push VAPID public key | `""` |
| `VAPID_PRIVATE_KEY` | Web Push VAPID private key | `""` |
| `VAPID_SUBJECT` | `mailto:` or `https:` contact URI for VAPID | `mailto:hello@example.com` |
| `UPLOAD_DIR` | Directory for uploaded room media | `./uploads` |
| `MAX_UPLOAD_MB` | Max upload file size in MB | `25` |

---

## Production Deployment (Nginx + Let's Encrypt + PM2 / systemd)

1. **Provision server & clone repo into `/opt/duo`**
   ```bash
   npm ci
   npm run build
   npm run migrate
   ```

2. **Configure `/opt/duo/.env`**
   Set `NODE_ENV=production`, `APP_URL=https://duo.example.com`, `CLIENT_ORIGIN=https://duo.example.com`, `COOKIE_SECURE=true`, strong `JWT_SECRET` / `MESSAGE_KEY`, and VAPID keys.

3. **TLS via Let's Encrypt + Nginx**
   Copy [deploy/nginx.conf](deploy/nginx.conf) to `/etc/nginx/sites-available/duo.conf`, replace `duo.example.com` with your domain, obtain certificates via Certbot (`certbot --nginx -d duo.example.com`), and reload Nginx:
   ```bash
   sudo nginx -t && sudo systemctl reload nginx
   ```

4. **Start process with PM2 or systemd**
   - **PM2**:
     ```bash
     pm2 start deploy/ecosystem.config.cjs
     pm2 save
     pm2 startup
     ```
   - **systemd**:
     Copy [deploy/duo.service](deploy/duo.service) to `/etc/systemd/system/duo.service`, then:
     ```bash
     sudo systemctl daemon-reload
     sudo systemctl enable --now duo
     ```

5. **Automated MySQL backups**
   Schedule [deploy/backup-mysql.sh](deploy/backup-mysql.sh) via cron (daily at 03:15):
   ```cron
   15 3 * * * /opt/duo/deploy/backup-mysql.sh /opt/duo/backups >> /var/log/duo-backup.log 2>&1
   ```

---

## Architecture Note

- **Session & Membership**: Each member receives an `httpOnly`, `SameSite=Lax` (`Secure` in production) JWT cookie bound to `(memberId, roomId, roomSlug, deviceTokenHash)` verified against MySQL on both HTTP requests and Socket.io handshakes. Room creation and joining execute inside `SELECT ... FOR UPDATE` transactions so a 3rd participant can never slip past the 2-member cap even under concurrent requests.
- **Opaque Encrypted Storage**: Every message payload is encrypted on the server with AES-256-GCM (`MESSAGE_KEY` + unique 12-byte `iv` + 16-byte `tag`) into `body_enc`. Message IDs, timestamps, receipts, and reactions live in relational columns while the message body remains an opaque ciphertext blob.
- **Realtime & Resync**: Messages carry a client-generated `clientId` (`UNIQUE(room_id, client_id)`), enabling idempotent retries and offline queue flushing without duplicate bubbles. On socket reconnect, the client fetches `GET /api/rooms/:slug/messages?after=<lastServerId>` to catch up on missed events.
- **Push Suppression**: The server tracks active focused sockets per `(roomId, memberId)` and dispatches Web Push alerts only when the recipient has no active focused socket.

---

## Known Limitations & Planned E2E Upgrade Path

### Known Limitations (v1 / v1.5)
- **Server-side encryption at rest (not E2E)**: The server holds `MESSAGE_KEY` to decrypt/encrypt messages and generate push previews. A compromised server host or database + key snapshot could read stored messages.
- **Single-node presence/Socket.io**: Socket focus state (`activeMembers`) is stored in process memory; horizontal scaling across multiple Node processes would require `@socket.io/redis-adapter`.
- **iOS Web Push**: Requires iOS 16.4+ and the user installing the app to the Home Screen via Safari Share -> "Add to Home Screen".
- **Uploaded media**: Stored on disk under `UPLOAD_DIR/<roomId>/` protected by room auth rather than encrypted per-file blobs.

### Planned E2E Upgrade Path (v2)
Because `messages` already treats `(body_enc, iv, tag)` as opaque binary blobs:
1. On room create/join, derive a shared 256-bit room key client-side from the room password (or perform an ECDH X25519 key exchange between the two members using WebCrypto + short authentication string verification).
2. Encrypt message text (and media file symmetric keys) client-side with AES-GCM before emitting `message:send`, storing the ciphertext in `body_enc` + `iv` + `tag` without changing the MySQL schema.
3. Send opaque push wakeups (`"New message 💌"`) from the server so notification servers never see plaintext.
