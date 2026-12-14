# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

VirtFusion Direct Provisioning Module for WHMCS — a PHP module that integrates WHMCS with the VirtFusion control panel API for automated VPS provisioning, management, and client self-service. No build system or package manager; the module is pure PHP installed by copying `modules/servers/VirtFusionDirect/` into a WHMCS installation.

## Development & Testing

There is no automated test suite, linter, or build step. Testing is manual:

- **Test connection:** WHMCS Admin → System Settings → Servers → Test Connection button
- **Dry run validation:** `VirtFusionDirect_validateServerConfig()` tests configuration without creating a server
- **Module logging:** WHMCS Admin → Utilities → Logs → Module Log captures all API calls and responses
- **Server object viewer:** Admin services tab shows full JSON response from VirtFusion API

## Development Rules

- **Error handling:** Always use try...catch blocks around API calls, database operations, and any code that may throw exceptions. Never let exceptions bubble up unhandled to the user. Log caught exceptions via `Log::insert()`.
- **Ownership validation:** Every client-facing action MUST verify service ownership via `validateUserOwnsService()` before performing any operation. Server IDs must be cross-referenced against the authenticated client to prevent cross-customer data access.
- **Security:** All input must be validated server-side. Never trust client-side validation alone. Cast IDs to `(int)`, validate strings with regex, escape output with `htmlspecialchars()`.
- **Control flow:** Every `$vf->output()` call in switch cases must be followed by `break`. Do not rely on `exit()` inside `output()` for flow control.
- **HTTP methods:** Read-only operations use GET. State-mutating operations (power, rebuild, rename, password reset, credit, VNC toggle) use POST with data in the request body.
- **Caching:** Use the `Cache` class for slow-changing API responses. Never cache real-time data (server status, VNC sessions, login tokens) or mutation responses.

## Release Process

Releases are triggered by pushing a git tag:
```bash
git tag v1.1.0
git push origin v1.1.0
```

The `publish-release.yml` workflow creates a GitHub/Gitea release with auto-generated notes from the commit log. Use **conventional commits** for clear changelogs:
- `fix:` → patch-level change
- `feat:` → feature addition
- `refactor:` → code improvement without behavior change

## Architecture

**Namespace:** `WHMCS\Module\Server\VirtFusionDirect`

### Entry Points

| File | Purpose |
|------|---------|
| `modules/servers/VirtFusionDirect/VirtFusionDirect.php` | WHMCS module interface — non-namespaced functions (`VirtFusionDirect_CreateAccount()`, etc.) that delegate to library classes |
| `modules/servers/VirtFusionDirect/client.php` | Client-facing AJAX API — authenticated by WHMCS session + service ownership validation. POST for mutations, GET for reads. |
| `modules/servers/VirtFusionDirect/admin.php` | Admin-facing AJAX API — requires WHMCS admin authentication |
| `modules/servers/VirtFusionDirect/hooks.php` | WHMCS hooks — OS gallery + SSH key UI injection, slider UI for configurable options, stock control, daily PowerDNS reconciliation. OS selection at checkout is optional, not validated here — see "Never-built servers" below |
| `modules/addons/VirtFusionDns/VirtFusionDns.php` | Optional companion addon — holds PowerDNS settings and provides a Test Connection admin page. See "Reverse DNS (PowerDNS)" below. |

### Core Classes (in `lib/`)

| Class | Role |
|-------|------|
| `Module` | Base class with API integration, auth checks, and all feature methods (power, network, VNC, backup, resource, self-service, traffic, rename, password reset). Contains `resolveServiceContext()` for DRY service lookups and `groupOsTemplates()` for shared OS category logic. |
| `ModuleFunctions` | Extends `Module`. Service lifecycle: create, suspend, unsuspend, terminate, change package, client area rendering. (Daily usage sync lives in `UsageUpdater`.) |
| `ConfigureService` | Extends `Module`. Order-time operations: package discovery, OS template fetching, server build initialization, SSH key retrieval/creation/deletion (`createUserSshKey()` takes an optional customer-supplied `$name`, used by the client-area self-service add-key flow; falls back to an auto-generated "WHMCS-{date}" label for the checkout-time path, which doesn't collect one). |
| `Database` | Static methods for `mod_virtfusion_direct` table operations and WHMCS DB queries. Auto-creates/migrates schema on first use. |
| `Curl` | HTTP client wrapper with Bearer token auth, SSL verification, 30s timeout. Methods: `get`, `post`, `put`, `patch`, `delete`. Single-use — each instance makes one request. Static `multiGet()` runs many GETs through a bounded `curl_multi` window (used by `UsageUpdater`) for concurrent batch reads. |
| `UsageUpdater` | Extends nothing (composes `Module`). Daily-cron usage sync (`VirtFusionDirect_UsageUpdate` delegates here). Batches per-server reads via `Curl::multiGet` and polls only the operator-selected metrics. See "Usage Updates (daily cron)" below. |
| `Cache` | Two-tier caching: Redis (if `ext-redis` available) with atomic filesystem fallback. TTLs: OS templates 10min, traffic/backups 2min, packages 10min. |
| `ServerResource` | Transforms VirtFusion API response into flat key-value format for Smarty templates. Only reads `interfaces[0]`; for rDNS use `PowerDns\IpUtil::extractIps()` which walks all interfaces. |
| `AdminHTML` | Static methods generating admin services tab HTML (server ID editor, JSON viewer, action buttons, `rdnsSection()` widget). |
| `Log` | Thin wrapper around WHMCS module logging. |
| `PowerDns\Client` | PowerDNS HTTP API wrapper (`X-API-Key` auth): `ping`, `listZones`, `getZone`, `patchRRset`, `notifyZone`. PATCH success triggers an automatic NOTIFY so slaves pick up the SOA bump immediately. |
| `PowerDns\Config` | Loads settings from `tbladdonmodules` (module="virtfusiondns") and decrypts `apiKey` via WHMCS `decrypt()`. `isEnabled()` gates every PowerDNS call site. |
| `PowerDns\IpUtil` | Pure helpers: `ptrNameForIp` (v4/v6 nibble reversal), `expandIpv6`, `extractIps` (all interfaces), `findZoneAndPtrName` (standard + RFC 2317 classless), `parseClasslessZone`. |
| `PowerDns\Resolver` | Forward-DNS verification via `dns_get_record()` with up-to-5-hop CNAME following. Cached per (hostname, ip) pair. |
| `PowerDns\PtrManager` | Orchestrator: `syncServer`, `deleteForServer`, `listPtrs`, `setPtr`, `reconcile`, `reconcileAll`. Per-request zone cache. 10s per-IP write rate limit. Enforces FCrDNS before writes. |
| `StockControl` | Orchestrator for dynamic inventory. `recalculateForProduct()` and `recalculateAll()` compute per-product qty from live `/packages/{id}` + `/compute/hypervisors/groups/{id}/resources` data and write to `tblproducts.qty`. Fail-safe: null return = qty untouched. |

### Class Hierarchy

`ModuleFunctions` and `ConfigureService` both extend `Module`. Most business logic lives in `Module` — it handles API calls, auth, validation, and all feature-specific operations. The `resolveServiceContext()` method provides a standardized way to look up service → WHMCS service → control panel → curl client in a single call, eliminating boilerplate across all API methods.

### Client-Side

- **`templates/overview.tpl`** — Smarty template for client area, rendered as a tabbed dashboard (redesigned from the earlier single-column panel stack). Structure: Hypervisor maintenance banner → persistent `.vf-dash-header` (status badge, Login to Control Panel, Open Console, Mask Sensitive toggle, location/OS/lifetime meta chips) → `.vf-tabs` strip → `.vf-tab-pane` panes: **Overview** (Server Overview incl. rename + IP rows with copy buttons + provisioning/building/build-failed notices, Resources incl. filesystem usage), **Power & Rebuild** (rebuild progress banner, disabled-actions notice mirroring Overview's provisioning state, Power Management, Rebuild/OS gallery), **Performance** (Traffic chart, Live Stats 30s refresh), **VNC** (status badge, Enable/Disable, Open Console — deliberately no IP/Port/Password display, see the VNC tab note below), **Network** (always present — interface/IP detail panel, plus Reverse DNS only when PowerDNS enabled), **Manage** (password reset, SSH key self-service as an icon-card gallery, server root password reset, backups), **Self-Service** (only when configoption4>0). Billing Overview renders outside the tab system, always visible regardless of service status (Active/Suspended).
- **`templates/js/module.js`** — Vanilla JS + jQuery handling AJAX calls, DOM updates, status badges, power actions, all management UIs. Key helpers: `vfUrl()` (URL builder), `vfShowAlert()` (alert display), `vfRenderOsGallery()` (accordion gallery), `vfDrawTrafficChart()` (canvas chart, monthly bars + centered legend), `vfRenderIpCells()` (IP-row + copy button), `vfRenderNetworkInfo()` (Network tab's interface/speed/per-IP table, from `networkDetail` — see below), `vfRenderLiveStats()` / `vfRenderFilesystems()` (remoteState surfaces), `vfMaskString()` / `vfApplyIpMask()` / `vfToggleIpMask()` (Mask Sensitive — IPv4 keeps first 2 octets, IPv6 keeps first 2 hextets, hostnames keep first char per dot-label; inputs masked via `text-security: disc`), `vfActivateTab()` (dashboard tab switcher — hides/shows `.vf-tab-pane`s, syncs `[data-vf-tab]` buttons, drives the `#hash` route; also fires a window `resize` event on every activation so the Performance tab's traffic chart — drawn once when its AJAX resolves, which on first page load happens while that tab is still `display:none` and the canvas has zero size — redraws with real dimensions the moment the tab becomes visible, reusing `vfLoadTrafficStats`'s existing debounced resize handler), `vfApplyStatusBadge()` (badge state machine — build-lifecycle `data.status`/`data.buildFailed` take priority over the live libvirt power state `data.live.state`; only shows Running/Powered Off/Paused/etc. once the build is `complete`), `vfApplyProvisioningState()` (drives the provisioning/building/build-failed notices and disables Power/Rebuild buttons — UX only, `Module::requireProvisionedService()` server-side is the real gate), `vfLoadSshKeysManage()`/`vfAddSshKey()`/`vfDeleteSshKey()` (Manage-tab SSH key self-service, rendered as an icon-card gallery — `.vf-sshkey-card` per key with a corner `.vf-sshkey-remove` icon-button, not a text-row list; both add/delete re-call `vfLoadRebuildSshKeys()` afterward so the Rebuild tab's key dropdown never goes stale), `vfRenderOsGallery()`/`vfApplyOsFilters()` (client-area Rebuild panel's OS picker — one `.vf-os-card` per OS FAMILY/category, not per individual version; a family with more than one version embeds a `.vf-os-version-select` dropdown pre-set to its newest non-EOL release, clicking anywhere on the card or changing the dropdown both select the current version via a shared `selectFamily()` closure; `#vf-os-search` filters on a combined per-card search string covering the family name plus every version's name/version/variant. Deliberately NOT shared with the separate checkout-page OS gallery injected by `hooks.php`'s `ClientAreaFooterOutput`, which keeps its own older one-card-per-version collapsible-accordion-per-category implementation using the same `.vf-os-category-header`/`.vf-os-grid`/`.vf-os-card` CSS classes — the shared classes were upgraded for both surfaces, but the two galleries' JS is independent).

**Network tab — what VirtFusion's API can and can't tell us:** `ServerResource::process()`'s `networkDetail` block surfaces the primary interface's name/type/MAC/speed caps and, per assigned IP, gateway/netmask/resolvers/RDNS (IPv4) or subnet/cidr/gateway/resolvers/exhausted (IPv6) — all already present on the plain `GET /servers/{id}` response, just not previously parsed out (`primaryNetwork` only ever held formatted address strings). There is **no API signal distinguishing "IPv6 available but not yet assigned" from "not offered at all"** at the per-server/hypervisor-group level — an empty `ipv6` array means the same thing either way — and **no self-service attach/enable endpoint** for IPv6 (the only lever is an `ipv6: bool` flag on `POST /servers/{id}/build`, applied at (re)build time only). `Module::checkIpv6BlocksExist()` is the closest available signal: an account-wide (not per-hypervisor-group) check of `GET /connectivity/ipblocks` for any enabled block with free IPv6 capacity, cached 10 min, only called when a server has no IPv6 assigned yet (client.php's `serverData` case gates it). Its docblock spells out the caveat in detail — IP blocks carry no queryable hypervisor-group relation (only an admin free-text `name` like "V6 For BHV 1,3"), so this can only ever produce a soft "IPv6 may be available — contact support," never VirtFusion panel's precise "available for this server, click to enable." Similarly, **Boot Menu/boot order/ISO mount** (`settings.config.bootOrder`/`bootMenu`/`networkBoot`/`customISO`) are read-only fields on the server object — grepping every `/servers/{id}/modify/*` endpoint (`memory`, `cpuCores`, `traffic`, `name`, `cpuThrottle`) turns up nothing for boot settings; VirtFusion doesn't expose a write endpoint for them at all, so this was deliberately left out of the client area entirely rather than built as a dead-end read-only display.

**VNC enable/disable is back as a client-area tab (reversing the 1.5.0 removal).** Two earlier fix attempts at the "Open Console hangs forever" problem both failed the same way: first, picking a longer/shorter fixed delay based on VirtFusion's `enabled` flag (documented unreliable even when true); then, having the popup actively probe a throwaway `WebSocket` against the wss URL and only proceeding once one opened *and stayed open* ~600ms. Both failed in practice — the wss fronting proxy accepts the handshake and keeps it open regardless of whether a real backend is listening (confirming the `enabled`-is-unreliable finding applies at the transport level too, not just the flag), so **no client-side signal, guessed or actively probed, can distinguish "proxy accepted" from "VNC is actually running."** The only path that behaves like VirtFusion's own panel (which shows a real multi-second "Enable VNC" task before exposing connection details) is to make enabling an explicit, blocking, server-side-confirmed action rather than something "Open Console" tries to paper over.

So `client.php`'s `toggleVnc` case (re-activated — it was previously a "dead path" no UI called) now blocks the HTTP response itself on enable: after calling `Module::toggleVnc($id, true)`, it re-polls `getVncConsole()` up to 10× / 1.5s (~15s bounded window) until `vnc.enabled` is actually `true`, and reports `confirmedEnabled` in the response either way. The VNC tab (`vf-tab-vnc` — `vfApplyVncState`/`vfToggleVncTab` in `module.js`) surfaces this as an explicit Enable/Disable flow matching VirtFusion's panel layout, **minus the IP/Port/Password display their panel has** — this install blocks direct external VNC client login at the network level, so `client.php`'s `toggleVnc` case redacts `vnc.password`/`vnc.wss` from its response before it ever reaches page-level JS/DOM (the browser console is the only supported connection path, and `vncViewer` injects the password server-side directly into the popup, never through this state). **Open Console (both the header quick-action and the VNC tab's own copy — kept in sync via the shared `.vf-vnc-open-btn`/`.vf-vnc-open-spinner`/`.vf-vnc-open-alert` classes, not IDs, since two independent copies of the same control now exist) is `disabled` by default and only becomes clickable once `vfApplyVncState()` sees a confirmed-enabled state** — from `data.vncEnabled` on every `serverData` load (cheap, no extra call — `ServerResource.php`'s pre-existing but previously-unused `vncEnabled` field) or from the VNC tab's own enable/disable round-trip; unlike the Reverse DNS/Self-Service tabs, the VNC tab has no lazy-load script of its own since serverData already carries everything it needs. This means by the time a customer can click Open Console at all, enabling was already server-confirmed — `vncViewer`'s popup-side WebSocket-probe-and-retry logic (previous paragraph's second attempt) stays in place underneath as defense-in-depth for the now much narrower case of VNC being disabled again in the gap between the tab confirming it and the popup opening, but is no longer the primary defense.

**Inline view/edit toggle pattern:** the Server Overview "Name" field and each Reverse DNS PTR row used to render as an always-open `<input>` — every field looked mid-edit even when the customer just wanted to see the current value. Both now default to a plain-text view (`.vf-inline-edit` — text + a small pencil `.vf-inline-edit-btn`) and only reveal their input/Save/Cancel row (`vfSetRenameEditing()` for the rename field; the `setEditing()` closure inside `vfRenderIpRow()` for each PTR row) when the customer clicks to edit. Saving or cancelling returns to view mode. Reusable CSS lives under "Inline view/edit toggle" in `module.css` — apply the same pattern to any future always-editable-by-default field rather than inventing a new one.

**Rebuild form progressive disclosure:** the OS gallery/hostname/SSH-key form used to render fully expanded the moment a customer opened the Power & Rebuild tab — a lot of visual weight (and an AJAX fetch) for a destructive action most tab visits have nothing to do with. It's now collapsed by default behind a plain "Rebuild Server" trigger (`vfShowRebuildForm()`/`vfHideRebuildForm()`), **except** when the server has never been built (`vfServerNeverBuilt`/`neverBuilt` — see the "Never-built servers" note above), where `vfApplyProvisioningState()` expands it immediately since it's the primary and often only relevant action on that tab in that state, and there's nothing yet to be careful about. OS templates/SSH keys still fetch unconditionally on page load either way (cached 10 min server-side) — the toggle is purely a visibility concern, no lazy-loading logic to get wrong.

**Server Overview vs. Resources duplication:** the Server Overview grid used to repeat Memory/CPU/Storage/Traffic as bare text — the exact same four numbers the Resources panel directly below already showed, with better presentation (progress bars for Traffic/Filesystem). Removed from Server Overview, which now covers identity only (name/hostname/IPv4/IPv6); Resources stays the single place for resource figures. When adding a new server-level datum, check both panels first — don't reintroduce a second copy of something Resources already covers.

**Live Stats CPU context:** `data.live.cpu` is a percentage of *total allocated* capacity, not per-core load, but the bare percentage alone had no sense of scale (unlike Memory, which always paired its percentage with absolute GB figures). `vfRenderLiveStats(live, cpuCores)` now takes the allocated core count (`data.cpuRaw`/`response.data.cpuRaw` from both call sites — the initial `vfServerData()` load and the 30s `_vfLiveStatsRefresh` poll) and labels the gauge "of N cores" instead of a static "load".

**Client-facing platform naming:** never name the underlying panel vendor in customer-visible text — use generic "Control Panel" or the install's branded name in the small-print fallback link (currently customer-edited past what this module ships by default; don't overwrite it). Internal code comments/PHP namespaces/asset paths keep the real vendor name since those are developer-facing only, never rendered to a customer — don't "fix" those.

**Server Overview layout:** `#vf-server-info` reuses the Resources panel's own row markup — `.vf-resource-item` + `.d-flex.justify-content-between` (bold label left, value right) — for visual consistency with the panel directly below it: left column holds Name (view/edit pencil toggle, `.vf-inline-edit`) and Hostname, right column holds IPv4 and IPv6. The 2-column split itself (`.vf-overview-cols`/`.vf-overview-col`, plain flexbox) is **never applied to `#vf-server-info` itself** — it lives on an inner child div. Add new identity fields as another `.vf-resource-item mb-3` inside the correct `.vf-overview-col`. A "heading + subtitle" treatment (Name as a page-style heading, Hostname as a subtitle, both pulled out of the row grid) was tried and reverted — back to all-rows was preferred. Row labels across both Server Overview and Resources use `.vf-row-label` (a small muted `.vf-row-icon` SVG + the label text) — a scan aid, not decoration; give any new row the same treatment for consistency. IPv6's empty state shows a message (`#vf-data-server-ipv6-empty`) instead of a bare "-", reusing the same "may be available, contact support" vs. "not assigned" distinction the Network tab's `vfRenderNetworkInfo()` uses via `data.networkDetail.ipv6BlocksExist`.

**Dark mode — native Lagom tokens, no parallel dark stylesheet.** This install's theme is Lagom (RS Studio), toggled by adding `lagom-dark-mode` to `<html>` (confirmed by inspecting a live page — not documented publicly). Lagom's own CSS is fully custom-property driven and already redefines these tokens under `html.lagom-dark-mode`, so `module.css` just points every color that needs to adapt at `var(--lagom-token, original-literal)` instead of maintaining a separate `html.lagom-dark-mode { ... }` override block — a first attempt at exactly that (hand-tuned hex values per selector) was written and then deliberately thrown away in favor of this. Tokens in use, confirmed by reading `templates/lagom2/core/styles/depth/assets/css/vars/*.css`: `--gray-lighter` (mid-grey muted text, same value both themes — only near-black/near-white extremes get re-tuned), `--gray-lighter-3` (border, light `#DEE0E3`/dark `#424242`), `--gray-lighter-4` (divider/fill, light `#EFEFF1`/dark `#303030`), `--gray-faded` (light `#F7F7F8`/dark `#2B2B2B`), `--gray-darker` (emphasis text that **flips** — light `#17191C`/dark `#E0E0E0`), `--gray-base` (secondary text, light `#4B4F58`/dark `#B3B3B3`), `--state-success/warning/danger/info-bg`+`-text` (badge/alert tint pairs, already tuned per theme), `--badge-default-bg`, `--badge-bg`, `--dropdown-bg`/`--dropdown-border`/`--dropdown-box-shadow` (floating-menu surface — reused for the confirm modal and rename dropdown too), `--modal-content-box-shadow`. When adding new UI, reach for one of these instead of a literal hex; if none fits, ask before hand-picking a dark equivalent rather than guessing — re-fetching `vars/colors/default.css`, `vars/components.css`, `vars/general.css`, `vars/buttons.css` from a live Lagom install is how this list was built.

**Gotcha — don't put a layout `display` (flex/grid) on any element a JS `.show()`/`.hide()` call targets.** `vfServerData()` toggles `#vf-server-info` via jQuery `.show()`, which sets an inline `style="display: block"` on that exact element — inline styles beat any class-based CSS rule, so a `display:flex`/`display:grid` class placed directly on `#vf-server-info` gets silently clobbered the instant JS reveals it (multiple layout attempts on this panel failed for exactly this reason before the cause was found — each one looked identical, a single stacked column, regardless of which CSS technique was used, which is what gave away that the columns were never the problem). Resources panel avoids this because its `.row`/`.col-md-6` split lives on an inner div under `#vf-resources-panel` (the element JS actually toggles) — same pattern to follow for any future panel with both a JS-toggled visibility root and an internal multi-column layout.

**Panel-to-panel separation is intentionally left to the theme.** Adjacent panels (e.g. Server Overview directly above Resources) can render with little to no visible border/shadow/gap between them depending on the WHMCS theme in use — an explicit `.vf-dashboard .panel.card` override (border/shadow/margin, `!important`) was tried and reverted; giving every panel its own bordered/shadowed "card" chrome is a bigger, deliberate design decision, not a bug fix — don't re-add it as a quick patch. If panel separation needs revisiting, treat it as a real design pass.

**Resources panel — plain label:value rows, not stat tiles.** A "stat tile" treatment for Memory/CPU Cores/Storage/Traffic (bordered `.vf-stat-tile` boxes, borrowing visual weight from VirtFusion's own Memory/CPU cards) was tried and reverted — the original flat `.vf-resource-item` + `.d-flex.justify-content-between` rows (bold label left, value right, in the `.row`/`.col-md-6` split) were judged to look better. Don't reintroduce the tile treatment here without it being asked for again.

**Live Stats Memory partial-data fallback:** `vfRenderLiveStats()`'s memory gauge needs `live.memoryActualKB` (allocated) and `live.memoryUnusedKB` (guest-reported free) to draw the used/total bar. Unlike CPU utilization (hypervisor-level, needs nothing from inside the guest), `unused` specifically depends on the guest's memory-balloon driver actively reporting stats — some guests/hypervisor configs report `actual` but never populate `unused`. The function now degrades in three tiers: both present → full bar; only `actual` present → "X allocated / usage not reported by guest" (no bar); neither → "-". This isn't a caching/sync issue in this module — it's a live passthrough of whatever VirtFusion's `remoteState` returns per request.

**`Module::groupOsTemplates()` "Other" merge gotcha:** singleton categories (≤1 template) from VirtFusion's raw template list get merged into a synthetic `'Other'` bucket. If the VirtFusion install ALSO has a genuine category literally named "Other" with >1 templates (survives the loop via the normal, non-singleton branch), the merge now folds into that existing entry instead of pushing a second array item with the same display name — the older code didn't check for this and would silently render two identically-labelled "Other" groups. Every panel's own show/hide logic (`vfServerData`, `vfLoadTrafficStats`, `vfRenderLiveStats`, etc.) targets its own element IDs directly and is unaware of which tab pane wraps it — a `display:block` child inside a `display:none` inactive pane still renders nothing, so none of that logic needed to change when panels were nested into tabs.
- **`templates/js/keygen.js`** — Client-side SSH Ed25519 key generator using Web Crypto API (loaded on checkout page)
- **`templates/css/module.css`** — Cross-theme styles with Bootstrap 3/4/5 dual class support (`panel card`, `panel-body card-body`) preserved on every panel inside the tabs. Panel margins are `mb-2` (8px) for tight stacking; `.vf-panel-grid` provides side-by-side panel layouts when used. The dashboard shell itself (`.vf-dash-header`, `.vf-tabs`, `.vf-tab-pane`) is a Bootstrap-independent custom component, same precedent as `.vf-confirm-*`.

### Sidebar Integration

- No "On This Page"/"Jump to Tab" sidebar group — a `ClientAreaPrimarySidebar` hook doing this existed briefly during the tabbed-dashboard redesign but was removed as redundant once the tabs render directly on the page.
- **`ServiceSingleSignOnLabel` metadata** is set to "Login to VirtFusion Panel" but the auto-render of this in the WHMCS 9 sidebar is unreliable. The reliable surface is the inline "Login to Control Panel" button in the dashboard header, which calls `vfLoginAsServerOwner()` to fetch a one-shot SSO URL via `Module::fetchLoginTokens()` and opens it in a new tab.

### Never-built servers (no initial OS installed)

`ConfigureService::initServerBuild()` silently no-ops (logs and returns false) if checkout didn't collect an "Initial Operating System" custom field value — the WHMCS service still gets created with a valid `mod_virtfusion_direct.server_id`, but VirtFusion never receives a `/servers/{id}/build` call. The server sits at VF `state=allocated` with `built=null` indefinitely; nothing auto-recovers it. This used to be rare — a `ShoppingCartValidateCheckout` hook in `hooks.php` blocked checkout entirely until an OS was selected — but that hook was **deliberately removed** so OS selection is optional at order time, since this never-built state is already fully handled end to end (`needsSetup` badge/notices, the Overview tab's "Choose one now" link, the Rebuild panel's "Set Up Your Server" relabel below). Don't re-add that validation hook as a "fix" for orders arriving without an OS — that's the intended, supported flow now, not a bug. Note WHMCS's own per-field "Required" checkbox (Admin → the product's Custom Fields tab, on "Initial Operating System") is a separate, admin-configured setting this module doesn't control — if checkout is still blocking, check there before assuming it's this module's code.

`Module::rebuildServer()` and `ConfigureService::initServerBuild()` POST to the exact same VirtFusion endpoint (`/servers/{id}/build`) — VirtFusion doesn't distinguish "first install" from "reinstall." The client area's Rebuild panel (`vf-sec-rebuild`) exploits this: `vfApplyProvisioningState()` in `module.js` detects `data.builtAt === null` and relabels the panel "Set Up Your Server" (neutral copy, no destructive-action confirm dialog, primary-blue button) instead of "Rebuild Server" (destructive copy, danger-red button, confirm-before-erasing dialog) — same underlying `vfRebuildServer()` call either way. This is also why the Rebuild/Setup button stays enabled through the `needsSetup` and `failed` states while Power buttons don't: picking an OS is the self-service recovery action for both, so blocking it would strand the customer with the VirtFusion panel as their only way out.

**`name`/`hostname` gotcha:** `POST /servers/{id}/build` 422s (with an empty `errors: []` body — no useful message) when called on a server that's never been built unless the request includes VirtFusion's **`name`** field specifically. Both `name` (display label — what the existing rename feature edits) and `hostname` (guest DNS hostname, shown separately in the Overview "Hostname:" row) are documented as optional in the OpenAPI schema (only `operatingSystemId` is marked required) — that's misleading. The proof is `ConfigureService::initServerBuild()`, the checkout-time build call that has always worked for a genuinely fresh server: it sends a generated `vps-{random}` string under `name`, never touches `hostname` at all. An earlier fix attempt sent the value under `hostname` (matching the OpenAPI field name literally, without cross-checking the working precedent) and still 422'd — `Module::rebuildServer()` now sends the same value under **both** `name` and `hostname` to be safe, matching what's actually proven to work.

`#vf-rebuild-hostname` in `overview.tpl` makes this an explicit, always-populated field rather than trying to infer never-built-ness server-side: `vfApplyProvisioningState()` pre-fills a suggested `vps-{random}` value for a never-built server (`neverBuilt`) or the current live hostname for a genuine rebuild, and `vfRebuildServer()` refuses to submit without one (client-side RFC-1123-ish regex, `VF_HOSTNAME_RE`). `client.php`'s `rebuild` case re-validates server-side (same regex) and rejects with 400 before ever reaching VirtFusion. `Module::rebuildServer($serviceID, $osId, $hostname, $sshKey)` takes `$hostname` as required (not optional). A genuine rebuild that changes the hostname/name now also works (previously the field didn't exist in the UI at all, so a real rebuild always silently preserved the existing values by omitting both fields).

Status badge and Overview-tab notices distinguish four non-`complete` states: not-yet-provisioned (`server_id` unset), `needsSetup` (allocated, never built — actionable, links to the Power & Rebuild tab), `building` (queued/other transitional state — passive, wait), and `failed` (`buildFailed=true` or `state=failed` — actionable, offers retry).

### VNC viewer security model

- Customer clicks "Open Console" → `window.open('client.php?action=vncViewer&serviceID=X')`.
- The route checks `isAuthenticated()` + `validateUserOwnsService()` + `requireProvisionedService()`, then POSTs to `/servers/{id}/vnc {vnc:true}` to rotate the wss token, returning `text/html` with the noVNC shell embedded (hidden `#con` / `#pass` / `#server-name` inputs + `<script src="{vfBaseUrl}/vnc/vnc.js">`). Headers: `X-Frame-Options: DENY`, `Cache-Control: no-store, private`.
- The wss URL never appears in any URL the customer can copy or share. Each open rotates the token, so any prior credential exposure is short-lived. Other customers landing on the popup URL get a 403 from the ownership check.
- The popup HTML is delivered with a strict CSP (`default-src 'none'`, `script-src` restricted to the WHMCS host + the VirtFusion panel origin, `connect-src` restricted to the VF wss endpoint + panel) and `X-Frame-Options: DENY` so the viewer cannot be re-hosted or embedded.

### Removed Features

- **Firewall** — Removed (non-functional; rulesets must be created in VirtFusion admin panel)
- **IP add/remove buttons** — Removed; IPs are managed by VirtFusion during provisioning
- **Upgrade/Downgrade link** — Removed from resources panel
- **VNC enable/disable toggle** — Removed in 1.5.0 (VirtFusion's POST `/vnc {vnc:false}` only manipulates a firewall flag; the wss endpoint accepts WebSocket upgrades regardless, so the toggle looked like an access control but wasn't), **reintroduced later as the VNC tab** — see the "VNC enable/disable is back as a client-area tab" note above for why: Open Console hanging indefinitely on a never-enabled server turned out to need an explicit, server-confirmed enable step, not a client-side toggle framed as security. The disable half is still honestly just a firewall flag, not real access control — the tab's copy doesn't claim otherwise.
- **Standalone Network panel** — Removed in 1.5.0 (duplicated Server Overview's IP rows; per-IP copy buttons moved into the Overview cells via `vfRenderIpCells()`), then **reintroduced as the Network tab** later — the new version shows genuinely new info Overview never had (interface MAC/type/speed, per-IP gateway/netmask/resolvers/RDNS table, IPv6 subnet detail) rather than duplicating the Overview IP rows, so it isn't the same removal being undone.
- **Network Speed row** in the Resources panel — Removed in 1.5.0. VirtFusion's `inAverage` / `outAverage` etc. all return 0 in our setup, so the row was always empty there. The Network tab's Speed field (added later) shows the same values but renders `0` as `∞` (unmetered/uncapped) rather than hiding the row — matches how VirtFusion's own panel displays an uncapped speed limit, and is genuinely useful once a package *does* set a cap.

### Data Flow: Server Creation

1. WHMCS calls `VirtFusionDirect_CreateAccount()` → `ModuleFunctions::createAccount()`
2. Checks/creates VirtFusion user via external relation ID (WHMCS client ID)
3. Reads configurable options (Package, Location, IPv4, Memory, CPU, Bandwidth, etc.)
4. Dry-run validation → actual API POST to `/servers`
5. Stores server ID in `mod_virtfusion_direct` table
6. Updates WHMCS hosting record (IP, username, password, domain)
7. If the PowerDNS addon is enabled, calls `PowerDns\PtrManager::syncServer()` to write PTRs (non-blocking; failures log but never fail provisioning)
8. Calls `ConfigureService::initServerBuild()` with selected OS + SSH key

Custom fields (`Initial Operating System`, `Initial SSH Key`) are auto-created by `Database::ensureCustomFields()` on module load for all products using this module. No manual SQL setup required.

### Reverse DNS (PowerDNS)

Opt-in integration via the companion `VirtFusionDns` addon module. Loose-coupled: the server module never requires addon code at runtime; it queries the addon's `tbladdonmodules` row and short-circuits when `enabled=0` or the addon isn't activated. Activate via WHMCS Admin → Addon Modules → VirtFusion DNS.

**Settings** (`tbladdonmodules`, module="virtfusiondns"): `enabled` (yesno), `endpoint` (e.g. `https://ns1.example.com:8081`), `apiKey` (encrypted by WHMCS), `serverId` (usually `localhost`), `defaultTtl` (3600), `cacheTtl` (60).

**Lifecycle hooks:**
- `createAccount` → sync PTRs to server hostname (forward DNS must match before each write)
- `renameServer` → update only PTRs whose current content equals the old hostname (preserves client-custom PTRs)
- `terminateAccount` → delete every PTR before `Database::deleteSystemService()`
- `VirtFusionDirect_TestConnection` → merged VirtFusion + PowerDNS health check
- `DailyCronJob` → `PtrManager::reconcileAll()` — additive-only (never overwrites)

**Client-facing actions** (`client.php`): `rdnsList`, `rdnsUpdate`. Admin (`admin.php`): `rdnsStatus`, `rdnsReconcile` (accepts `force=1` for explicit reset).

**`reconcile()`/`reconcileAll()` summary buckets** — `added`, `reset`, `preserved`, `forward_missing`, `no_zone`, `not_built`, `errors`. `not_built` (not a failure — kept separate from `errors` on purpose) means `PtrManager::extractHostname()` couldn't find a `name`/`hostname`, the normal shape of a server that's never completed a build (VirtFusion gives it `name:""`/`hostname:null` until `/servers/{id}/build` succeeds) — there's no hostname yet to write a PTR for. This became common once checkout stopped requiring an OS selection (see "Never-built servers" above). Don't read a nonzero `not_built` count as something broken; a nonzero **`errors`** count is the one worth investigating, and every place that increments it calls `Log::insert('PowerDns:reconcile', ...)` with a specific reason — check the module log before guessing at causes.

**Stale cached `server_object` self-heals during reconcile.** `reconcile()` reads the server's hostname from the *cached* `server_object` column (`mod_virtfusion_direct`), not a live API call — but that cache is only ever written at creation time (`systemOnServerCreate`) and by the manual, admin-triggered "Update Server Object" module command; nothing else refreshes it automatically. A server imported/attached to this module after being provisioned some other way can have a cached blob frozen at `name:""`/`hostname:null` forever even though the live server has a real hostname now — this looked exactly like the never-built case (wrongly landing in `not_built`, or `errors` before that bucket existed) even with a live, working server. Real incident: service 2957 — "Server Info" (built from a live API call) showed a correct name/hostname, but `reconcile()` still saw the stale empty ones from the cache. Fix: when the cached blob has no hostname, `reconcile()` now falls back to a live `Module::fetchServerData()` call (the same one `admin.php`'s `rdnsStatus`/`listPtrs` path already makes) before giving up — if that turns up a hostname, it's used immediately *and* written back via `Database::updateSystemServiceServerObject()` so the cache repairs itself for next time. Only lands in `not_built` if the live data agrees there's genuinely no hostname yet; only lands in `errors` if the live refetch itself fails.

**Client UI:** Reverse DNS panel in `templates/overview.tpl` (rendered by `vfLoadRdns()` / `vfRenderRdnsPanel()` / `vfUpdateRdns()` in `module.js`). Admin services tab gets a status widget via `AdminHTML::rdnsSection()`. Rows use the inline view/edit toggle pattern (see `.vf-inline-edit` in `module.css`) — **except** rows with `status: 'no-zone'` (`PtrManager::listPtrs()` — `locate($ip)` found no zone at all covering this IP, standard or RFC 2317 classless), which get a muted "no reverse DNS zone configured — contact support" note instead of an edit pencil. That status is a purely operator-side nameserver-config gap, not something a customer can fix — offering an editable field there was a guaranteed dead end, since `rdnsUpdate` would reject the exact same write with the exact same `no-zone` reason anyway.

**FCrDNS rule:** Every PTR write (auto or client-initiated) requires the hostname's forward DNS (A/AAAA) to already resolve to the target IP. On mismatch, auto-sync logs and skips; client edits return a 400 with guidance.

**Zone handling:** Zones are operator-managed — the module never creates zones. Zone discovery uses `GET /zones` (cached for `cacheTtl`) + longest-suffix match. RFC 2317 classless delegations (`X/Y.octet.octet.octet.in-addr.arpa.`) are supported: both CIDR-prefix (`0/26`) and block-size (`64/64`) conventions are parsed, and PTRs are written with the classless sub-zone label in the record name.

**SOA / NOTIFY:** PowerDNS auto-bumps SOA serials when `soa_edit_api=INCREASE` is set on the zone. After every successful PATCH the module issues an explicit `PUT /zones/{id}/notify` so slaves refresh immediately rather than waiting for the next scheduled poll.

**Safety properties:**
- PowerDNS failures never block VirtFusion operations (try/catch at every call site)
- Cron is additive-only — never auto-overwrites a PTR
- Admin Reconcile button supports `force=1` for explicit reset to hostname
- Client edits are IP-ownership-checked against a *fresh* VirtFusion fetch (not cached `server_object`), defending against reassigned-IP stale-ownership
- Per-IP write rate limit (10s, via `Cache`) prevents save-button abuse

### Configurable Option Mapping

Custom option names can be mapped in `config/ConfigOptionMapping.php` (copy from `-example.php`). Default mapping keys: `packageId`, `hypervisorId`, `ipv4`, `storage`, `memory`, `traffic`, `cpuCores`, `networkSpeedInbound`, `networkSpeedOutbound`, `networkProfile`, `storageProfile`.

### Inventory / Stock Control

Opt-in per product via WHMCS's native stock-control toggle (`tblproducts.stockcontrol=1`). When enabled, the module overwrites `tblproducts.qty` with the real number of VPSes that can still be provisioned — WHMCS then handles the "Out of Stock" badge, Add-to-Cart gating, and checkout refusal natively. No templates or JS required.

**Data sources (authoritative):**
- `GET /packages/{id}` — per-VPS resource footprint (`memory`, `cpuCores`, `primaryStorage`, `primaryStorageProfile`, `enabled`)
- `GET /compute/hypervisors/groups/{id}/resources` — live free/allocated per hypervisor with per-metric quotas, storage pools (filtered by `pool.storageType` against the package's `primaryStorageProfile` *type code* — see Safety properties), and a group-level IPv4 pool

**Algorithm:** for every group the product can be placed in (default `configoption1` plus every numeric value of the `Location` configurable option), sum `min(memory, cpu, storage)` across eligible hypervisors (enabled AND commissioned AND !prohibit) and cap by the group-level IPv4 pool (`max` across hypervisors, not summed — IPv4 is a single group-wide pool). Sum across groups → qty.

**Triggers:**
- `AfterModuleCreate` — post-provision refresh; bursts rate-limited to one recalc per 30 s via `stockrefresh:event` cache key.
- `AfterModuleTerminate` — post-termination refresh; shares the same 30 s rate-limit key.
- `AfterCronJob` — every-2-hour safety net (captures out-of-band VirtFusion panel changes). Tunable via `STOCK_CRON_INTERVAL_SECONDS` constant in `hooks.php`.
- `ClientAreaPageCart` — opportunistic per-product refresh on cart/order pages with a 60 s rate-limit key (`stockrefresh:{pid}`). The `grpres:{id}` cache (120 s TTL) naturally coalesces bursts.
- `admin.php?action=stockRecalculate` — admin-triggered full recalc (POST + same-origin required); returns JSON `{productId: qty}` map.

**Order auto-accept:** `AfterModuleCreate` additionally calls WHMCS `AcceptOrder` with `autosetup=false` when the service's parent order is still Pending. Closes the loop for installs that rely on pending-order workflows for non-VF products but want VF provisions to auto-advance.

**Caching:** `pkg:{id}` 600 s (package definitions rarely change), `grpres:{id}` 120 s (resources change under load). Confirmed 404s cached 60 s so re-creating a deleted package/group takes effect quickly.

**Safety properties:**
- Transient API failures (null from `fetchPackage` / `fetchGroupResources`) leave `qty` UNTOUCHED — never silently takes the catalogue offline.
- Confirmed-missing conditions (HTTP 404 on package, `package.enabled=false`) return qty=0 — the product genuinely cannot be provisioned.
- IPv4 cap is max-within-group (not summed across hypervisors) to avoid double-counting the shared pool.
- Storage matching uses the package's `primaryStorageProfile` as a **storage type code** (it mirrors VirtFusion's `server_packages.storage_type` column — a *filter*, not a pool id). The hypervisor must expose at least one `otherStorage[]` pool whose `storageType` equals that code; if multiple match (e.g. several mountpoint pools on the same hypervisor) the one that fits the most VMs wins. A disabled pool is skipped, not fatal — an enabled peer of the same type still contributes. Hypervisors with no pool of the matching type contribute 0. Falls back to `localStorage` only when the package has no profile set (`primaryStorageProfile <= 0`).
- Stock control is gated by `tblproducts.stockcontrol=1` per product — the module never touches qty on products that opt out.

**Per-product setting:** `stockSafetyBufferPct` (configoption7, default 10). Reserves X% of each resource's `max` before computing fits; ignored for unlimited resources (`max=0`) and for IPv4 (no per-hypervisor `max` in the response). Admins can override per product in the module settings; blank falls back to 10%.

**API scope required:** the VirtFusion API token must have read access to both `/packages` and `/compute/hypervisors/groups`. The Test Connection button probes the compute endpoint and shows a clear error if scope is missing.

### VirtFusion 8 features (`lib/Features.php`, `lib/PaidActions.php`)

- **One method per panel call** in `Features` (extends `Module`), returning `['ok', 'code', 'data', 'body', 'error']`; `error` is the panel's own message (`Module::apiErrorMessage()` reads both `{msg}` and `{errors}` shapes). `client-features.php` / `admin-features.php` hold the endpoints; `client.php` / `admin.php` route the listed actions to them before their own switch. Every client change: POST + same origin + rate limit + Active service; reads: ownership + provisioned.
- **Firewall:** add rules with `locked: false`. The admin API locks rules by default, and a locked rule is the provider's (the customer can't change it). Locked-rule changes are refused in `Features::ownFirewallRule()` too, not only in the UI.
- **Disks:** VirtFusion refuses `POST /servers/{id}/disks` before a server is built and refuses local disks on hypervisors that disable "Local (default)": at create, use `additionalStorage1Enable`/`Capacity` in the create body; afterwards, create on the primary disk's `storagePoint`. A queued (not yet created) disk can't be grown: cancel its pending create and queue a new one. Never shrink or delete automatically. Changes run at the next power change.
- **Traffic:** `/servers/{id}/traffic` `monthly[].limit` excludes traffic blocks, but `GET /servers/{id}` `traffic.public.currentPeriod.limit` includes them. Add blocks only to the former.
- **Paid actions:** invoice first, action on `InvoicePaid`; rows are claimed (`pending` → `running`) before running so a repeated hook can't apply twice; failures go to `tbltodolist`. Testing `PaidActions::create()` on a demo copy sends real invoice emails to whichever client it uses: use a test client.
- **Backup Manager job list lags:** a job can show `running` for minutes after it finished; the server queue (`GET /servers/{id}/queue`) is the live state. Migration and suspension are refused (409/423) while any task runs.
- **Rescue SSH address** comes from the panel's rescue network and may be private; the client area also points to the VNC console.
- **Add-on upgrades (`lib/ResourceUpgrade.php`):** `UpgradeProduct` with `type=configoptions` works even with config-option upgrades off on the product, and only changes the options sent. Prices come back as WHMCS `Price` objects (`toNumeric()`). WHMCS refuses a new upgrade while one is unpaid. WHMCS runs Change Package once per upgraded option, so it must be idempotent. A paid, applied upgrade order still stays `Pending` in WHMCS: `ResourceUpgrade::activateOrder()` (hooks `AfterConfigOptionsUpgrade`, `AfterProductUpgrade`, `InvoicePaid`) marks it Active. A build needs a fully qualified hostname (422 "Invalid hostname").

### Usage Updates (daily cron)

`VirtFusionDirect_UsageUpdate()` is called by the WHMCS daily cron **once per control server** and delegates to `UsageUpdater::run()`. It syncs `tblhosting` (`diskusage`, `disklimit`, `bwusage`, `bwlimit`, `lastupdate`; these are WHMCS's real column names, an earlier `diskused`/`bwused` made every write fail).

VirtFusion exposes **no bulk usage endpoint** — traffic and disk are strictly per-server. The original implementation therefore issued one or two *serial* reads per server, the most expensive being `GET /servers/{id}?remoteState=true` (a live libvirt round-trip for qemu-agent disk stats). On a multi-thousand-VPS fleet the job ran 20+ hours and never finished. The rewrite fixes that:

- **Admin picks what we poll** — per-product `Usage Polling` option (configoption8): `0` Disabled, `1` Bandwidth only (default), `2` Disk only, `3` Bandwidth + Disk.
- **Cheapest sufficient call per metric** — bandwidth needs only `GET /servers/{id}/traffic` (its `monthly[0]` carries **both** used bytes and the GB limit, so no extra "limits" fetch and **no** remoteState). The expensive remoteState call is incurred **only** by Disk/Both modes (disk usage + storage limit).
- **Bounded concurrency** — the needed reads run through `Curl::multiGet()`'s rolling window instead of one-at-a-time, collapsing wall-clock to ~O(count / concurrency).

**Tunables** (define in WHMCS `configuration.php`; same `defined()` convention as `VFD_REDIS_*`):
- `VFD_USAGE_UPDATE_MODE` — `off`|`bandwidth`|`disk`|`full`. When defined it governs **every** service install-wide and overrides the per-product option. `off` is the emergency kill switch: it makes the **whole** job a no-op — polling **and** top-off. To stop only the expensive polling while keeping billing top-off, use `bandwidth` (or the per-product option).
- `VFD_USAGE_UPDATE_CONCURRENCY` — max simultaneous reads (default `10`).
- `VFD_USAGE_UPDATE_TIMEOUT` — per-request timeout in seconds (default `25`).

**Precedence:** `VFD_USAGE_UPDATE_MODE` (if defined) → per-product `Usage Polling` → built-in default (Bandwidth only).

**Self-service auto top-off is decoupled from polling** — it runs in its own pass (Phase 3b) for every linked Active service and is governed **solely** by the product's threshold/amount (configoption5/6). Choosing `Usage Polling: Disabled` for a product stops its metric reads but **never** stops its customers' credit top-off (the one exception is the install-wide `VFD_USAGE_UPDATE_MODE=off` kill switch, which stops everything). It stays on the per-service sequential path because it moves money (POST credit) and re-reads each user's balance between decisions, so batching would risk double-crediting; it is near-zero volume on most installs.

**Fail-safe:** a stalled/failed read (non-200 or transport error) leaves that service's record **untouched** — usage is never zeroed on a transient API hiccup. Disk usage is also only written when qemu-agent `fsinfo` reports `>0` bytes.

## Security Patterns

- All PHP files start with `if (!defined("WHMCS")) die()` to prevent direct access (except entry points using `init.php`)
- Client endpoints validate WHMCS session AND service ownership before any operation
- API tokens stored encrypted in WHMCS server password field (decrypted via `localAPI('DecryptPassword')`)
- Input validation: type casting (`(int)`), regex filtering, `filter_var()` for IP addresses
- Output escaping: `htmlspecialchars()` in PHP, `$('<span>').text()` in jQuery, `{escape:'htmlall'}` in Smarty
- SSL verification enabled on all API calls (`CURLOPT_SSL_VERIFYPEER` + `CURLOPT_SSL_VERIFYHOST = 2`)
- Server rename validated both client-side and server-side with RFC 1123 regex
- **IDOR defense for account-scoped (not service-scoped) API resources:** VirtFusion's API token is account-wide-admin — endpoints like `DELETE /ssh_keys/{id}` don't scope by end-user identity, so nothing upstream stops one customer from acting on another customer's resource by guessing/incrementing an ID. Where this applies (currently: `client.php`'s `sshKeyDelete`), the module fetches the requesting customer's own resource list first and only proceeds if the requested ID is actually in it — the same pattern `rdnsUpdate` already uses for IP ownership (fetch-fresh-then-verify, not trust-the-client-supplied-ID).

## VirtFusion API Compatibility

- **API reference (OpenAPI spec):** https://docs.virtfusion.com/api/openapi.yaml
- **Tested against:** VirtFusion v7.0.0 Build 9 (current production target as of 2026-04-28)
- **Base features:** VirtFusion v1.7.3+
- **VNC console:** v6.1.0+ — POST `/servers/{id}/vnc`. VirtFusion's own OpenAPI schema documents the body as `{action: "enable"|"disable"}` (string enum) — an earlier version of this module sent `{vnc: bool}` instead, based on an in-code claim that it had been "confirmed against the official endpoint signature." That claim didn't match the vendored spec and, empirically, didn't reliably enable VNC (`enabled` never flipped true no matter how long the module polled for it) — `{vnc: bool}` was very likely a silently-ignored unrecognised field, with VirtFusion returning 200 without actually changing anything. `Module::toggleVnc()` now sends both `action` and `vnc` in the same body for safety. Response includes `data.vnc.{ip, port, password, wss.{token, url}, enabled}`. Whether the `enabled` field itself is fully reliable is still an open question — see the VNC tab notes above for how the client area handles it (explicit enable step, server-side polled/confirmed rather than trusted blindly from a single response).
- **noVNC viewer:** the wss URL (`{baseUrl}/vnc/?token=<uuid>`) is the raw WebSocket endpoint; loading it as HTTP returns 405. The HTML viewer is assembled by the panel: an HTML shell with hidden `#con` (wss URL), `#pass` (VNC password), `#server-name` inputs, plus `<script src="{baseUrl}/vnc/vnc.js">`. The module reproduces this shell server-side via `client.php?action=vncViewer` (see Security model below).
- **Resource modification:** v6.2.0+
- **Live state introspection:** `?remoteState=true` query param returns `remoteState.{state, cpu, memory.{actual,unused,available,rss}, disk.vda.{rd.bytes,wr.bytes}, agent.fsinfo[]}`. fsinfo only populated when qemu-guest-agent is running on the guest. Heavier than the bare `/servers/{id}` call (libvirt round-trip on the hypervisor).
- **Traffic history:** `/servers/{id}/traffic` returns `data.monthly[]` aggregates only — VirtFusion does NOT expose daily granularity. The `monthly[i].{rx, tx, total}` are bytes; `limit` is GB (0 = unmetered). The server fetch's `traffic.public.currentPeriod` only exposes the period window (start/end/limit), NOT the byte counter.
- **Self-service billing:** Requires self-service feature enabled in VirtFusion
- **OS icon path:** `{baseUrl}/img/logo/{icon_filename}` (public, no auth required)

## PowerDNS API Compatibility

- **API reference:** https://doc.powerdns.com/authoritative/http-api/
- **Tested against:** PowerDNS Authoritative 4.8+
- **Auth:** `X-API-Key` header (not Bearer)
- **Required endpoints:** `GET /servers/{id}`, `GET /servers/{id}/zones`, `GET /servers/{id}/zones/{zone}`, `PATCH /servers/{id}/zones/{zone}`, `PUT /servers/{id}/zones/{zone}/notify`
- **Zone ID URL encoding:** `/` in zone names (RFC 2317) must be encoded as `=2F` not `%2F` — handled by `Client::zoneIdEncode()`
- **`api-allow-from`:** must include the WHMCS host's IP (PowerDNS's own ACL)
- **Recommended zone config:** `soa_edit_api: INCREASE` for automatic serial bumping on API-driven changes

## Product Config Options

| Option | Name | Description | Default |
|--------|------|-------------|---------|
| configoption1 | Hypervisor Group ID | VirtFusion hypervisor group for server placement | 1 |
| configoption2 | Package ID | VirtFusion package defining server resources | 1 |
| configoption3 | Default IPv4 | Number of IPv4 addresses to assign (0-10) | 1 |
| configoption4 | Self-Service Mode | 0=Disabled, 1=Hourly, 2=Resource Packs, 3=Both | 0 |
| configoption5 | Auto Top-Off Threshold | Credit balance below which auto top-off triggers | 0 |
| configoption6 | Auto Top-Off Amount | Credit amount to add on auto top-off | 100 |
| configoption7 | Stock Safety Buffer (%) | Headroom reserved per resource during stock calculation (0-100). Only effective with WHMCS stock control enabled. Blank falls back to the default. | 10 |
| configoption8 | Usage Polling | What the daily UsageUpdate cron polls per server: 0=Disabled, 1=Bandwidth only, 2=Disk only, 3=Bandwidth + Disk. Blank falls back to Bandwidth only. Overridden install-wide by the `VFD_USAGE_UPDATE_MODE` constant. | 1 |

## WHMCS Compatibility

- WHMCS 8.x and 9.x supported
- **Tested against:** WHMCS 9.0.3 (current production target as of 2026-04-28); broadly compatible with 8.10 and earlier 8.x releases
- PHP 8.2+ required for WHMCS 9.x; PHP 8.0+ for WHMCS 8.x (matches the WHMCS minimums for each major)
- cURL extension required

### WHMCS 9 caveats

- Batch order acceptance terminates as soon as the order leaves Pending status. The module's `AfterModuleCreate` hook defers `localAPI('AcceptOrder')` until every VirtFusionDirect service in the order has a `mod_virtfusion_direct.server_id` row, so multi-VPS orders provision cleanly. WHMCS 8 was not affected (its loop ignored order status mid-batch).
- Email template rendering requires a properly-configured Storage backend (System Settings → Storage Settings). If the storage config has no `region` set (common with S3-compatible providers like Storj), template-based emails silently fail before SMTP is even contacted, while custom-message admin emails (e.g. cron activity reports) keep working. Setting any non-empty region value (e.g. `us-east-1`, `auto`, `US1` for Storj) restores templates.

### Module debug logging

`Log::insert()` wraps `logModuleCall()`, which only writes to `tblmodulelog` when **Module Debug Logging** is enabled (WHMCS Admin → Utilities → Logs → Module Log → Activate Module Debug Logging). When off, calls succeed silently and nothing lands in the table. Enable it before relying on the log table for diagnostics — or invoke module methods directly via `php -r` from the CLI for one-off testing.
- Redis extension optional (improves caching performance, falls back to filesystem)
- All WHMCS themes supported (Six, Twenty-One, Lagom, custom) via Bootstrap 3/4/5 dual classes
