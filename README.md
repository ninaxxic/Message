# Messenger

React + Cloudflare Workers messenger app.

## Architecture

- Frontend: Vite + React
- API and static assets: Cloudflare Worker
- Database: Cloudflare D1 (`messenger-db`)
- File storage: Cloudflare R2 (`messenger-attachments`)
- Realtime messaging, typing, and WebRTC signaling: Durable Object (`RealtimeHub`)
- Authentication: Google OAuth handled by the Worker; Google client ID, Google client secret, and session secret are Cloudflare secrets.

## Local Setup

1. Install dependencies:
   ```bash
   npm install
   ```

2. Create a local `.dev.vars` file:
   ```bash
   GOOGLE_CLIENT_ID="your-google-client-id"
   GOOGLE_CLIENT_SECRET="your-google-client-secret"
   SESSION_SECRET="generate-a-long-random-value"
   APP_URL="http://localhost:8787"
   ```

3. Run the Cloudflare Worker locally:
   ```bash
   npm run dev:cloudflare
   ```

## Cloudflare Setup

Create the Cloudflare resources:

```bash
npx wrangler d1 create messenger-db
npx wrangler r2 bucket create messenger-attachments
```

Copy the returned D1 `database_id` into `wrangler.jsonc`, then apply migrations:

```bash
npx wrangler d1 migrations apply messenger-db --remote
```

Set production secrets:

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put SESSION_SECRET
```

Set `APP_URL` in `wrangler.jsonc` to the deployed Worker URL or custom domain before production OAuth testing.

## Build, Test, Deploy

```bash
npm run lint
npm run test
npm run build
npm run deploy
```
