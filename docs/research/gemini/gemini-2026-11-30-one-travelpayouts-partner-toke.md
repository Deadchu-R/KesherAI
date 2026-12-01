# one Travelpayouts partner token for all users of an app

Source: Gemini scheduled action, read by KesherAI on 2026-11-30.

You said
You said Schedule this task: run it once tonight at 00:15 (Israel time). Title the chat exactly as the next l…

Schedule this task: run it once tonight at 00:15 (Israel time). Title the chat exactly as the next line.

KesherAI research: one Travelpayouts partner token for all users of an app

Do Travelpayouts' partner terms allow an app to serve flight-price data to all its users through one partner token via the partner's own server (proxy + cache)? Rate limits per token/marker, attribution and link rules, caching rules, affiliate commission; examples of apps that do it; alternatives (Kiwi Tequila, Amadeus, Duffel) for a shared key.

Context: KesherAI is an open-source, local-first AI desktop app (Electron + Node + React; Windows/macOS/Linux; a phone app connected to the PC).

Output: 1) a short report with sources (links); 2) "Language and weight" for the proxy service; 3) concrete tasks, each "S/M/L — task — how to check it is done".

Gemini said

I'll have your KesherAI research: one Travelpayouts partner token for all users of an app report ready for you by 12:15 AM (Israel time) tonight. Since this one is happening soon, it might take a little extra time to get everything ready.

I'll send you a notification in the mobile app at your scheduled time. You can view or edit your scheduled actions at any time in the left side navigation bar under "Scheduled".

KesherAI research: one Travelpayouts partner token for all users of an app
Completed

You said


Gemini said
KesherAI research: one Travelpayouts partner token for all users of an app
ran on 30 November at 0:14
1) Research Report: Travelpayouts Shared Partner Token & Proxy Architecture
Verdict on Shared Partner Token + Backend Proxy

Allowed, provided the token never ships inside the open-source client binary and you use the right API tier.

Token security & distribution: Travelpayouts issues a single personal X-Access-Token and marker (partner ID) per account/project. Shipping your private token inside an open-source Electron app violates standard credential-confidentiality rules and lets anyone scrape or exhaust your quota. Routing all desktop/mobile client requests through a KesherAI-hosted proxy + cache server that injects your X-Access-Token and marker server-side is the standard, compliant architecture for apps.

Data API vs. Flight Search API (Critical Distinction):

Aviasales Data API (/v1/, /v2/, /v3/): Available immediately to all registered partners with no traffic minimum. Returns historical/cached fare data from recent user searches. Designed specifically to be cached on a partner's server.

Aviasales Flight Search API (Real-time): Restricted to projects with at least 50,000 Monthly Active Users (MAU) ("no exceptions") and requires formal approval. It also mandates forwarding the end-user's real IP (x-user-ip) and generating booking links only on user click (bulk pre-fetching links results in immediate API revocation). For a local-first desktop app starting out, you must build on the Data API + affiliate deep links, not the live Search API.

Rate Limits, Caching, Attribution & Commissions
Rule Category	Specifics & Constraints
Rate Limits (Data API)	Measured per minute per token/marker: 600 req/min for /v3/prices_for_dates, /v3/grouped_prices, /v1/city-directions; 300 req/min for /v1/prices/cheap, /v1/prices/calendar, /v3/get_latest_prices; 60 req/min for /v1/prices/monthly and matrix endpoints. Exceeding limits triggers HTTP 429 and blocks access for the remainder of the minute. (Legacy ticket search endpoints also enforce a 200 req/hour per IP default cap).
Caching Rules	Explicitly encouraged. Travelpayouts documentation instructs partners to cache Data API responses on their own servers/databases (recommending up to 24 hours for general Data API queries; upstream Data API cache itself spans 48 hours to 7 days depending on endpoint).
Attribution & Link Rules	Every redirect/booking URL must carry your marker and trs (project ID), e.g., [https://tp.media/r?marker=](https://tp.media/r?marker=)<ID>&trs=<PROJECT_ID>&p=4114&u=<ENCODED_AVIASALES_URL>. You may append sub_id (e.g., sub_id=kesherai_desktop) to track app conversions without exposing user PII. Partner links API is capped at 100 req/min (max 10 links/request) and cannot be used for excluded brands (e.g., Kiwi.com). Users must be informed of affiliate relationships per standard disclosure rules.
Affiliate Commission	40% revenue share of Aviasales' commission on confirmed ticket sales (typically 1.1%–1.3% of the total ticket price), with a 30-day attribution cookie window. Payouts occur monthly (10th–20th).
Examples of Apps Using This Pattern

Browser extensions & deal-alert apps (e.g., flight deal notification tools and Telegram/Discord travel bots) run a central backend worker/proxy that polls Travelpayouts Data API endpoints (/v3/prices_for_dates, /v1/prices/cheap), caches route matrices in Redis/SQLite, and serves pre-formatted tp.media affiliate deep links to all end users under one marker.

Mobile/Web itinerary planners use a thin BFF (Backend-for-Frontend) proxy to hide X-Access-Token, normalize IATA codes via autocomplete.travelpayouts.com (public/unauthenticated), and pass sub_id tags per platform (ios, android, desktop).

Alternatives for a Shared Key in an Open-Source App
Provider	Shared Proxy Key Permitted?	Access & Commercial Reality (2026)	Fit for KesherAI
Travelpayouts (Data API)	Yes (via your proxy)	Free self-serve signup; 60–600 req/min; pays ~1.1%–1.3% affiliate commission.	Best fit for zero-cost launch + monetization.
Kiwi Tequila	Legacy partners only	Closed to open signup (invite-only since May 2024). Old self-serve tutorials are obsolete.	Viable only if you secure a custom B2B invite.
Amadeus Self-Service	Restricted	Terms state license is personal and non-transferable; prohibits letting third parties use your credentials directly, and free tier quotas (2,000–10,000 calls/mo) exhaust quickly across a shared user base; requires paid Enterprise contract for multi-tenant production.	Poor fit without commercial licensing & strict per-user rate caps.
Duffel	No (for discovery/AI)	Terms strictly prohibit using the API for non-booking price scraping, meta-search without ticketing, or AI-powered assistants/automated tools unless acting as a contracted merchant-of-record travel agent.	Disqualified by T&Cs (explicit ban on AI assistants & non-booking usage).
Sources

Travelpayouts API Rate Limits: https://support.travelpayouts.com/hc/en-us/articles/4402565416594-API-rate-limits

Travelpayouts IP & Caching Restrictions: https://support.travelpayouts.com/hc/en-us/articles/205895848-What-are-the-restrictions-on-API-requests

Travelpayouts Partner Links API & Exclusions: https://support.travelpayouts.com/hc/en-us/articles/25289759198226-API-for-Travelpayouts-partner-links

Aviasales Flight Search API (50k MAU rule): https://support.travelpayouts.com/hc/en-us/articles/30565016140434-Aviasales-Flight-Search-API-real-time-and-multi-city-search

Aviasales Affiliate Program Terms & Commission: https://www.travelpayouts.com/en/offers/aviasales-affiliate-program/

Amadeus Travel Builder Terms: https://amadeus.com/en/policies/travel-builder/terms

Duffel Booking Terms & Conditions: https://duffel.com/booking-terms-and-conditions/muse

Kiwi Tequila Invite-Only Status: https://phptravels.com/blog/comprehensive-guide-to-flights-api-integration

2) "Language and Weight" for the Proxy Service

Language & Runtime: TypeScript on Node.js (v22 LTS) using Fastify (or Hono if deploying to Cloudflare Workers / edge).

Why: Matches KesherAI’s existing Electron + Node + React TypeScript stack, allowing shared Zod schemas and DTO types between the Electron main process, mobile client, and proxy without context switching.

Weight & Footprint: Ultra-lightweight stateless microservice (~35–50 MB RAM idle; <15 MB Docker image on node:22-alpine or ~1 MB bundle on Cloudflare Workers).

Storage: In-memory LRU cache (lru-cache) backed by optional SQLite (via better-sqlite3 or Turso) or Upstash Redis for cross-instance persistence. No heavy ORM, no user database, and no PII logging.

Dependencies: Minimal (fastify, undici, lru-cache, zod).

3) Concrete Implementation Tasks

S — Register a Travelpayouts account, create a KesherAI Project (trs), and retrieve your X-Access-Token and marker — How to check it is done: A curl request to [https://api.travelpayouts.com/v3/prices_for_dates?origin=TLV&destination=LON&currency=usd](https://api.travelpayouts.com/v3/prices_for_dates?origin=TLV&destination=LON&currency=usd) with header X-Access-Token: <token> returns HTTP 200 and "success": true.

S — Define shared TypeScript request/response schemas (FlightSearchQuery, FlightOfferCard) in KesherAI's shared types package — How to check it is done: Both the desktop app and proxy service compile cleanly (tsc --noEmit) importing the same schema package.

M — Scaffold the lightweight Node/Fastify proxy service with GET /v1/flights/prices endpoint, server-side X-Access-Token injection, GZIP upstream compression (Accept-Encoding: gzip), and X-Rate-Limit-Remaining header monitoring — How to check it is done: Local integration test verifies the proxy returns normalized flight prices while X-Access-Token never appears in client network payloads or repo source code.

M — Implement two-tier caching (15-minute hot LRU cache + 6-to-12-hour stale-while-revalidate disk/Redis cache keyed by origin:dest:departMonth:currency) and per-IP client rate limiting (@fastify/rate-limit) — How to check it is done: Sending 50 identical requests in 5 seconds triggers only 1 upstream call to api.travelpayouts.com (verified via request logs) and returns cached responses in <15ms.

S — Build deterministic affiliate deep-link generator on the proxy ([https://tp.media/r?marker=](https://tp.media/r?marker=)<ID>&trs=<TRS>&p=4114&u=<encoded_aviasales_link>&sub_id=kesherai) so every returned flight object includes a pre-signed booking URL — How to check it is done: Clicking a generated booking_url in a browser redirects to Aviasales with your marker parameter preserved in the URL/cookies and registers a click in the Travelpayouts dashboard.

M — Integrate the proxy endpoint into KesherAI's AI tool-calling layer (Electron/Node backend + React flight card UI + affiliate disclosure footer) with fallback support for users who supply their own custom API key — How to check it is done: Asking KesherAI "Find cheap flights from Tel Aviv to Rome next month" renders interactive flight cards with prices, dates, affiliate disclosure, and working booking links on both desktop and connected phone clients.

S — Containerize and deploy the proxy service (Fly.io, Railway, or Cloudflare Workers) with environment secrets (TP_TOKEN, TP_MARKER, TP_TRS) and uptime/429 alerting — How to check it is done: Public HTTPS endpoint passes healthcheck (/health), blocks unauthenticated abuse, and has zero secrets committed in git history (gitleaks check passes).
