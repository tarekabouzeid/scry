# Scry security findings

Security review of the `scry` repository (base branch `main`).

## Methodology

Two scans were performed, per the spec (dependency + code scanning):

- **Dependency scan (R1.2):** attempted `pnpm audit` / `npm install`. **Blocked.** This environment has no network access to a package registry or vulnerability database (the local proxy returns `403`; pnpm cannot download its native binary). Dependencies could not be installed, so no dependency versions could be checked against a vulnerability advisory database. This is recorded as finding **F-005**.
- **Code scan (R1.3):** grep-based review of `apps/api`, `apps/web`, `packages/db`, `packages/shared`, `infra/docker/demo-llm`, and `tests/e2e/scripts` for insecure patterns: `eval`/`exec`/`child_process`/VM, SQL injection, path traversal, `innerHTML`/`dangerouslySetInnerHTML` with user content, hardcoded secrets, timing-safe comparison, open redirect, cookie flags, authorization checks.

Tests, lint, typecheck, and build could not be run for the same reason (no `node_modules`, no network). No code changes were required because no exploitable code vulnerability was identified.

## Dependency inventory (production)

`@scry/api`: `@ai-sdk/openai`, `@nestjs/*` (^12), `@nestjs/throttler`, `ai` (^7), `bullmq` (^6), `class-transformer`, `class-validator`, `cookie-parser`, `drizzle-orm` (^0.45), `ioredis` (^6), `jose` (^6), `nodemailer` (^10), `openid-client` (^6), `postgres` (^3), `zod` (^4).

`@scry/web`: `next` (^16), `react`/`react-dom` (^19), `@tanstack/react-query` (^5), `@tanstack/react-table` (^9), `react-force-graph-2d`, `clsx`, `lucide-react`.

`@scry/db`: `drizzle-orm` (^0.45), `postgres` (^3).

`@scry/shared`: `zod` (^4).

## Findings (sorted by criticality, highest first)

| ID | Criticality | CWE | Finding | Location |
|----|-------------|-----|---------|----------|
| F-001 | Medium | CWE-798 | Hardcoded demo session secret & OAuth client secret | `.env.keycloak.example:40,44` |
| F-002 | Medium | CWE-613 | Stateless session JWTs, 7-day TTL, no revocation | `apps/api/src/auth/session.service.ts` |
| F-003 | Low | CWE-614 | Session cookie `secure` only when `NODE_ENV=production` | `apps/api/src/auth/session.service.ts:46` |
| F-004 | Low | CWE-942 | CORS origin defaults to `localhost:3000` if `WEB_ORIGIN` unset | `apps/api/src/main.ts:19` |
| F-005 | Informational | — | Dependency vulnerability scan (`pnpm audit`) could not run (no network) | — |
| F-006 | Informational | — | Demo LLM server runs with auth off by default | `infra/docker/demo-llm/server.mjs` |

### F-001 — Medium — Hardcoded demo credentials (CWE-798)

`.env.keycloak.example` ships working well-known values:
- `SESSION_SECRET=dev-only-not-for-production-0123456789abcdef`
- `OIDC_CLIENT_SECRET=scry-dev-client-secret` (mirrored in `infra/docker/keycloak/realm-export.json`)

These are explicitly labelled "Dev-only value" in the file, and `SECURITY.md` states: "The demo ... ships well-known passwords and a fixed session secret. Never expose it to a network." The file is an example (`.example`, not `.env`) and is not used by production (`docker-compose.prod.yml` points at `.env.example` which leaves `SESSION_SECRET` blank).

**Impact:** Critical only if a demo `.env` is copied to a production/deployed install; then session cookies and the OAuth client are forgeable. No impact on a fresh production deploy that sets its own secrets.

**Remediation:** Do not copy `.env.keycloak.example` (or `.env.example`) to production without replacing `SESSION_SECRET`, `OIDC_CLIENT_SECRET`, `OIDC_CLIENT_SECRET`, and `SETTINGS_ENCRYPTION_KEY` with randomly generated values (`openssl rand -hex 32`). Consider marking the hardcoded demo values more prominently as non-production. `INITIAL_ADMIN_EMAILS` must be set before first sign-in.

### F-002 — Medium — Stateless sessions with no revocation (CWE-613)

Sessions are self-signed HS256 JWTs containing `{ role, sub }`, issued with a 7-day TTL (`apps/api/src/auth/session.service.ts:22-27`). There is no server-side session store and no revocation list. `POST /auth/logout` only clears the cookie client-side (`main.ts`-adjacent, `auth.controller.ts:136`); a stolen or abandoned session cookie remains valid until it expires.

**Impact:** A compromised session cookie grants access (role-scoped) for up to 7 days with no way for the user or an admin to invalidate it. This is common for stateless JWT sessions but worth mitigating for high-assurance installs.

**Remediation:** Add a short session TTL, or a server-side session store/revocation table checked on sensitive writes, and revoke on logout, password change, or admin action. Reduce `SESSION_TTL_SECONDS`.

### F-003 — Low — `secure` cookie flag only in production (CWE-614)

`cookieOptions()` sets `secure: NODE_ENV === "production"` (`session.service.ts:46`). In any non-production environment served over HTTP (local dev, some staging), the session cookie travels in the clear.

**Impact:** Session interception on non-TLS deployments. Not an issue if production always sets `NODE_ENV=production` and serves over HTTPS (as `SECURITY.md`/`docs/pilot.md` require).

**Remediation:** Derive the `secure` flag from a dedicated `SESSION_COOKIE_SECURE` env or from `TRUST_PROXY`/forwarded proto rather than `NODE_ENV`, so non-production HTTPS deployments still mark cookies secure.

### F-004 — Low — CORS origin fallback to localhost (CWE-942)

`main.ts:18-21` configures CORS with `origin: WEB_ORIGIN ?? "http://localhost:3000"` and `credentials: true`. If `WEB_ORIGIN` is not set in a deployed environment, browsers from the real origin are blocked (a config footgun), while the fallback only matters locally.

**Impact:** Not a direct vulnerability (single fixed origin, no wildcard). Production deployments must set `WEB_ORIGIN`.

**Remediation:** Require `WEB_ORIGIN` (fail fast if unset in production) rather than silently falling back to localhost.

### F-005 — Informational — Dependency scan could not run

No network access to a registry/vulnerability database, so `pnpm audit` could not be executed and `node_modules` could not be installed. No dependency versions were verified against advisories.

**Remediation:** Run `pnpm audit` (and `pnpm install`/`pnpm build`/`pnpm test`) in a networked environment before production deployment, and keep dependencies patched.

### F-006 — Informational — Demo LLM auth off by default

`infra/docker/demo-llm/server.mjs` is a deterministic, dependency-free demo LLM (not a real model). Auth (`DEMO_LLM_API_KEY` / JWKS) is off by default; call IDs use `Math.random()` (non-cryptographic, non-security-critical). Documented as demo-only and not for production.

**Impact:** None outside the local demo.

**Remediation:** Never expose the demo LLM to a network; enable `DEMO_LLM_API_KEY`/`DEMO_LLM_JWKS_URL` if used beyond local development.

## Code scan — no issues found

The following were checked and are **not** findings:

- No `eval`/`exec`/`child_process`/`vm` in production code (the only `spawn` is in `tests/e2e/scripts/stack.mjs`, which starts demo services; the only `redis.eval` uses a parameterized Lua script with KEYS/ARGV passed separately — no Lua injection).
- No SQL injection: drizzle `sql` tagged templates are used with `sql.raw` only for trusted sort directions/casts from defined maps; `escapeLike` sanitizes `ilike` terms.
- No `innerHTML`/`dangerouslySetInnerHTML` with user content (the sole use in `apps/web/src/app/layout.tsx:26` injects a hardcoded, self-contained theme script).
- No file-system access, `multer`, or `express.static` — no path-traversal surface.
- Authorization: `canEditInitiative`/`canRelateInitiative` (`common/permissions.ts`) correctly gate submitter/contact/team-admin/admin.
- Secrets: `SecretBox` uses AES-256-GCM with HKDF-derived keys (`llm/secret-box.ts`); PATs and OAuth codes/refresh tokens are SHA-256 hashed with PKCE verified via `timingSafeEqual` (`mcp/oauth.service.ts:312`).
- Auth: `safeReturnPath` (`auth.controller.ts:40`) prevents open redirect; auth errors never echo attacker text; session/OIDC transaction cookies are `httpOnly`, `sameSite=lax`, single-use.
- OAuth redirect URIs (`mcp/mcp-config.ts`) are restricted to https, loopback http, and app schemes; `javascript:`/`data:`/`file:` rejected.

## Patches

No code patch was required: no exploitable code vulnerability was identified. This branch contains the findings report only. If a dependency advisory is found once `pnpm audit` can run (F-005), patch it via `pnpm update` and re-scan.
