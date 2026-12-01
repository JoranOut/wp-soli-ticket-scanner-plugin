# wp-soli-ticket-scanner-plugin

Public-facing QR ticket scanner for Eventin Pro events, protected by a PIN per event.

## Purpose

Provides a **public scanner page** at `/scanner/{event-slug}/` that volunteers can use to check in attendees at the door. No WordPress login required. An event needs a PIN (4 to 8 digits) before its scanner works; without one the page shows a "not enabled" notice and the data endpoints refuse.

## Architecture

```
┌──────────────────────────────────────────────────────────┐
│                wp-soli-ticket-scanner-plugin              │
│                                                          │
│  ┌──────────────┐  ┌──────────────┐  ┌───────────────┐  │
│  │  Rewrite     │  │  REST API    │  │  Admin Fields  │  │
│  │  /scanner/*  │  │  (public)    │  │  (Eventin UI)  │  │
│  └──────┬───────┘  └──────┬───────┘  └───────────────┘  │
│         │                 │                              │
│         ▼                 ▼                              │
│  ┌──────────────┐  ┌──────────────┐                     │
│  │  Scanner     │  │  Validator   │──┐                  │
│  │  Template    │  │  (wrapper)   │  │                  │
│  └──────────────┘  └──────────────┘  │                  │
│                                      │                  │
│                    ┌─────────────────┘                  │
│                    ▼                                     │
│         ┌─────────────────────┐                         │
│         │  Rate Limiter       │                         │
│         │  (PIN brute-force)  │                         │
│         └─────────────────────┘                         │
└──────────────────────────────────────────────────────────┘
                         │
                         ▼
┌──────────────────────────────────────────────────────────┐
│                    Eventin Pro                            │
│                                                          │
│  Etn_Pro\Core\Attendee\Hooks::check_ticket_id()         │
│  (core validation logic — no auth checks)                │
└──────────────────────────────────────────────────────────┘
```

## Plugin Structure

```
wp-soli-ticket-scanner-plugin/
├── wp-soli-ticket-scanner.php     # Main plugin file
├── updater.php                     # GitHub updater
├── uninstall.php                   # Cleanup on uninstall
├── readme.md                       # Version info for updater
├── CLAUDE.md                       # This documentation
├── package.json                    # NPM dependencies
├── playwright.config.js            # E2E test configuration
├── build.js                        # JS build script
├── .wp-env.json                    # Local dev environment
├── .wp-env-setup.sh                # Test data seeding
├── includes/
│   ├── class-access.php            # PIN rules, published-event check, session tokens
│   ├── class-rewrite.php           # URL routing (/scanner/{slug})
│   ├── class-rest-api.php          # Public REST API endpoints
│   ├── class-validator.php         # Ticket validation wrapper
│   ├── class-rate-limiter.php      # PIN brute-force protection
│   └── class-admin-fields.php      # Eventin admin UI injection
├── templates/
│   └── scanner-page.php            # Standalone scanner HTML page
├── src/
│   ├── css/scanner.css             # Tailwind 4 + daisyUI 5 config and source CSS (prefix tw:)
│   └── js/
│       ├── scanner.js              # Scanner page JS
│       └── admin-scanner-fields.js # Admin panel JS injection
├── assets/
│   ├── css/scanner.css             # Compiled CSS
│   └── js/
│       ├── scanner.js              # Scanner JS (built)
│       ├── admin-scanner-fields.js # Admin JS (built)
│       ├── qr-scanner.min.js       # QR library
│       └── qr-scanner-worker.min.js
├── languages/                      # Translation files
└── e2e/                            # Playwright tests
    ├── security.spec.js            # One test per hardening point
    ├── scanner-page.spec.js
    ├── admin-meta-box.spec.js
    ├── updater-hardening.spec.js   # What the GitHub updater refuses to install or render
    ├── mu-plugins/                 # Eventin stubs, mapped into both environments
    └── fixtures/mu-plugins/        # Tests env only: GitHub mock, updater probe, stub loader
```

## REST API Endpoints

Namespace `soli_ticket_scanner/v1`. Only published `etn` posts are served.

| Method | Route | Access | Purpose |
|--------|-------|--------|---------|
| GET | `/event-info/{event_id}` | public | Title, date, `scanner_enabled` |
| POST | `/verify-pin` | public, rate-limited | Exchanges the PIN for a session token |
| POST | `/lookup` | session token | Ticket status, no check-in |
| POST | `/checkin` | session token | Checks the ticket in through Eventin Pro |
| GET/POST | `/events/{event_id}/pin` | `edit_post` on the event | PIN and scanner URL for the event editor |

The session token is `{expiry}.{hmac}`: an HMAC (key from `wp_salt( 'auth' )`) over event id, expiry and a hash of the current PIN. It lasts 12 hours, and changing the PIN revokes it. The browser keeps only the token; a 401 from `/lookup` or `/checkin` sends it back to the PIN screen.

Attendee data (name and ticket type, never e-mail) is returned only after the scanned `etn_unique_ticket_id` matches.

## Post Meta

| Key | Post Type | Description |
|-----|-----------|-------------|
| `_soli_scanner_pin` | `etn` | 4 to 8 digit PIN; empty or invalid means the scanner is off. Not exposed in core REST (`show_in_rest` false), because core does not check permissions when reading registered meta. |

## Eventin Pro Integration

We delegate to `Etn_Pro\Core\Attendee\Hooks::check_ticket_id()` — the core validation method with NO auth checks. This means:

- We inherit all Eventin Pro validation logic updates automatically
- We don't maintain our own ticket validation business logic
- If Eventin renames/removes this method, the plugin returns a clear error

**We do NOT call** `validate_ticket()` — that method has `is_user_logged_in()` and capability checks.

## Development

### Coding Standards

- Namespace: `Soli\TicketScanner`
- Function prefix: `soli_ticket_scanner_`
- Hook prefix: `soli_ticket_scanner_`
- Text domain: `soli-ticket-scanner`
- Constants: `SOLI_TICKET_SCANNER__*`

### Build

```bash
npm install
npm run build        # Build CSS + copy JS assets
npm run watch        # Watch CSS changes
```

The compiled output in `assets/` is committed, because `publish.js` zips the
working tree and does not build. Always run `npm run build` and commit `assets/`
alongside any `src/` change — the `test` workflow rebuilds and fails if the two
have drifted, and `nightly.yml`/`release.yml` build before packaging.

`publish.js` ships only the files in its `REQUIRED` and `OPTIONAL` lists and
fails when a required one is missing. A new PHP file, template or asset the
plugin loads must be added there, or the release zip goes out without it.
The release workflows install with `npm ci --ignore-scripts`; the build needs
no install script.

### Testing

```bash
npm run wp-env:start  # Start local WordPress
npm run test:e2e      # Run Playwright tests
```

### Rate Limiting

- Every failed PIN or token check counts, on every endpoint.
- Two counters per 10-minute window: per client and event (max 5) and per event (max 20, independent of the address). The current and previous window are summed.
- Counters are option rows incremented with `INSERT ... ON DUPLICATE KEY UPDATE`, so parallel requests cannot read-then-write past the limit. `/verify-pin` claims an attempt before comparing and gives it back on a correct PIN.
- The client address is `REMOTE_ADDR`. `X-Forwarded-For` is read only when `REMOTE_ADDR` is listed through the `soli_ticket_scanner_trusted_proxies` filter.
- The per-event counter means anyone can lock PIN entry for an event for up to 20 minutes. Phones that already hold a token keep scanning.
- The wp-env Apache runs `mod_remoteip`, which rewrites `REMOTE_ADDR` from `X-Forwarded-For`; `security.spec.js` works around it, see the comment there.
