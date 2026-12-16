# VYAJ LEGAL PRO X — eCourts Live API Backend Proxy

This lightweight Cloudflare Worker (Free Tier: 100,000 requests/day) keeps your **eCourtsIndia** or **Kleopatra** API key safely on the server side and handles browser CORS for your PWA.

## 3-Step Deploy (Works from Google Cloud Shell on Mobile)

1. Install Wrangler & login to your free Cloudflare account:
   ```bash
   npx wrangler login
   ```

2. Deploy the Worker from the `proxy/` folder:
   ```bash
   cd proxy
   npx wrangler deploy ecourts-cloudflare-worker.js --name vyaj-ecourts-proxy --compatibility-date 2026-01-01
   ```

3. Set your API key & optional access token as encrypted Cloudflare secrets:
   ```bash
   npx wrangler secret put ECOURTS_API_KEY --name vyaj-ecourts-proxy
   npx wrangler secret put PROXY_AUTH_TOKEN --name vyaj-ecourts-proxy
   ```

4. Copy the deployed Worker URL (e.g. `https://vyaj-ecourts-proxy.<your-subdomain>.workers.dev`) into **VYAJ LEGAL PRO X → Settings → Verified eCourts Live API Sync**, click **Test Proxy Connection**, and start 1-click live syncing!
