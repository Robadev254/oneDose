# OneDose security review

This review covers the OneDose source tree, local environment configuration, built browser assets, and disposable database tests. It tracks deployment-only controls separately from checks that can run in the workspace.

| # | Requested control | Finding and action |
| --- | --- | --- |
| 1 | Hide API keys | Environment secrets stay on the server. Vite exposes no custom environment variables to browser code, and its server configuration reads only the port settings it needs. The scanner compares current configured secret values and selected credential signatures against source and browser build output without logging the values. |
| 2 | Check environment variables | Checked local `.env` permissions and Compose database, storage and cache settings. The API now validates origin, port, rate limit, registration key and production database connection settings at startup. |
| 3 | Check keys in Git | The checkout exposed no operational Git metadata, including in a read-only host check. The local scan covered current text files. CI requires a full Git checkout and checks tracked environment files plus historical added lines. Dedicated provider-backed secret scanning remains appropriate for wider credential coverage. |
| 4 | Protect admin routes | Administration requires an active session, the Administrator role, the `admin` permission and a changed temporary password. Protected users cannot be deleted through the staff UI or API. Facility scoping and non-admin rejections are tested. |
| 5 | Add authentication | Staff authentication uses Argon2id and revocable sessions. Three consecutive login failures require a reset through a registered recovery email. Recovery links expire after 30 minutes, are stored by digest, and are single use. The Portal has no patient login. Staff MFA remains a production acceptance item. |
| 6 | Check user permissions | Server checks apply role and permission assertions, facility scope, and action-specific eligibility. Restricting the client navigation is a convenience. The API tests exercise unauthorized and cross-facility requests. |
| 7 | Sanitize user inputs | Endpoint validators allowlist fields and validate sizes, UUIDs, dates, numeric ranges and transitions. Requests now use bounded JSON with unsupported request formats rejected. Preserve ordinary punctuation in names and clinical text. |
| 8 | Protect against XSS | React renders user text as text, and the active application has no raw HTML rendering sink. The API and production static site have restrictive CSP policies and MIME-sniffing protection. Verify the deployed site policy after routing at the real edge. |
| 9 | SQL injection protection | Reviewed the API's SQL assembly. User values are passed as query parameters. Interpolated fragments in the current code use application-defined SQL columns, lists, offsets or lock selectors derived from validated inputs. Keep this rule in new queries. |
| 10 | Check database rules | Composite foreign keys, scoped SQL and role checks enforce the current application boundary. The runtime grant script separates schema ownership and sets table permissions. Production rejects an owner role and mutable audit grants. PostgreSQL row-level security has not been implemented. |
| 11 | Add rate limiting | Added a bounded per-client per-process API limit with HTTP 429 and `Retry-After`. The existing database-backed sign-in controls remain in place. Use a shared edge policy if deploying multiple processes. |
| 12 | Set a spend cap | OneDose has no enabled paid integration in this build. A real cap requires the provider billing account, approved limit and currency, and authority to configure enforcement. The deployment gate keeps paid adapters disabled until those decisions are recorded. |
| 13 | Secure file uploads | There is no upload endpoint. The API rejects multipart and other non-JSON request bodies, and local object storage stays loopback-bound. A future upload release requires authorization, type and size enforcement, opaque keys, private quarantine, malware scanning, and access-checked retrieval. [OWASP file upload guidance](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html). |
| 14 | CSRF protection | Browser mutations require the application request marker. Production also requires the exact configured Origin. SameSite cookies add a separate browser control. [OWASP CSRF guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html). |
| 15 | Check CORS settings | Production uses one origin and sends no CORS permission. Development permits the configured origin and the corresponding loopback alias, with explicit methods and allowed headers. |
| 16 | Enable HTTPS | Added a Caddy HTTPS deployment configuration and production refusal of requests outside the configured HTTPS host. Live certificate issuance, DNS, client trust and redirects must be verified on the deployment host. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https). |
| 17 | Add security headers | API responses and the static edge set CSP, frame denial, MIME-sniffing protection, referrer restrictions and permissions policy. HTTPS enables HSTS. The API sends `Cache-Control: no-store`. [OWASP HTTP headers guidance](https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet). |
| 18 | Secure cookies | Production uses a `__Host-` session cookie with Secure, HttpOnly, SameSite=Strict, root path and no Domain. Expiry, revocation and duplicate-cookie handling are tested. The localhost development cookie remains usable without TLS. |
| 19 | Disable debug mode | Production refuses `NODE_DEBUG` and an active Node.js inspector, omits Swagger and returns generic unexpected error responses. Development Swagger remains local for implementation work. |
| 20 | Check production settings | The [production runbook](production-runbook.md) covers build, route and certificate checks, least-privilege database startup, separate migration credentials, backups and deployment verification. No production host or cloud billing account was connected to this workspace. |

## Checks

```bash
pnpm security:check
pnpm test:security
ONEDOSE_TEST_RESTRICTED_RUNTIME=1 pnpm test:pharmacy
```

The first command avoids printing credential values. Use `pnpm security:check --require-git` in a full clone to make unavailable Git metadata a blocking result. The scanner checks recognizable credential patterns and configured local values. It cannot establish that every possible secret, binary asset or external service is clean.

The diagnostic routes use the existing session and mutation guards. API services enforce role and facility on each workflow. The database protects verified and signed versions against modification or deletion and restricts review updates to closure fields. Diagnostic audit events contain actor, facility, patient and record identifiers. Clinical text stays in the protected source and review tables.

Tech Services limits staff to their own reports. Authorized support operators and administrators can view the facility queue. General audit entries record the actor, action and ticket ID. Server error logging records status and the generated request reference. Ticket descriptions and updates belong in the protected support tables. Staff enter technical details without patient data or credentials.

The inpatient API scopes placement, custody and tasks to the session facility and role. Arrival, transfer acceptance, shift handoff acceptance and departure compare two patient identifiers. Command replay, ordered row locks and revision checks protect shared beds and ownership. Clinical narratives and verification input stay out of general audit details.

Inventory commands check the facility and staff role before approving or recording a movement. The runtime role can append stock movements and source receipts. Report readers receive aggregate rows for the selected facility and their role. The Phase 9 suite exercised cross-facility access, retries and concurrent receipts under restricted grants.

## Verification results

- The production build passed. The local environment, source and built-browser scans found no matches for the configured credential checks.
- All 70 API tests passed against disposable PostgreSQL using the restricted runtime grants. The seven security tests cover startup policy, response headers, CSRF, CORS, cookies, request limits and audit grants.
- With Billing added, all 79 API tests passed using the updated restricted grants. Billing tests exercised finance role separation, duplicate payment protection, concurrent balance updates and cash reconciliation.
- With Diagnostics added, 89 API tests passed using restricted grants. Diagnostics tests covered cross-facility isolation, independent verification, request-marker enforcement, immutable releases, and audit records that omit clinical text.
- Caddy configuration validation and the isolated HTTPS walkthrough passed. The walkthrough checked certificate trust, HTTP redirection, response headers and forwarded HTTPS scheme.
- The Git checker detected a previously committed synthetic environment file in a disposable repository after the file was removed. The real OneDose history remains unavailable in this checkout.
- The npm production dependency audit reported no known vulnerabilities.
