/**
 * VYAJ LEGAL PRO X — Verified eCourts Live API Backend Proxy (Cloudflare Worker)
 *
 * Routes:
 *   - GET  /health                                -> Proxy & secret status check
 *   - POST /api/ecourts/case                      -> Live CNR lookup (eCourtsIndia / Kleopatra / Custom)
 *   - GET  /api/ecourts/order?cnr=...&filename=.. -> Downloads real Order PDF from eCourtsIndia
 *
 * Environment Variables / Secrets (set via `wrangler secret put`):
 *   - ECOURTS_API_KEY         (recommended: server-side API key so browser never stores it)
 *   - PROXY_AUTH_TOKEN        (optional: shared secret checked against X-Proxy-Token header)
 *   - ALLOWED_ORIGIN          (optional: e.g. https://vyaj-legal-pro-x.web.app, default "*")
 *   - CUSTOM_ECOURTS_ENDPOINT (optional: used only when provider === "custom")
 */

export default {
  async fetch(request, env) {
    const allowedOrigin = env.ALLOWED_ORIGIN || '*';
    const corsHeaders = {
      'Access-Control-Allow-Origin': allowedOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Accept, X-Proxy-Token, X-Ecourts-Api-Key',
      'Access-Control-Max-Age': '86400',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);

    // Optional shared secret check (header or query param for PDF downloads)
    if (env.PROXY_AUTH_TOKEN) {
      const provided = request.headers.get('X-Proxy-Token') || url.searchParams.get('token') || '';
      if (provided !== env.PROXY_AUTH_TOKEN) {
        return jsonResponse({ error: 'Unauthorized: invalid X-Proxy-Token' }, 401, corsHeaders);
      }
    }

    // 1. Health check endpoint
    if (request.method === 'GET' && url.pathname === '/health') {
      return jsonResponse(
        {
          ok: true,
          service: 'vyaj-legal-pro-x-ecourts-proxy',
          hasServerApiKey: Boolean(env.ECOURTS_API_KEY),
          timestamp: Date.now(),
        },
        200,
        corsHeaders,
      );
    }

    // 2. Order PDF download proxy for eCourtsIndia bare filenames (e.g. order-1.pdf)
    if (request.method === 'GET' && url.pathname === '/api/ecourts/order') {
      const cnr = String(url.searchParams.get('cnr') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const filename = String(url.searchParams.get('filename') || '').replace(/[^A-Za-z0-9._-]/g, '');
      if (!/^[A-Z]{4}\d{12}$/.test(cnr) || !filename) {
        return jsonResponse({ error: 'Valid cnr and filename query params are required' }, 400, corsHeaders);
      }
      const apiKey = env.ECOURTS_API_KEY || request.headers.get('X-Ecourts-Api-Key') || '';
      if (!apiKey) {
        return jsonResponse({ error: 'Missing ECOURTS_API_KEY secret on Worker' }, 400, corsHeaders);
      }
      const upstream = await fetch(
        `https://webapi.ecourtsindia.com/api/partner/case/${encodeURIComponent(cnr)}/order/${encodeURIComponent(filename)}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}` },
        },
      );
      if (!upstream.ok) {
        return jsonResponse({ error: `Order PDF fetch failed (HTTP ${upstream.status})` }, upstream.status, corsHeaders);
      }
      return new Response(upstream.body, {
        status: 200,
        headers: {
          'Content-Type': upstream.headers.get('Content-Type') || 'application/pdf',
          'Content-Disposition': `inline; filename="${filename}"`,
          ...corsHeaders,
        },
      });
    }

    // 3. Live CNR Case Lookup endpoint
    if (request.method === 'POST' && url.pathname === '/api/ecourts/case') {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: 'Invalid JSON body' }, 400, corsHeaders);
      }

      const cnr = String(body.cnr || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!/^[A-Z]{4}\d{12}$/.test(cnr)) {
        return jsonResponse({ error: 'Invalid 16-character CNR format' }, 400, corsHeaders);
      }

      const provider = String(body.provider || 'ecourtsindia').toLowerCase();
      const apiKey = env.ECOURTS_API_KEY || request.headers.get('X-Ecourts-Api-Key') || '';
      if (!apiKey) {
        return jsonResponse(
          { error: 'Missing API key. Set ECOURTS_API_KEY secret on Worker or enter API Key in app Settings.' },
          400,
          corsHeaders,
        );
      }

      try {
        let upstreamRes;

        if (provider === 'ecourtsindia') {
          if (body.refresh === true) {
            await fetch(`https://webapi.ecourtsindia.com/api/partner/case/${encodeURIComponent(cnr)}/refresh`, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${apiKey}`,
                Accept: 'application/json',
              },
            }).catch(() => {});
          }
          upstreamRes = await fetch(
            `https://webapi.ecourtsindia.com/api/partner/case/${encodeURIComponent(cnr)}`,
            {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${apiKey}`,
                Accept: 'application/json',
              },
            },
          );
        } else if (provider === 'kleopatra') {
          const kleoUrl = env.KLEOPATRA_ENDPOINT || 'https://court-api.kleopatra.io/api/core/live/district-court/case';
          upstreamRes = await fetch(kleoUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({ cnr }),
          });
        } else if (provider === 'custom') {
          if (!env.CUSTOM_ECOURTS_ENDPOINT) {
            return jsonResponse({ error: 'CUSTOM_ECOURTS_ENDPOINT env var not configured on proxy' }, 400, corsHeaders);
          }
          const sep = env.CUSTOM_ECOURTS_ENDPOINT.includes('?') ? '&' : '?';
          upstreamRes = await fetch(`${env.CUSTOM_ECOURTS_ENDPOINT}${sep}cnr=${encodeURIComponent(cnr)}`, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              Accept: 'application/json',
            },
          });
        } else {
          return jsonResponse({ error: `Unsupported provider: ${provider}` }, 400, corsHeaders);
        }

        const text = await upstreamRes.text();
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = { raw: text };
        }

        return jsonResponse(parsed, upstreamRes.status, corsHeaders);
      } catch (err) {
        return jsonResponse(
          { error: `Upstream eCourts API fetch failed: ${err?.message || String(err)}` },
          502,
          corsHeaders,
        );
      }
    }

    return jsonResponse({ error: 'Not found. Use GET /health, POST /api/ecourts/case, or GET /api/ecourts/order' }, 404, corsHeaders);
  },
};

function jsonResponse(data, status, corsHeaders) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
    },
  });
}
