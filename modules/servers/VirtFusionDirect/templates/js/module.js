/**
 * VirtFusion Direct Provisioning Module - Client JavaScript
 *
 * ========================================================================
 * ARCHITECTURE
 * ========================================================================
 *
 * This file is the single client-side script that powers both:
 *   - The client area (service overview panel, loaded on every service page)
 *   - The admin services tab (server info + rDNS widget)
 *
 * It uses vanilla JS + jQuery. jQuery is available because WHMCS's built-in
 * admin UI depends on it; we inherit that dependency rather than adding a
 * new one. The order form hooks (keygen.js, OS-gallery injector in hooks.php)
 * use vanilla JS only because those run on pre-auth checkout pages where
 * jQuery availability varies by theme.
 *
 * CONVENTION: every function is prefixed with "vf" to avoid collisions with
 * whatever else the page loads. Internal helpers start with "_vf".
 *
 * ========================================================================
 * SECTIONS (roughly in order below)
 * ========================================================================
 *
 *   Shared Helpers              — vfUrl, vfShowAlert
 *   Progress Indicator          — vfShowProgress / vfHideProgress
 *   Server Data Display         — vfServerData, vfServerDataAdmin
 *   Power Management            — vfPowerAction
 *   SSO Login                   — vfLoginAsServerOwner
 *   Password Reset              — vfUserPasswordReset, vfResetServerPassword
 *   Server Rebuild              — vfRebuildServer, vfLoadOsTemplates, vfRenderOsGallery
 *   Server Rename               — vfRenameServer, vfShowNameDropdown
 *   Traffic / Backups           — vfLoadTrafficStats, vfDrawTrafficChart, vfLoadBackups
 *   VNC Console                 — vfOpenVnc
 *   Self-Service Billing        — vfLoadSelfServiceUsage, vfAddCredit
 *   Reverse DNS (PowerDNS)      — vfLoadRdns, vfRenderRdnsPanel, vfUpdateRdns,
 *                                 vfAdminLoadRdns, vfAdminReconcileRdns
 *
 * ========================================================================
 * AJAX REQUEST SHAPE
 * ========================================================================
 *
 *   URL: {systemUrl}modules/servers/VirtFusionDirect/{endpoint}.php
 *          ?serviceID={id}&action={action}
 *     where endpoint is "client" (default) or "admin".
 *
 *   Method: GET for reads, POST for writes (server-side requirePost() gate
 *           enforces this for rDNS mutations; other mutations rely on $_POST
 *           being empty for GET → validation fails naturally).
 *
 *   Response:
 *     { success: true,  data: { ... } }
 *     { success: false, errors: "human message" }
 *
 * ========================================================================
 * ERROR HANDLING
 * ========================================================================
 *
 * Every AJAX call handles three outcomes:
 *   1. Network failure (.fail) → show a generic error in the panel's alert div
 *   2. Server returned success:false → show response.errors to the user
 *   3. Server returned success:true → render data into the DOM
 *
 * Error text ALWAYS comes from the server (we don't invent user-facing error
 * copy client-side). That way a server-side change to error phrasing
 * propagates everywhere without JS changes.
 *
 * ========================================================================
 * DOM UPDATE PATTERNS
 * ========================================================================
 *
 *   Read actions render into named containers with id="vf-data-*".
 *   Status badges use CSS classes "vf-badge-*" for color coding.
 *   Text content is always set via .text() not .html() to prevent XSS
 *     from whatever the API returned. Exception: panels built entirely
 *     from server-trusted structured data use .append() with new jQuery
 *     elements, not string concatenation.
 *
 * Handles client-side interactions for:
 * - Server data display
 * - Power management (boot, shutdown, restart, power off)
 * - Control panel login (SSO)
 * - Password reset
 * - Server rebuild
 * - OS template loading
 * - Traffic statistics
 * - Backup listing
 * - VNC management
 * - Server naming
 * - Reverse DNS (PowerDNS addon)
 */

// =========================================================================
// Shared Helpers
// =========================================================================

function vfUrl(systemUrl, serviceId, action, endpoint) {
    return (systemUrl || "") + "modules/servers/VirtFusionDirect/" + (endpoint || "client") + ".php?serviceID=" + encodeURIComponent(serviceId) + "&action=" + encodeURIComponent(action);
}

function vfShowAlert(alertDiv, type, message) {
    alertDiv.removeClass("alert-danger alert-success alert-warning alert");
    alertDiv.addClass("alert alert-" + type);
    alertDiv.text(message);
    alertDiv.show();
}

// -------------------------------------------------------------------------
// Display helpers — country flag emoji from ISO-2 code, relative-date string,
// and an IP-mask toggle for screenshots.
// -------------------------------------------------------------------------

// Convert a 2-letter country code ("us", "GB") into the corresponding flag
// emoji using Unicode Regional Indicator Symbols. Returns "" for invalid
// inputs so callers can safely concatenate without sanity checks.
function vfCountryFlag(code) {
    if (!code || typeof code !== "string" || code.length !== 2) return "";
    var c = code.toUpperCase();
    var a = c.charCodeAt(0), b = c.charCodeAt(1);
    if (a < 65 || a > 90 || b < 65 || b > 90) return "";
    var offset = 0x1F1E6 - 65;
    try { return String.fromCodePoint(a + offset, b + offset); }
    catch (e) { return ""; }
}

// Produce a friendly relative-time string ("3 days ago", "in 2 hours") from
// any value Date can parse (ISO 8601 from the VF API works directly).
function vfRelativeDate(input) {
    if (!input) return "";
    var t = new Date(input).getTime();
    if (isNaN(t)) return "";
    var seconds = Math.round((Date.now() - t) / 1000);
    var future = seconds < 0;
    var abs = Math.abs(seconds);
    var units = [
        { s: 60, label: "second" },
        { s: 3600, label: "minute", div: 60 },
        { s: 86400, label: "hour", div: 3600 },
        { s: 604800, label: "day", div: 86400 },
        { s: 2629800, label: "week", div: 604800 },
        { s: 31557600, label: "month", div: 2629800 },
        { s: Infinity, label: "year", div: 31557600 }
    ];
    for (var i = 0; i < units.length; i++) {
        if (abs < units[i].s) {
            var v = Math.max(1, Math.floor(units[i].div ? abs / units[i].div : abs));
            var unit = units[i].label + (v === 1 ? "" : "s");
            return future ? ("in " + v + " " + unit) : (v + " " + unit + " ago");
        }
    }
    return "";
}

// IP masking — keeps enough of the address visible to convey "same network"
// while hiding the host-identifying portion. Per IPv4: mask the last two
// octets (1.2.•••.•••). Per IPv6: keep the first two hextets and replace
// everything else with a placeholder, preserving any /CIDR suffix. Comma-
// separated lists are masked element-by-element.
//
// State persists in sessionStorage so the customer's preference survives a
// page refresh during a screenshot session.
function _vfMaskAny(s) {
    var str = String(s == null ? "" : s).trim();
    if (!str) return str;
    // IPv4 dotted-quad with optional CIDR.
    var v4 = str.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}(\/\d+)?$/);
    if (v4) return v4[1] + "." + v4[2] + ".•••.•••" + (v4[3] || "");
    // IPv6 — at least one ":" and only hex/colon/slash chars allowed (the
    // strict regex avoids masking unrelated text like "Memory: 8 GB").
    if (str.indexOf(":") !== -1 && /^[0-9a-fA-F:\/]+$/.test(str)) {
        var slash = str.indexOf("/");
        var cidr = slash !== -1 ? str.substring(slash) : "";
        var addr = slash !== -1 ? str.substring(0, slash) : str;
        var parts = addr.split(":");
        var visible = [];
        for (var i = 0; i < parts.length && visible.length < 2; i++) {
            if (parts[i] !== "") visible.push(parts[i]);
        }
        if (visible.length === 0) {
            return str.replace(/[0-9a-fA-F]/g, "•");
        }
        return visible.join(":") + ":••••::•" + cidr;
    }
    // Hostname-shaped (alphanumeric + . _ -) with at least one letter.
    // Mask each dot-separated label after its first character so the
    // structure ("a.b.c") and TLD shape ("•••.com" → "•••.•••") stays
    // hinted at without leaking the full hostname.
    if (/^[a-zA-Z0-9._-]+$/.test(str) && /[a-zA-Z]/.test(str)) {
        return str.split(".").map(function (part) {
            if (part.length <= 1) return part;
            return part[0] + part.slice(1).replace(/[a-zA-Z0-9_-]/g, "•");
        }).join(".");
    }
    // Not recognised — leave unchanged.
    return str;
}

function vfMaskString(s) {
    if (!s) return "";
    var str = String(s).trim();
    if (str.indexOf(",") !== -1) {
        return str.split(",").map(function (x) { return _vfMaskAny(x.trim()); }).join(", ");
    }
    return _vfMaskAny(str);
}

function vfApplyIpMask() {
    var masked = sessionStorage.getItem("vfIpMasked") === "1";
    var label = document.getElementById("vf-mask-ips-label");
    if (label) label.textContent = masked ? "Unmask" : "Mask Sensitive";

    // Toggle a body-level class so CSS can mask <input> fields (text-security
    // on input.vf-sensitive). Text content (IPs in cells) is masked below
    // via attribute swap because text-security doesn't apply to non-input
    // elements without breaking layout/selection.
    document.body.classList.toggle("vf-mask-active", masked);

    // .vf-ip / .vf-ip-address: IP-bearing text cells.
    // .vf-sensitive (non-input): hostname/name text cells.
    // Inputs marked .vf-sensitive are masked by CSS text-security and
    // skipped here so we don't replace the editable value.
    var nodes = document.querySelectorAll(".vf-ip, .vf-ip-address, .vf-sensitive");
    nodes.forEach(function (el) {
        if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") return;
        var orig = el.getAttribute("data-vf-ip-original");
        if (masked) {
            // Cache original text on first mask (or refresh if upstream
            // re-rendered the cell with new content while masked).
            if (orig === null || (orig !== el.textContent && el.textContent.indexOf("•") === -1)) {
                orig = el.textContent;
                el.setAttribute("data-vf-ip-original", orig);
            }
            if (orig) el.textContent = vfMaskString(orig);
        } else if (orig !== null) {
            el.textContent = orig;
            el.removeAttribute("data-vf-ip-original");
        }
    });
}

function vfToggleIpMask() {
    var masked = sessionStorage.getItem("vfIpMasked") === "1";
    sessionStorage.setItem("vfIpMasked", masked ? "0" : "1");
    vfApplyIpMask();
}

// =========================================================================
// Progress Indicator
// =========================================================================

var _vfProgressTimer = null;

function vfShowProgress(label) {
    var startTime = Date.now();
    $("#vf-action-progress-text").text(label);
    $("#vf-action-progress-timer").text("0s");
    $("#vf-action-progress").show();

    _vfProgressTimer = setInterval(function () {
        var elapsed = Math.floor((Date.now() - startTime) / 1000);
        $("#vf-action-progress-timer").text(elapsed + "s");
    }, 1000);
}

function vfHideProgress() {
    if (_vfProgressTimer) {
        clearInterval(_vfProgressTimer);
        _vfProgressTimer = null;
    }
    $("#vf-action-progress").hide();
}

// Power state (Running/Powered Off/Paused/...) belongs on remoteState's
// libvirt domstate string (data.live.state) — see vfApplyStatusBadge. This
// maps every domstate value 'virsh domstate' can report to a label + badge
// color; unrecognised values fall back to a titlecased echo of the raw
// string so a future libvirt state doesn't just disappear from the UI.
function _vfPowerStateLabel(liveState) {
    switch (liveState) {
        case "running":
        case "idle":
        case "blocked":
            return { label: "Running", cls: "vf-badge-active" };
        case "shut off":
            return { label: "Powered Off", cls: "vf-badge-off" };
        case "paused":
        case "pmsuspended":
            return { label: "Paused", cls: "vf-badge-awaiting" };
        case "in shutdown":
            return { label: "Shutting Down", cls: "vf-badge-awaiting" };
        case "crashed":
            return { label: "Crashed", cls: "vf-badge-suspended" };
        default:
            return { label: liveState.charAt(0).toUpperCase() + liveState.slice(1), cls: "vf-badge-awaiting" };
    }
}

// data.status is VirtFusion's BUILD-lifecycle field (queued/allocated/
// complete/failed/...), not a power state — see the comment on ServerResource
// ::process()'s 'status' key. Once the build is complete, the real power
// state comes from data.live.state (remoteState/libvirt domstate, already
// fetched on every serverData call — see Module::fetchServerData).
function vfApplyStatusBadge(data) {
    var badge = $("#vf-status-badge");
    badge.removeClass("vf-badge-active vf-badge-suspended vf-badge-awaiting vf-badge-info vf-badge-off");

    var buildState = (data.status || "unknown").toLowerCase();
    var liveState = data.live && data.live.state ? String(data.live.state).toLowerCase() : null;

    if (data.buildFailed || buildState === "failed") {
        badge.text("Build Failed").addClass("vf-badge-suspended");
        return;
    }
    if (buildState === "suspended") {
        badge.text("Suspended").addClass("vf-badge-suspended");
        return;
    }
    // "allocated" + no built timestamp = the hypervisor slot exists but no
    // OS install was ever requested (e.g. checkout didn't collect one).
    // Distinct from "Provisioning" below: this one is waiting on the
    // CUSTOMER (pick an OS in the Power & Rebuild tab), not on VirtFusion.
    if (buildState === "allocated" && !data.builtAt) {
        badge.text("Needs Setup").addClass("vf-badge-info");
        return;
    }
    if (buildState !== "complete" && buildState !== "unknown") {
        badge.text("Provisioning").addClass("vf-badge-info");
        return;
    }
    if (liveState) {
        var ps = _vfPowerStateLabel(liveState);
        badge.text(ps.label).addClass(ps.cls);
        return;
    }
    // Built, but this call's remoteState introspection came back empty
    // (transient) — say "Active" rather than guessing a power state.
    badge.text("Active").addClass("vf-badge-active");
}

// Centralises every "this server isn't fully actionable yet" UI state: the
// Overview-tab notices, the Power & Rebuild-tab notice, the Rebuild panel's
// framing, and disabling buttons so a customer can't trigger an action
// that'll just 409 server-side (requireProvisionedService() is still the
// authoritative gate — this is UX, not the security boundary).
//
// KEY IDEA: a server that was allocated but never built (needsSetup) or
// whose only build attempt failed has nothing to lose — so instead of
// dead-ending the customer into "go use the VirtFusion panel," the Rebuild
// panel is left ENABLED and relabelled "Set Up Your Server" for these two
// cases. Both hit the exact same POST /servers/{id}/build endpoint checkout
// would have used (Module::rebuildServer() == ConfigureService::
// initServerBuild()'s underlying call) — this is a UI framing change, not a
// new capability.
// Mirrors the Rebuild panel's current framing so vfRebuildServer() (defined
// further down, called on button click) can skip the destructive
// confirmation dialog when there's nothing yet to destroy. Set at the end of
// vfApplyProvisioningState() on every serverData load.
var vfServerNeverBuilt = false;

function vfApplyProvisioningState(state) {
    var notProvisioned = state.provisioned === false;
    var failed = !notProvisioned && (!!state.buildFailed || state.buildState === "failed");
    var needsSetup = !notProvisioned && !failed && state.buildState === "allocated" && !state.builtAt;
    var building = !notProvisioned && !failed && !needsSetup && state.buildState && state.buildState !== "complete" && state.buildState !== "unknown";
    var neverBuilt = !notProvisioned && !state.builtAt;

    $("#vf-provisioning-notice").toggle(notProvisioned);
    $("#vf-needs-setup-notice").toggle(needsSetup);
    $("#vf-build-failed-notice").toggle(failed);
    $("#vf-building-notice").toggle(building);
    if (building) {
        $("#vf-building-state").text(" (" + state.buildState + ")");
    }

    var powerNotice = $("#vf-power-disabled-notice");
    if (notProvisioned) {
        powerNotice.text("Your server is still being set up — power and rebuild actions will be available once it's ready.").show();
    } else if (needsSetup) {
        powerNotice.text("Choose an operating system below to finish setting up your server. Power actions will be available once it's installed.").show();
    } else if (failed) {
        powerNotice.text(state.builtAt
            ? "Server build failed — you can try rebuilding below, or contact support if this keeps happening."
            : "Server setup failed — you can try installing an operating system again below, or contact support if this keeps happening.").show();
    } else if (building) {
        powerNotice.text("Your server is still being built (" + state.buildState + ") — power and rebuild actions will be available once the build completes.").show();
    } else {
        powerNotice.hide();
    }

    // Rebuild panel framing — purely cosmetic (title/warning/button label/
    // color), driven by whether the server has EVER been built, not by the
    // current transient state. A build in progress still shows this framing
    // underneath its disabled button rather than flashing between labels.
    $("#vf-rebuild-title").text(neverBuilt ? "Set Up Your Server" : "Rebuild Server");
    $("#vf-rebuild-intro").toggle(neverBuilt);
    $("#vf-rebuild-warning").toggle(!neverBuilt);
    $("#vf-rebuild-btn-label").text(neverBuilt ? "Install Operating System" : "Rebuild Server");
    $("#vf-rebuild-button").toggleClass("btn-danger", !neverBuilt).toggleClass("btn-primary", neverBuilt);
    vfServerNeverBuilt = neverBuilt;

    // Collapsed-by-default trigger vs. the full form — see vfShowRebuildForm/
    // vfHideRebuildForm. Runs once (vfServerData only loads once per page
    // view), so this never fights a customer who's already manually expanded
    // the form for a genuine rebuild.
    $("#vf-rebuild-trigger-row").toggle(!neverBuilt);
    $("#vf-rebuild-form").toggle(neverBuilt);

    // Hostname field: VirtFusion's /build endpoint 422s (with an unhelpful
    // empty errors[] body) on a server that has no hostname yet and none is
    // supplied — see the "Hostname gotcha" note in CLAUDE.md. Making this an
    // explicit, always-populated field (rather than trying to infer
    // never-built-ness server-side) sidesteps that entirely: a suggested
    // value is pre-filled for first installs, the current one for rebuilds,
    // and vfRebuildServer() below refuses to submit without one either way.
    var hostnameInput = $("#vf-rebuild-hostname");
    var hostnameHint = $("#vf-rebuild-hostname-hint");
    if (neverBuilt) {
        if (!hostnameInput.val()) {
            hostnameInput.val("vps-" + Math.random().toString(16).slice(2, 10));
        }
        hostnameHint.text("Suggested — feel free to change it.");
    } else if (state.hostname && state.hostname !== "-") {
        hostnameInput.val(state.hostname);
        hostnameHint.text("Changing this will rename the server as part of the rebuild.");
    }

    $("#vf-power-boot, #vf-power-restart, #vf-power-shutdown, #vf-power-poweroff").prop("disabled", notProvisioned || building || failed || needsSetup);
    // Rebuild/Setup stays enabled through needsSetup and failed — that's the
    // self-service recovery path. Only a genuinely in-progress build (or no
    // VF server at all yet) blocks it.
    $("#vf-rebuild-button").prop("disabled", notProvisioned || building);
}

function vfServerData(serviceId, systemUrl) {
    $("#vf-server-info-error").hide();
    $.ajax({
        type: "GET",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "serverData")
    }).done(function (response) {
        if (response.success) {
            var data = response.data;

            if (data.provisioned === false) {
                vfApplyProvisioningState({ provisioned: false });
                $("#vf-status-badge").removeClass("vf-badge-active vf-badge-suspended vf-badge-awaiting vf-badge-off").addClass("vf-badge-info").text("Setting Up");
                $("#vf-server-info-error").hide();
                $("#vf-server-info").hide();
                return;
            }
            vfApplyProvisioningState({ provisioned: true, buildState: (data.status || "unknown").toLowerCase(), buildFailed: !!data.buildFailed, builtAt: data.builtAt || null, hostname: data.hostname || null });

            $("#vf-rename-input").val(data.name);
            $("#vf-rename-display").text(data.name && data.name !== "-" ? data.name : "");
            vfSetRenameEditing(false);
            $("#vf-data-server-hostname").text(data.hostname);
            // Memory/CPU/Storage/Traffic are populated below into the
            // Resources panel (#vf-res-*) only — the Server Overview grid
            // above used to duplicate the exact same four numbers as plain
            // text with no progress bars, which was pure redundancy, not a
            // second useful view.
            var pn = data.primaryNetwork || {};
            // IPv4/IPv6 cells render as a stack of "address [copy]" rows so
            // the customer can copy each address individually. The standalone
            // Network panel was removed because it duplicated this; the
            // copy-button utility moved here. Falls back to "-" when empty.
            vfRenderIpCells("#vf-data-server-ipv4", pn.ipv4Unformatted || []);
            var ipv6HasAddresses = vfRenderIpCells("#vf-data-server-ipv6", pn.ipv6Unformatted || []);
            // Same "maybe available, contact support" vs. "not assigned"
            // distinction the Network tab uses (see vfRenderNetworkInfo) —
            // a bare "-" here didn't tell the customer anything actionable.
            if (!ipv6HasAddresses) {
                $("#vf-data-server-ipv6").empty();
                var ipv6BlocksExist = !!(data.networkDetail && data.networkDetail.ipv6BlocksExist);
                $("#vf-data-server-ipv6-empty").show().text(ipv6BlocksExist
                    ? "IPv6 may be available — contact support to request a subnet."
                    : "No IPv6 assigned to this server.");
            } else {
                $("#vf-data-server-ipv6-empty").hide();
            }

            // -- Network tab detail panel ------------------------------
            vfRenderNetworkInfo(data.networkDetail);

            // -- Top meta bar (location, OS, lifetime) -----------------
            $("#vf-overview-meta").show();
            if (data.location && data.location !== "-") {
                var flag = vfCountryFlag(data.locationIcon);
                $("#vf-data-location").show().html("")
                    .append(flag ? document.createTextNode(flag + " ") : "")
                    .append(document.createTextNode(data.location));
            }
            // Remember the OS label so the password-reset flow can target the
            // right guest account (root on Linux, Administrator on Windows).
            window.vfCurrentOsLabel = data.osPretty || data.osName || "";
            if (data.osName && data.osName !== "-") {
                var osChip = $("#vf-data-os").show().empty();
                // Prefer the qemu-agent's pretty name (more accurate point-in-time)
                // and fall back to the template name otherwise.
                var primaryLabel = data.osPretty || data.osName;
                osChip.text(primaryLabel);
                if (data.osKernel) {
                    osChip.attr("title", "Kernel: " + data.osKernel);
                }
            }
            if (data.createdAt) {
                $("#vf-data-created").show().text("Created " + vfRelativeDate(data.createdAt))
                    .attr("title", new Date(data.createdAt).toLocaleString());
            }

            // -- Hypervisor maintenance banner -------------------------
            if (data.hypervisorMaintenance) {
                $("#vf-maintenance-banner").show();
            } else {
                $("#vf-maintenance-banner").hide();
            }

            // -- Live Stats panel + Filesystem rows --------------------
            // Both are derived from the same remoteState/agent payload, so
            // we render them together. live.* fields are null when the
            // upstream call didn't include remoteState — defensive guards
            // hide each section independently in that case.
            vfRenderLiveStats(data.live, data.cpuRaw);
            vfRenderFilesystems(data.live ? data.live.filesystems : []);

            // Kick off the 30s auto-refresh now that we have valid args.
            // Subsequent vfServerData calls will reuse the same timer
            // (vfStartLiveStatsRefresh clears + re-schedules each time).
            if (typeof window.vfStartLiveStatsRefresh === "function") {
                window.vfStartLiveStatsRefresh(serviceId, systemUrl);
            }

            // Apply current mask state to the IPs we just rendered (and
            // any other .vf-ip elements already on the page).
            vfApplyIpMask();

            // Update status badge
            vfApplyStatusBadge(data);

            // Gate Open Console (header + VNC tab) on confirmed enabled
            // state, and sync the VNC tab's badge/panels — see
            // vfApplyVncState for the full enable/disable flow.
            vfApplyVncState(data.vncEnabled);

            // Populate resources panel
            var d = response.data;
            $("#vf-res-memory").text(d.memory || "-");
            $("#vf-res-cpu").text(d.cpu || "-");
            $("#vf-res-storage").text(d.storage || "-");

            var trafficUsed = d.trafficUsedRaw || 0;
            // Allowance plus any bandwidth bought for this month (traffic blocks).
            var trafficTotal = (d.trafficRaw || 0) > 0 ? (d.trafficRaw || 0) + (d.trafficBlocksRaw || 0) : 0;
            if (window.vfCtx) {
                vfApplyTrafficNotice(trafficUsed, trafficTotal, window.vfCtx.serviceId, window.vfCtx.systemUrl);
                if (!window.vfDisksLoaded) { window.vfDisksLoaded = true; vfLoadDisks(window.vfCtx.serviceId, window.vfCtx.systemUrl); vfLoadUpgrade(window.vfCtx.serviceId, window.vfCtx.systemUrl); }
            }
            if (trafficTotal > 0) {
                $("#vf-res-traffic").text(trafficUsed + " / " + trafficTotal + " GB");
                var pct = Math.min(100, Math.round((trafficUsed / trafficTotal) * 100));
                $("#vf-res-traffic-bar").css("width", pct + "%").removeClass("bg-danger bg-warning");
                if (pct > 90) {
                    $("#vf-res-traffic-bar").addClass("bg-danger");
                } else if (pct > 70) {
                    $("#vf-res-traffic-bar").addClass("bg-warning");
                }
            } else {
                $("#vf-res-traffic").text(d.traffic || "Unmetered");
                $("#vf-res-traffic-bar").css("width", "0%");
            }

            $("#vf-resources-panel").show();

            // Re-apply mask state to the IP cells we just (re)rendered.
            vfApplyIpMask();

            $("#vf-server-info").show();
        } else {
            $("#vf-server-info-error").show();
            $("#vf-server-info").hide();
        }
    }).fail(function () {
        $("#vf-server-info-error").show();
    }).always(function () {
        $("#vf-server-info-loader-container").hide();
    });
}

function vfServerDataAdmin(serviceId, systemUrl) {
    $("#vf-loader").show();
    $("#vf-server-info").hide();
    $("#vf-server-info-error").hide();
    $.ajax({
        type: "GET",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "serverData", "admin")
    }).done(function (response) {
        if (response.success) {
            $("#vf-data-server-name").text(response.data.name);
            $("#vf-data-server-hostname").text(response.data.hostname);
            $("#vf-data-server-memory").text(response.data.memory);
            $("#vf-data-server-traffic").text(response.data.traffic);
            $("#vf-data-server-storage").text(response.data.storage);
            $("#vf-data-server-cpu").text(response.data.cpu);
            var pnAdmin = response.data.primaryNetwork || {};
            $("#vf-data-server-ipv4").text(pnAdmin.ipv4 || "-");
            $("#vf-data-server-ipv6").text(pnAdmin.ipv6 || "-");
            $("#vf-server-info").show();
        } else {
            $("#vf-server-info-error").show();
            $("#vf-server-info-error-message").text("Unable to retrieve server information.");
            $("#vf-server-info").hide();
        }
    }).fail(function () {
        $("#vf-server-info-error").show();
    }).always(function () {
        $("#vf-loader").hide();
    });
}

function vfUserPasswordReset(serviceId, systemUrl) {
    $("#vf-password-reset-button-spinner").show();
    $("#vf-password-reset-error").hide();
    $("#vf-password-reset-success").hide();
    $.ajax({
        type: "POST",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "resetPassword")
    }).done(function (response) {
        if (response.success) {
            $("#vf-password-reset-success").show();
            $("#vf-data-user-email").text(response.data.email);
            $("#vf-data-user-password").text(response.data.password);
        } else {
            $("#vf-password-reset-error").show();
        }
    }).fail(function () {
        $("#vf-password-reset-error").show();
    }).always(function () {
        $("#vf-password-reset-button-spinner").hide();
    });
}

function vfLoginAsServerOwner(serviceId, systemUrl, newWindow) {
    newWindow = newWindow !== false;
    vfLoginError(false);
    $("#vf-login-button").prop("disabled", true);
    $("#vf-login-button-spinner").show();
    $.ajax({
        type: "GET",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "loginAsServerOwner")
    }).done(function (response) {
        if (response.success && response.token_url) {
            if (newWindow) {
                window.open(response.token_url);
            } else {
                window.location.href = response.token_url;
            }
        } else {
            vfLoginError(true);
        }
    }).fail(function () {
        vfLoginError(true);
    }).always(function () {
        $("#vf-login-button-spinner").hide();
        $("#vf-login-button").prop("disabled", false);
    });
}

function vfLoginError(show, message) {
    message = message || "Unable to open the control panel. Please try again later.";
    if (show) {
        $("#vf-login-error").text(message);
        $("#vf-login-error").show();
    } else {
        $("#vf-login-error").hide();
    }
}

function vfPowerAction(serviceId, systemUrl, action) {
    var btn = $("#vf-power-" + action);
    var spinner = btn.find(".vf-btn-spinner");
    var alertDiv = $("#vf-power-alert");

    // Disable all power buttons during action
    $(".vf-btn-power").prop("disabled", true);
    spinner.show();
    alertDiv.hide();

    var actionLabels = {
        boot: "Starting",
        shutdown: "Shutting down",
        restart: "Restarting",
        poweroff: "Forcing off"
    };

    $.ajax({
        type: "POST",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "powerAction"),
        data: { powerAction: action }
    }).done(function (response) {
        if (response.success) {
            vfShowAlert(alertDiv, "success",response.data.message || (actionLabels[action] + " server..."));
        } else {
            vfShowAlert(alertDiv, "danger","Power action failed. Please try again.");
        }
        alertDiv.show();
    }).fail(function (xhr) {
        // 423: the panel's own reason (suspended, tasks queued) is more useful than a generic error.
        var reason = xhr && xhr.status === 423 && xhr.responseJSON && xhr.responseJSON.errors;
        vfShowAlert(alertDiv, reason ? "warning" : "danger", reason || "An error occurred. Please try again.");
    }).always(function () {
        spinner.hide();
        // Cooldown: keep buttons disabled for 3 seconds
        setTimeout(function () {
            $(".vf-btn-power").prop("disabled", false);
        }, 3000);
    });
}

var vfOsBrandColors = {
    "ubuntu": "#E95420", "debian": "#A81D33", "rocky": "#10B981", "centos": "#932279",
    "almalinux": "#0F4266", "alma": "#0F4266", "windows": "#0078D4", "fedora": "#51A2DA",
    "arch": "#1793D1", "opensuse": "#73BA25", "suse": "#73BA25", "freebsd": "#AB2B28",
    "oracle": "#F80000", "rhel": "#EE0000", "red hat": "#EE0000", "cloudlinux": "#0095D9",
    "gentoo": "#54487A", "slackware": "#000", "nixos": "#7EBAE4", "alpine": "#0D597F"
};

function vfGetBrandColor(name) {
    var lower = (name || "").toLowerCase();
    for (var key in vfOsBrandColors) {
        if (lower.indexOf(key) !== -1) return vfOsBrandColors[key];
    }
    return "#6c757d";
}

// Renders the client-area Rebuild panel's OS picker as ONE card per OS
// family (VirtFusion category — Debian, Ubuntu, AlmaLinux, ...) rather than
// one card per individual version. Each card embeds a version <select> for
// that family instead of repeating the family name/icon on every version's
// own card — cuts a 24-card grid (4 Debian cards, 6 AlmaLinux cards, etc.)
// down to one card per family (~8-10 cards), each pre-selected to its
// newest non-EOL version by default. The separate checkout-page gallery
// injected by hooks.php's ClientAreaFooterOutput has its own independent
// vanilla-JS implementation (still the older one-card-per-version layout)
// and isn't touched by this function.
function vfRenderOsGallery(container, data, hiddenInput) {
    var $container = $(container);
    $container.empty();

    if (!data || !data.categories || data.categories.length === 0) {
        $container.append($('<p class="text-muted"></p>').text("No templates available"));
        $container.show();
        return;
    }

    var baseUrl = data.baseUrl || "";
    var grid = $('<div class="vf-os-grid"></div>');

    $.each(data.categories, function (ci, category) {
        var brandColor = vfGetBrandColor(category.name);
        var templates = category.templates || [];
        if (!templates.length) return;

        // Default pick: newest non-EOL version (templates arrive oldest→
        // newest per VirtFusion's own ordering), falling back to the newest
        // version overall if every version in this family is EOL.
        var defaultTpl = null;
        for (var di = templates.length - 1; di >= 0; di--) {
            if (!templates[di].eol) { defaultTpl = templates[di]; break; }
        }
        if (!defaultTpl) defaultTpl = templates[templates.length - 1];

        var searchTerms = [category.name];

        var card = $('<div class="vf-os-card"></div>').attr("data-category", ci);

        var iconDiv = $('<div class="vf-os-icon"></div>');
        if (category.icon && baseUrl) {
            var catImg = $('<img alt="">').attr("src", baseUrl + "/img/logo/" + encodeURIComponent(category.icon));
            catImg.on("error", function () {
                $(this).parent().css("background", brandColor);
                $(this).replaceWith($('<span></span>').text((category.name || "?")[0].toUpperCase()));
            });
            iconDiv.append(catImg);
        } else {
            iconDiv.css("background", brandColor);
            iconDiv.append($('<span></span>').text((category.name || "?")[0].toUpperCase()));
        }
        card.append(iconDiv);
        card.append($('<div class="vf-os-label"></div>').text(category.name));

        var eolBadge = $('<span class="vf-os-eol-badge" style="display:none;"></span>').text("EOL");

        var versionEl;
        if (templates.length > 1) {
            versionEl = $('<select class="vf-os-version-select form-control form-control-sm"></select>');
            $.each(templates, function (ti, tpl) {
                var versionVariant = ((tpl.version || "") + (tpl.variant ? " " + tpl.variant : "")).trim();
                var optLabel = tpl.name && tpl.name !== category.name
                    ? (tpl.name + (versionVariant ? " " + versionVariant : ""))
                    : (versionVariant || tpl.name);
                versionEl.append($('<option></option>').val(tpl.id).text(optLabel + (tpl.eol ? " (EOL)" : "")));
                searchTerms.push(tpl.name, tpl.version, tpl.variant);
            });
            versionEl.val(defaultTpl.id);
            // Prevent the select's own click (to open the dropdown) from
            // being swallowed oddly by the card's click handler below —
            // both end up calling selectFamily with the select's current
            // value either way, so this is just about not fighting the
            // browser's native open/close on the first click.
            versionEl.on("click", function (e) { e.stopPropagation(); });
            versionEl.on("change", selectFamily);
        } else {
            // Singleton family (or a lone member of the merged "Other"
            // bucket) — a one-option dropdown would be pointless UI.
            var versionVariant = ((defaultTpl.version || "") + (defaultTpl.variant ? " " + defaultTpl.variant : "")).trim();
            versionEl = $('<div class="vf-os-version"></div>').text(versionVariant || defaultTpl.name);
            searchTerms.push(defaultTpl.name, defaultTpl.version, defaultTpl.variant);
        }
        card.append(versionEl).append(eolBadge);
        card.attr("data-search", searchTerms.join(" ").toLowerCase());

        function selectFamily() {
            var selectedId = templates.length > 1 ? versionEl.val() : String(defaultTpl.id);
            var tpl = null;
            for (var fi = 0; fi < templates.length; fi++) {
                if (String(templates[fi].id) === String(selectedId)) { tpl = templates[fi]; break; }
            }
            if (!tpl) return;

            $container.find(".vf-os-card").removeClass("vf-os-card-selected");
            card.addClass("vf-os-card-selected");
            eolBadge.toggle(!!tpl.eol);
            $(hiddenInput).val(tpl.id);

            var label = (tpl.name || category.name) + (tpl.version ? " " + tpl.version : "") + (tpl.variant ? " " + tpl.variant : "");
            var details = $("#vf-os-details");
            details.empty();
            details.append($('<strong></strong>').text(label));
            if (tpl.description) {
                details.append($('<p class="mb-0 mt-1 text-muted"></p>').text(tpl.description));
            }
            details.show();
        }

        card.on("click", function (e) {
            if (e.target === versionEl.get(0)) return; // change handler already covers this
            selectFamily();
        });

        grid.append(card);
    });

    $container.append(grid);
    $container.append($('<p id="vf-os-empty" class="text-muted vf-small mb-0" style="display:none;"></p>').text("No templates match your search."));
    $container.show();
}

// Free-text filter over the family cards' combined search string (family
// name + every version's name/version/variant) — called on every #vf-os-
// search keyup.
function vfApplyOsFilters($container) {
    var query = ($("#vf-os-search").val() || "").toLowerCase();
    var visibleCount = 0;
    $container.find(".vf-os-card").each(function () {
        var $card = $(this);
        var show = !query || ($card.attr("data-search") || "").indexOf(query) !== -1;
        $card.toggle(show);
        if (show) visibleCount++;
    });
    $container.find("#vf-os-empty").toggle(visibleCount === 0);
}

function vfLoadOsTemplates(serviceId, systemUrl) {
    $.ajax({
        type: "GET",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "osTemplates")
    }).done(function (response) {
        $("#vf-os-gallery-loader").hide();
        if (response.success && response.data) {
            vfRenderOsGallery("#vf-os-gallery", response.data, "#vf-rebuild-os");

            // Bind search after gallery is rendered — combines with whichever
            // filter chip is active (see vfApplyOsFilters).
            $("#vf-os-search").on("keyup", function () {
                vfApplyOsFilters($("#vf-os-gallery"));
            });
        } else {
            $("#vf-os-gallery").append($('<p class="text-muted"></p>').text("No templates available")).show();
        }
    }).fail(function () {
        $("#vf-os-gallery-loader").hide();
        $("#vf-os-gallery").append($('<p class="text-danger"></p>').text("Error loading templates")).show();
    });
}

// In-page confirmation modal (replaces native confirm()). All caller-supplied
// strings — title, message, and BOTH button labels — are escaped via jQuery
// .text() before being inserted as HTML, so there is no injection surface even
// if a caller ever passes dynamic text. options.onOk runs only on confirm.
function vfConfirm(options) {
    options = options || {};
    var id = "vf-confirm-modal-" + Date.now();
    var dangerClass = options.danger ? "vf-confirm-btn-danger" : "vf-confirm-btn-primary";
    var esc = function (s) { return $("<span>").text(s == null ? "" : String(s)).html(); };
    var html = '<div class="vf-confirm-backdrop" id="' + id + '">' +
        '<div class="vf-confirm-dialog" role="dialog" aria-modal="true">' +
            '<div class="vf-confirm-icon ' + (options.danger ? "vf-confirm-icon-danger" : "") + '">' +
                '<svg width="22" height="22" viewBox="0 0 24 24" fill="none">' +
                    '<path d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"' +
                    ' stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
                "</svg>" +
            "</div>" +
            '<div class="vf-confirm-body">' +
                '<div class="vf-confirm-title">' + esc(options.title || "Are you sure?") + "</div>" +
                '<div class="vf-confirm-msg">' + esc(options.message || "") + "</div>" +
            "</div>" +
            '<div class="vf-confirm-actions">' +
                '<button class="vf-confirm-btn vf-confirm-btn-cancel" id="' + id + '-cancel">' + esc(options.cancel || "Cancel") + "</button>" +
                '<button class="vf-confirm-btn ' + dangerClass + '" id="' + id + '-ok">' + esc(options.ok || "Confirm") + "</button>" +
            "</div>" +
        "</div>" +
    "</div>";
    var $modal = $(html);
    $("body").append($modal);
    requestAnimationFrame(function () { $modal.addClass("vf-confirm-visible"); });
    function close() { $modal.removeClass("vf-confirm-visible"); setTimeout(function () { $modal.remove(); }, 200); }
    $("#" + id + "-cancel").on("click", function () { close(); });
    $("#" + id + "-ok").on("click", function () { close(); if (typeof options.onOk === "function") { options.onOk(); } });
    $modal.on("click", function (e) { if ($(e.target).is($modal)) { close(); } });
    setTimeout(function () { $("#" + id + "-ok").focus(); }, 50);
}

// Populate the rebuild panel's SSH-key dropdown with the customer's existing
// VirtFusion keys (read-only client.php?action=sshKeys). Names are inserted via
// .text() so a malicious key name can never inject markup.
function vfLoadRebuildSshKeys(serviceId, systemUrl) {
    var $sel = $("#vf-rebuild-ssh");
    if (!$sel.length) { return; }
    $.ajax({
        type: "GET",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "sshKeys")
    }).done(function (response) {
        if (response && response.success && Array.isArray(response.data)) {
            // Re-callable: drop any previously-appended key options (keep the
            // "No SSH key" placeholder, value="") before repopulating, so a
            // second call — e.g. after adding/removing a key in the Manage
            // tab — doesn't accumulate duplicate <option> entries.
            $sel.find("option[value!='']").remove();
            response.data.forEach(function (k) {
                if (!k || !k.id) { return; }
                $sel.append($("<option>").val(k.id).text(k.name || ("Key #" + k.id)));
            });
        }
    });
}

// =============================================================
// SSH Keys — Manage tab (list / add / delete)
// =============================================================
//
// Account-level, not server-level: these keys aren't injected into any
// currently-running server, they're just what's offered as options the next
// time this customer rebuilds (see vfLoadRebuildSshKeys above, which this
// re-calls after every add/delete so the two panels never go stale relative
// to each other).

function vfLoadSshKeysManage(serviceId, systemUrl) {
    var loader = $("#vf-sshkeys-loader");
    var list = $("#vf-sshkeys-list");
    loader.show();
    list.empty();
    $.ajax({
        type: "GET",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "sshKeys")
    }).done(function (response) {
        if (response && response.success && Array.isArray(response.data)) {
            vfRenderSshKeysManage(serviceId, systemUrl, response.data);
        } else {
            list.html('<div class="text-muted vf-small">Unable to load SSH keys.</div>');
        }
    }).fail(function () {
        list.html('<div class="text-muted vf-small">Unable to load SSH keys.</div>');
    }).always(function () {
        loader.hide();
    });
}

// Card gallery matching the OS-family picker's visual language (see
// vfRenderOsGallery) — icon + label per card, with a small corner
// icon-button to remove instead of a text "Remove" button in a row.
function vfRenderSshKeysManage(serviceId, systemUrl, keys) {
    var list = $("#vf-sshkeys-list");
    list.empty();
    if (!keys.length) {
        list.html('<div class="text-muted vf-small">No SSH keys yet.</div>');
        return;
    }
    var grid = $('<div class="vf-sshkey-grid"></div>');
    keys.forEach(function (k) {
        if (!k || !k.id) { return; }
        var name = k.name || ("Key #" + k.id);
        var card = $('<div class="vf-sshkey-card"></div>');

        var removeBtn = $('<button type="button" class="vf-sshkey-remove" title="Remove key" aria-label="Remove key">&times;</button>');
        removeBtn.on("click", function (e) {
            e.stopPropagation();
            vfDeleteSshKey(serviceId, systemUrl, k.id, name, card);
        });

        var icon = $('<div class="vf-sshkey-icon"></div>').html(
            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'
            + '<circle cx="8" cy="15" r="4"></circle><path d="M10.8 12.2 19 4l2 2-1.5 1.5L21 9l-2 2-1.5-1.5L16 11l-3.2 3.2"></path>'
            + '</svg>'
        );

        card.append(removeBtn).append(icon).append($('<div class="vf-sshkey-name"></div>').text(name));
        grid.append(card);
    });
    list.append(grid);
}

function vfDeleteSshKey(serviceId, systemUrl, keyId, keyName, rowEl) {
    vfConfirm({
        danger: true,
        title: "Remove SSH key?",
        message: 'Remove "' + keyName + '"? It will no longer be offered as an option on future server rebuilds.',
        ok: "Remove",
        onOk: function () {
            $.ajax({
                type: "POST",
                dataType: "json",
                url: vfUrl(systemUrl, serviceId, "sshKeyDelete"),
                data: { keyId: keyId }
            }).done(function (resp) {
                if (resp && resp.success) {
                    rowEl.remove();
                    if ($("#vf-sshkeys-list .vf-sshkey-card").length === 0) {
                        $("#vf-sshkeys-list").html('<div class="text-muted vf-small">No SSH keys yet.</div>');
                    }
                    vfLoadRebuildSshKeys(serviceId, systemUrl);
                } else {
                    vfShowAlert($("#vf-sshkeys-alert"), "danger", (resp && resp.errors) || "Failed to remove key");
                }
            }).fail(function () {
                vfShowAlert($("#vf-sshkeys-alert"), "danger", "Failed to remove key");
            });
        }
    });
}

function vfAddSshKey(serviceId, systemUrl) {
    var nameInput = $("#vf-sshkey-name");
    var keyInput = $("#vf-sshkey-paste");
    var btn = $("#vf-sshkey-add-btn");
    var spinner = $("#vf-sshkey-add-spinner");
    var alertDiv = $("#vf-sshkeys-alert");
    var publicKey = (keyInput.val() || "").trim();

    alertDiv.hide();

    if (!publicKey) {
        vfShowAlert(alertDiv, "danger", "Paste a public key first.");
        return;
    }

    btn.prop("disabled", true);
    spinner.show();

    $.ajax({
        type: "POST",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "sshKeyAdd"),
        data: { name: nameInput.val() || "", publicKey: publicKey }
    }).done(function (resp) {
        if (resp && resp.success) {
            nameInput.val("");
            keyInput.val("");
            vfLoadSshKeysManage(serviceId, systemUrl);
            vfLoadRebuildSshKeys(serviceId, systemUrl);
        } else {
            vfShowAlert(alertDiv, "danger", (resp && resp.errors) || "Failed to add key.");
        }
    }).fail(function () {
        vfShowAlert(alertDiv, "danger", "Failed to add key.");
    }).always(function () {
        btn.prop("disabled", false);
        spinner.hide();
    });
}

// RFC 1123-ish hostname: one or more dot-separated labels, each 1-63 chars,
// alphanumeric with internal hyphens only (no leading/trailing hyphen per
// label). Deliberately doesn't require a dot — a bare single-label hostname
// (no domain suffix) is valid too.
var VF_HOSTNAME_RE = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

// Progressive disclosure for a genuine (destructive) rebuild — see the
// vf-rebuild-trigger-row/vf-rebuild-form toggle in vfApplyProvisioningState
// for why this defaults to collapsed only when the server has already been
// built. OS templates/SSH keys still load immediately regardless of
// collapse state (the inline <script> call is unconditional) — cached
// server-side for 10 min, so the cost of an unused fetch is low, and it
// keeps this toggle a pure visibility concern with no data-loading logic to
// get wrong.
function vfShowRebuildForm() {
    $("#vf-rebuild-trigger-row").hide();
    $("#vf-rebuild-form").show();
}
function vfHideRebuildForm() {
    $("#vf-rebuild-form").hide();
    $("#vf-rebuild-trigger-row").show();
}

function vfRebuildServer(serviceId, systemUrl) {
    var osId = $("#vf-rebuild-os").val();
    var alertDiv = $("#vf-rebuild-alert");

    if (!osId) {
        vfShowAlert(alertDiv, "danger","Please select an operating system.");
        return;
    }

    var hostname = ($("#vf-rebuild-hostname").val() || "").trim();
    if (!hostname) {
        vfShowAlert(alertDiv, "danger", "Please enter a hostname.");
        return;
    }
    if (hostname.length > 253 || !VF_HOSTNAME_RE.test(hostname)) {
        vfShowAlert(alertDiv, "danger", "Please enter a valid hostname (letters, numbers, hyphens, and dots only).");
        return;
    }

    // Prefer a freshly pasted public key; otherwise an existing key ID from the
    // dropdown. Empty means "no key" — the server treats it as optional.
    var sshKey = ($("#vf-rebuild-ssh-paste").val() || "").trim() || $("#vf-rebuild-ssh").val() || "";

    var firstInstall = vfServerNeverBuilt;

    function doBuild() {
        $("#vf-rebuild-button").prop("disabled", true);
        $("#vf-rebuild-spinner").show();
        alertDiv.hide();
        vfShowProgress(firstInstall ? "Setting up your server..." : "Rebuilding server...");

        $.ajax({
            type: "POST",
            dataType: "json",
            url: vfUrl(systemUrl, serviceId, "rebuild"),
            data: { osId: osId, hostname: hostname, sshKey: sshKey }
        }).done(function (response) {
            if (response.success) {
                vfShowAlert(alertDiv, "success", response.data.message || (firstInstall
                    ? "Setup started. You will receive an email when the operating system install is complete."
                    : "Server rebuild initiated. You will receive an email when the process is complete."));
            } else {
                vfShowAlert(alertDiv, "danger", response.errors || (firstInstall ? "Setup failed. Please try again." : "Rebuild failed. Please try again."));
            }
            alertDiv.show();
        }).fail(function (jqXHR) {
            var msg = jqXHR && jqXHR.responseJSON && jqXHR.responseJSON.errors;
            vfShowAlert(alertDiv, "danger", msg || "An error occurred. Please try again.");
        }).always(function () {
            vfHideProgress();
            $("#vf-rebuild-spinner").hide();
            // Cooldown: keep button disabled for 30 seconds after rebuild
            setTimeout(function () {
                $("#vf-rebuild-button").prop("disabled", false);
            }, 30000);
        });
    }

    // Skip the destructive confirmation dialog for a server that's never had
    // an OS installed — "ALL DATA WILL BE ERASED" is meaningless (and
    // needlessly alarming) when there's nothing on the server yet.
    if (firstInstall) {
        doBuild();
        return;
    }

    vfConfirm({
        danger: true,
        title: "Rebuild server?",
        message: "ALL DATA WILL BE ERASED and the operating system reinstalled. This action cannot be undone.",
        ok: "Rebuild Server",
        onOk: doBuild
    });
}

function impersonateServerOwner(serviceId, systemUrl) {
    $.ajax({
        type: "GET",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "impersonateServerOwner", "admin")
    }).done(function (response) {
        if (response.success && response.user) {
            window.open(response.url + "/_imp/in/" + response.user.id + "/-");
        }
    });
}

// =========================================================================
// VNC Console
// =========================================================================

// =========================================================================
// VNC tab — enable/disable + status
// =========================================================================
//
// Open Console (both the header quick-action and the VNC tab's own copy,
// kept in sync via the shared .vf-vnc-open-* classes — see vfOpenVnc) is
// only ever clickable once VirtFusion has confirmed VNC is actually
// enabled. This replaces an earlier approach that tried to guess/probe
// readiness client-side — VirtFusion's wss proxy can accept a WebSocket
// handshake even with no live backend behind it, so no client-side probe
// can reliably tell "accepted" from "actually working." Making Enable a
// deliberate, explicit action (client.php's toggleVnc case blocks and polls
// server-side until confirmed, or until a bounded timeout) sidesteps that
// entirely: by the time this button is clickable, the enable was actually
// observed to succeed.

// Applies confirmed VNC enabled/disabled state to every surface that
// depends on it: the header's Open Console button (and its VNC-tab copy,
// kept in sync via the shared .vf-vnc-open-* classes — see vfOpenVnc), and
// the VNC tab's status badge/panel toggle. Called on every serverData load
// (data.vncEnabled comes from the plain server object — no extra API call)
// and after every enable/disable. Deliberately does NOT surface IP/port/
// password here — direct external VNC client login is blocked at the
// network level for this install, so there's no legitimate reason for the
// plaintext password to reach page-level JS/DOM at all; the browser
// console (vfOpenVnc) is the only supported connection path, and it's
// injected server-side directly into the popup, never through this state.
function vfApplyVncState(enabled) {
    enabled = !!enabled;

    $(".vf-vnc-open-btn").prop("disabled", !enabled);
    $("#vf-vnc-button").attr("title", enabled
        ? "Access your server's console directly in your browser."
        : "VNC is currently disabled — enable it from the VNC tab first.");

    var badge = $("#vf-vnc-status-badge");
    badge.removeClass("vf-badge-active vf-badge-off").addClass(enabled ? "vf-badge-active" : "vf-badge-off");
    badge.text(enabled ? "Enabled" : "Disabled");

    $("#vf-vnc-disabled-panel").toggle(!enabled);
    $("#vf-vnc-enabled-panel").toggle(enabled);
}

function vfToggleVncTab(serviceId, systemUrl, enable) {
    var alertDiv = $("#vf-vnc-tab-alert");
    var btn = enable ? $("#vf-vnc-enable-btn") : $("#vf-vnc-disable-btn");
    var otherBtn = enable ? $("#vf-vnc-disable-btn") : $("#vf-vnc-enable-btn");
    var spinner = enable ? $("#vf-vnc-enable-spinner") : $("#vf-vnc-disable-spinner");

    alertDiv.hide();
    btn.prop("disabled", true);
    otherBtn.prop("disabled", true);
    spinner.show();
    if (enable) {
        vfShowAlert(alertDiv, "info", "Enabling VNC access — this can take up to 15 seconds…");
        alertDiv.show();
    }

    $.ajax({
        type: "POST",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "toggleVnc"),
        data: { enabled: enable ? "1" : "0" }
    }).done(function (resp) {
        if (resp && resp.success) {
            var apiRoot = (resp.data && resp.data.data) ? resp.data.data : (resp.data || {});
            vfApplyVncState(apiRoot.vnc && apiRoot.vnc.enabled);
            if (enable && !resp.confirmedEnabled) {
                vfShowAlert(alertDiv, "warning", "VNC enable was requested but hasn't been confirmed ready yet. Try Open Console in a few seconds — if it doesn't connect, come back here and try again.");
                alertDiv.show();
            } else {
                alertDiv.hide();
            }
        } else {
            vfShowAlert(alertDiv, "danger", (resp && resp.errors) || "Failed to update VNC access.");
            alertDiv.show();
        }
    }).fail(function (jqXHR) {
        var msg = jqXHR && jqXHR.responseJSON && jqXHR.responseJSON.errors;
        vfShowAlert(alertDiv, "danger", msg || "An error occurred. Please try again.");
        alertDiv.show();
    }).always(function () {
        btn.prop("disabled", false);
        otherBtn.prop("disabled", false);
        spinner.hide();
    });
}

// Open the noVNC viewer in a popup window. The popup is the response to a
// POST submit to client.php?action=vncViewer — a same-origin, session-
// authenticated route that:
//   - requires POST + same-origin (anti-CSRF; rejects cross-origin opens)
//   - validates WHMCS session + service ownership server-side
//   - rotates the wss token on every open (POST /vnc to VirtFusion)
//   - returns the noVNC HTML shell with credentials embedded
// We use a hidden form submit (rather than window.open(url)) because:
//   1. POST keeps the request out of GET-with-side-effects territory
//   2. requireSameOrigin validates Origin/Referer, which only proper form
//      POSTs reliably carry
// The wss token never appears in any URL the customer can copy or share.
function vfOpenVnc(serviceId, systemUrl) {
    // Class selectors (not IDs) — the header quick-action and the VNC tab
    // both have their own copy of this button/spinner/alert, and should
    // both reflect the same in-flight state regardless of which one was
    // clicked.
    var btn = $(".vf-vnc-open-btn");
    var spinner = $(".vf-vnc-open-spinner");
    var alertDiv = $(".vf-vnc-open-alert");

    btn.prop("disabled", true);
    spinner.show();
    alertDiv.hide();

    var popupName = "vfvnc_" + serviceId;
    var popupFeatures = "width=1024,height=768,resizable=yes,scrollbars=yes,status=no,toolbar=no,location=no,menubar=no";

    // Open the popup window in click context (browsers block popups opened
    // from later async callbacks). The form submit below targets this window.
    var vncWindow = window.open("about:blank", popupName, popupFeatures);
    if (!vncWindow) {
        vfShowAlert(alertDiv, "danger", "Popup blocked. Please allow popups for this site and try again.");
        spinner.hide();
        btn.prop("disabled", false);
        return;
    }

    // Build the hidden POST form — target=popupName routes the response into
    // our popup window. Form is removed immediately after submit; the popup
    // navigates to the rendered noVNC viewer and we don't need the form again.
    var form = document.createElement("form");
    form.method = "POST";
    form.action = vfUrl(systemUrl, serviceId, "vncViewer");
    form.target = popupName;
    form.style.display = "none";
    document.body.appendChild(form);
    form.submit();
    form.remove();

    try { vncWindow.focus(); } catch (e) { /* may throw if popup closed */ }
    spinner.hide();
    btn.prop("disabled", false);
}

// =========================================================================
// Self Service — Credit & Usage
// =========================================================================

function vfLoadSelfServiceUsage(serviceId, systemUrl) {
    $.ajax({
        type: "GET",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "selfServiceUsage")
    }).done(function (response) {
        if (response.success && response.data) {
            var data = response.data.data || response.data;

            // Credit balance
            var balance = "-";
            if (data.credit !== undefined) {
                balance = parseFloat(data.credit).toFixed(2);
            } else if (data.balance !== undefined) {
                balance = parseFloat(data.balance).toFixed(2);
            }
            $("#vf-ss-credit-balance").text(balance);

            // Usage breakdown
            var tbody = $("#vf-ss-usage-table");
            tbody.empty();

            var items = data.usage || data.items || [];
            if (Array.isArray(items) && items.length > 0) {
                $.each(items, function (i, item) {
                    var desc = item.description || item.name || item.server || "Item";
                    var cost = item.cost !== undefined ? parseFloat(item.cost).toFixed(2) : "-";
                    tbody.append('<tr><td>' + $('<span>').text(desc).html() + '</td><td class="text-right">' + $('<span>').text(cost).html() + '</td></tr>');
                });
            } else {
                tbody.append('<tr><td colspan="2" class="text-muted">No usage data available</td></tr>');
            }

            $("#vf-selfservice-content").show();
            $("#vf-selfservice-panel").show();
        }
    }).fail(function () {
        // Self-service not available — keep panel hidden
    }).always(function () {
        $("#vf-selfservice-loader").hide();
    });
}

function vfAddCredit(serviceId, systemUrl) {
    var amount = $("#vf-ss-credit-amount").val();
    var alertDiv = $("#vf-selfservice-alert");
    var btn = $("#vf-ss-add-credit-btn");
    var spinner = $("#vf-ss-add-credit-spinner");

    if (!amount || parseFloat(amount) <= 0) {
        vfShowAlert(alertDiv, "danger","Please enter a valid positive amount.");
        return;
    }

    btn.prop("disabled", true);
    spinner.show();
    alertDiv.hide();

    $.ajax({
        type: "POST",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "selfServiceAddCredit"),
        data: { tokens: amount }
    }).done(function (response) {
        if (response.success) {
            vfShowAlert(alertDiv, "success","Credit added successfully.");
            $("#vf-ss-credit-amount").val("");
            // Refresh usage data
            vfLoadSelfServiceUsage(serviceId, systemUrl);
        } else {
            vfShowAlert(alertDiv, "danger","Failed to add credit. Please try again.");
        }
    }).fail(function () {
        vfShowAlert(alertDiv, "danger","An error occurred. Please try again.");
    }).always(function () {
        spinner.hide();
        btn.prop("disabled", false);
    });
}

// =========================================================================
// Server Password Reset
// =========================================================================

function vfResetServerPassword(serviceId, systemUrl) {
    // Windows guests reset the Administrator account; everything else resets root.
    // The OS label is captured by vfServerData; default to root when unknown. The
    // server re-validates this against a strict allow-list.
    var pwUser = /windows/i.test(window.vfCurrentOsLabel || "") ? "Administrator" : "root";
    vfConfirm({
        danger: true,
        title: "Reset " + pwUser + " password?",
        message: "This will change the server " + pwUser + " password immediately.",
        ok: "Reset Password",
        onOk: function () {
            var btn = $("#vf-server-password-btn");
            var spinner = $("#vf-server-password-spinner");
            var alertDiv = $("#vf-server-password-alert");

            btn.prop("disabled", true);
            spinner.show();
            alertDiv.hide();

            $.ajax({
                type: "POST",
                dataType: "json",
                data: { user: pwUser },
                url: vfUrl(systemUrl, serviceId, "resetServerPassword")
            }).done(function (response) {
                if (response.success && response.data) {
                    var data = response.data.data || response.data;
                    var password = data.password || data.newPassword || "";
                    if (password) {
                        navigator.clipboard.writeText(password).then(function () {
                            vfShowAlert(alertDiv, "success","New password copied to clipboard.");
                        }).catch(function () {
                            vfShowAlert(alertDiv, "warning","Password reset successful. Unable to copy to clipboard automatically.");
                        });
                    } else {
                        vfShowAlert(alertDiv, "success","Password reset initiated. Check your email for the new credentials.");
                    }
                } else {
                    vfShowAlert(alertDiv, "danger","Password reset failed. Please try again.");
                }
            }).fail(function () {
                vfShowAlert(alertDiv, "danger","An error occurred. Please try again.");
            }).always(function () {
                spinner.hide();
                btn.prop("disabled", false);
            });
        }
    });
}

// =========================================================================
// Backup Listing
// =========================================================================

function vfLoadBackups(serviceId, systemUrl) {
    $("#vf-backups-loader").show();
    $.ajax({
        type: "GET",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "backups")
    }).done(function (response) {
        if (!response.success || !response.data) {
            vfShowAlert($("#vf-backups-alert"), "danger", (response && response.errors) || "Unable to load backups.");
            return;
        }
        var data = response.data;
        var points = Array.isArray(data.points) ? data.points : [];

        // Scheduled backups and the paid on-demand backup need a backup plan on the server.
        // hasPlan is null when the panel could not be asked: say nothing either way then.
        $("#vf-backups-intro-plan").toggle(data.hasPlan === true);
        $("#vf-backups-intro-none").toggle(data.hasPlan === false);

        // On-demand backup button, priced in the client's currency.
        var quote = data.quote || {};
        if (data.hasPlan === true && quote.backup) {
            $("#vf-backup-buy-price").text("(" + vfMoney(quote, quote.backup) + ")");
            $("#vf-backup-buy-wrap").show();
        }

        // Running / recent jobs (backup or restore in progress, or failed).
        var jobs = (data.jobs || []).filter(function (j) { return j.status === "running" || j.status === "pending" || j.status === "failed"; });
        var jobsBox = $("#vf-backups-jobs").empty().hide();
        jobs.forEach(function (j) {
            var label = (j.type === "restore" ? "Restore" : "Backup") + " " + (j.status === "failed" ? "failed" : (j.status === "pending" ? "queued" : "in progress"));
            if (j.progress !== null && j.progress !== undefined && j.status === "running") label += " (" + j.progress + "%)";
            jobsBox.append($('<div class="alert mb-1"></div>').addClass(j.status === "failed" ? "alert-danger" : "alert-info").text(label));
        });
        if (jobs.length) jobsBox.show();

        var tbody = $("#vf-backups-table tbody").empty();
        if (!points.length) {
            $("#vf-backups-empty").toggle(data.hasPlan !== false);
            $("#vf-backups-table").hide();
            return;
        }
        points.forEach(function (p, i) {
            var when = p.date ? new Date(p.date).toLocaleString() : "-";
            var type = p.type === "full" ? "Full" : (p.type === "inc" ? "Incremental" : (p.type === "diff" ? "Differential" : (p.type || "-")));
            var tr = $("<tr></tr>").toggleClass("vf-row-hidden", i >= 10);
            tr.append($("<td></td>").text(when + (p.disk !== "1" ? " (disk " + p.disk + ")" : "")));
            tr.append($("<td></td>").text(type));
            tr.append($("<td></td>").text(vfBytes(p.size)));
            var btn = $('<button type="button" class="btn btn-sm vf-btn-outline-danger">Restore</button>');
            btn.on("click", function () { vfRestoreBackup(serviceId, systemUrl, p, when, btn); });
            tr.append($('<td class="text-right"></td>').append(btn));
            tbody.append(tr);
        });
        if (points.length > 10) {
            tbody.append($('<tr><td colspan="4"><button type="button" class="btn btn-link btn-sm p-0">Show all ' + points.length + '</button></td></tr>')
                .on("click", "button", function () { $("#vf-backups-table .vf-row-hidden").removeClass("vf-row-hidden"); $(this).closest("tr").remove(); }));
        }
        $("#vf-backups-empty").hide();
        $("#vf-backups-table").show();
    }).fail(function (xhr) {
        vfShowAlert($("#vf-backups-alert"), "danger", vfXhrError(xhr, "Unable to load backups."));
    }).always(function () {
        $("#vf-backups-loader").hide();
    });
}

function vfRestoreBackup(serviceId, systemUrl, point, when, btn) {
    var typed = window.prompt("Restoring replaces everything on the server's disk with the backup from " + when + ". Anything saved since then is lost, and the server is offline while it restores.\n\nType RESTORE to continue.");
    if (typed === null) return;
    if (String(typed).trim().toUpperCase() !== "RESTORE") {
        vfShowAlert($("#vf-backups-alert"), "warning", "Restore cancelled: type RESTORE to confirm.");
        return;
    }
    vfPost(serviceId, systemUrl, "backupRestore", { disk: point.disk, chainId: point.chainId, timestamp: point.timestamp, confirm: "RESTORE" }, "#vf-backups-alert", btn, function () {
        setTimeout(function () { vfLoadBackups(serviceId, systemUrl); }, 3000);
    });
}

// =========================================================================
// Traffic Statistics Chart
// =========================================================================

function vfDrawTrafficChart(canvasId, entries) {
    var canvas = document.getElementById(canvasId);
    if (!canvas || !canvas.getContext) return;

    // Canvas height was 200 — too tight to fit chart bars + month labels +
    // legend without overlap. Bumping to 240 and giving the bottom 60px of
    // padding lets us stack: chart bars → month labels → centered legend
    // with breathing room between each row.
    var H = 240;

    var dpr = window.devicePixelRatio || 1;
    var rect = canvas.parentElement.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = H * dpr;
    canvas.style.height = H + "px";
    canvas.style.width = "100%";

    var ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);
    var w = rect.width;
    var h = H;

    if (!entries || entries.length === 0) {
        ctx.fillStyle = "#888";
        ctx.font = "13px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("No traffic data available", w / 2, h / 2);
        return;
    }

    var maxVal = 0;
    entries.forEach(function (e) {
        var total = (e.inbound || 0) + (e.outbound || 0);
        if (total > maxVal) maxVal = total;
    });
    if (maxVal === 0) maxVal = 1;

    var padding = { top: 10, right: 10, bottom: 60, left: 50 };
    var chartW = w - padding.left - padding.right;
    var chartH = h - padding.top - padding.bottom;
    var chartBottomY = padding.top + chartH;
    var barGroupW = chartW / entries.length;
    var barW = Math.max(4, (barGroupW * 0.35));

    // Y axis grid + GB/TB labels
    ctx.strokeStyle = "#dee2e6";
    ctx.lineWidth = 1;
    for (var i = 0; i <= 4; i++) {
        var y = padding.top + chartH - (chartH * i / 4);
        ctx.beginPath();
        ctx.moveTo(padding.left, y);
        ctx.lineTo(w - padding.right, y);
        ctx.stroke();
        ctx.fillStyle = "#888";
        ctx.font = "10px sans-serif";
        ctx.textAlign = "right";
        var labelVal = (maxVal * i / 4);
        ctx.fillText(labelVal >= 1000 ? (labelVal / 1000).toFixed(1) + " TB" : labelVal.toFixed(0) + " GB", padding.left - 5, y + 3);
    }

    // Bars + month label per group
    entries.forEach(function (e, idx) {
        var inVal = e.inbound || 0;
        var outVal = e.outbound || 0;
        var inH = (inVal / maxVal) * chartH;
        var outH = (outVal / maxVal) * chartH;
        var x = padding.left + idx * barGroupW + (barGroupW - barW * 2 - 2) / 2;

        ctx.fillStyle = "#337ab7";
        ctx.fillRect(x, chartBottomY - inH, barW, inH);

        ctx.fillStyle = "#28a745";
        ctx.fillRect(x + barW + 2, chartBottomY - outH, barW, outH);

        // Month label sits just below the chart baseline.
        ctx.fillStyle = "#888";
        ctx.font = "10px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(e.label || (idx + 1), padding.left + idx * barGroupW + barGroupW / 2, chartBottomY + 16);
    });

    // Legend — centered horizontally with ~24px of padding above it (sits
    // ~40px below the chart baseline, with month labels stacked between).
    // Width is measured at draw time so the centering stays correct as labels
    // change ("In/Out", or future longer labels).
    var swatch = 10;
    var swatchToText = 6;
    var itemGap = 18;
    ctx.font = "11px sans-serif";
    var items = [
        { color: "#337ab7", label: "In" },
        { color: "#28a745", label: "Out" }
    ];
    var totalWidth = 0;
    items.forEach(function (it, i) {
        if (i > 0) totalWidth += itemGap;
        totalWidth += swatch + swatchToText + ctx.measureText(it.label).width;
    });
    var legendX = (w - totalWidth) / 2;
    var legendY = chartBottomY + 40;
    items.forEach(function (it) {
        ctx.fillStyle = it.color;
        ctx.fillRect(legendX, legendY - swatch + 1, swatch, swatch);
        ctx.fillStyle = "#555";
        ctx.textAlign = "left";
        ctx.fillText(it.label, legendX + swatch + swatchToText, legendY);
        legendX += swatch + swatchToText + ctx.measureText(it.label).width + itemGap;
    });
}

// Format a GB value with sensible precision and a TB cutoff at 1000 GB.
// VirtFusion counts traffic in decimal units (1 GB = 10^9 bytes, 1 TB = 1000 GB), the same
// units as the plan's allowance, so a 10 TB plan reads "10 TB", not "9.77 TB".
var VF_BYTES_PER_GB = 1e9;

function _vfFormatGB(gb) {
    if (!isFinite(gb) || gb < 0) gb = 0;
    if (gb >= 1000) return parseFloat((gb / 1000).toFixed(2)) + " TB";
    if (gb >= 100) return gb.toFixed(0) + " GB";
    if (gb >= 10) return gb.toFixed(1) + " GB";
    return gb.toFixed(2) + " GB";
}

// Build a short month label (e.g. "Apr") + 2-digit year suffix when the
// chart spans more than one year so the customer can tell "Mar 25" from
// "Mar 26". Input is the start string from VF — "YYYY-MM-DD HH:MM:SS".
function _vfMonthLabel(startStr, includeYear) {
    if (!startStr) return "";
    var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    var parts = String(startStr).split(/[-\s:]/);
    var y = parseInt(parts[0], 10);
    var m = parseInt(parts[1], 10);
    if (!(m >= 1 && m <= 12)) return "";
    var label = months[m - 1];
    if (includeYear && !isNaN(y)) label += " " + String(y).slice(2);
    return label;
}

function vfLoadTrafficStats(serviceId, systemUrl) {
    $.ajax({
        type: "GET",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "trafficStats")
    }).done(function (response) {
        if (!response || !response.success) return;

        // PHP wraps the API JSON: response.data is the wrapper, response.data.data
        // is VirtFusion's "data" envelope. Defensive fallbacks cover both shapes
        // in case getTrafficStats() ever changes how it surfaces the payload.
        var apiRoot = (response.data && response.data.data) ? response.data.data : (response.data || {});
        var monthly = Array.isArray(apiRoot.monthly) ? apiRoot.monthly : [];
        if (monthly.length === 0) return;

        // VF returns months in DESCENDING order (current is monthly[0]). For the
        // chart we want chronological (oldest → newest), capped at the most
        // recent 12 entries so the bars stay readable on smaller screens.
        var sliced = monthly.slice(0, 12);
        var crossesYear = false;
        for (var i = 1; i < sliced.length; i++) {
            if (String(sliced[i].start).slice(0, 4) !== String(sliced[0].start).slice(0, 4)) {
                crossesYear = true;
                break;
            }
        }
        var byOldest = sliced.slice().reverse();
        var entries = byOldest.map(function (m) {
            return {
                label: _vfMonthLabel(m.start, crossesYear),
                inbound: (m.rx || 0) / VF_BYTES_PER_GB,
                outbound: (m.tx || 0) / VF_BYTES_PER_GB,
            };
        });

        // Current period summary tile uses the first entry (descending order).
        var current = monthly[0];
        var usedGB = (current.total || 0) / VF_BYTES_PER_GB;
        var limitGB = current.limit || 0;
        var remainingGB = limitGB > 0 ? Math.max(0, limitGB - usedGB) : 0;

        $("#vf-traffic-used").text(_vfFormatGB(usedGB));
        $("#vf-traffic-limit").text(limitGB > 0 ? _vfFormatGB(limitGB) : "Unmetered");
        $("#vf-traffic-remaining").text(limitGB > 0 ? _vfFormatGB(remainingGB) : "-");

        // Show the parent panel (hidden by default in the template) before
        // sizing the canvas — getBoundingClientRect on a display:none parent
        // returns 0 and the chart would render zero-width.
        $("#vf-sec-traffic").show();
        vfDrawTrafficChart("vf-traffic-chart", entries);

        // Debounced resize redraw. .off() guards against multiple loads
        // stacking handlers (defensive — vfLoadTrafficStats is only called
        // once per page today, but cheap to be correct).
        var resizeTimer;
        $(window).off("resize.vfTraffic").on("resize.vfTraffic", function () {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(function () {
                vfDrawTrafficChart("vf-traffic-chart", entries);
            }, 200);
        });
    });
}

// =========================================================================
// Server Naming
// =========================================================================

// Switches the Name field between view mode (plain text + pencil button)
// and edit mode (input + Randomise/Save/Cancel) — see the .vf-inline-edit
// CSS note for why this exists (an always-open input read as "already
// editing" even when the customer just wanted to glance at the value).
function vfSetRenameEditing(editing) {
    $("#vf-rename-view").toggle(!editing);
    $("#vf-rename-edit-row").toggle(editing);
    $("#vf-name-dropdown").hide();
    if (editing) {
        // Start from the last-saved value, not whatever was left over from
        // an abandoned edit.
        $("#vf-rename-input").val($("#vf-rename-display").text());
        $("#vf-rename-input").trigger("focus");
    }
}

$(document).on("click", "#vf-rename-edit-btn", function () {
    vfSetRenameEditing(true);
});
$(document).on("click", "#vf-rename-cancel", function () {
    $("#vf-rename-alert").hide();
    vfSetRenameEditing(false);
});

function vfGenerateFriendlyName() {
    var adjectives = ["swift","bold","calm","keen","fair","brave","cool","sage","free","warm"];
    var nouns = ["cloud","node","core","link","bolt","wave","star","peak","edge","dock"];
    var adj = adjectives[Math.floor(Math.random() * adjectives.length)];
    var noun = nouns[Math.floor(Math.random() * nouns.length)];
    var num = String(Math.floor(Math.random() * 90) + 10);
    return adj + "-" + noun + "-" + num;
}

function vfShowNameDropdown(serviceId, systemUrl) {
    var dropdown = $("#vf-name-dropdown");
    dropdown.empty();

    for (var i = 0; i < 4; i++) {
        var name = vfGenerateFriendlyName();
        var opt = $('<div class="vf-name-option"></div>').text(name);
        (function (n) {
            opt.on("click", function () {
                $("#vf-rename-input").val(n);
                dropdown.hide();
            });
        })(name);
        dropdown.append(opt);
    }

    var refreshBtn = $('<div class="vf-name-option text-muted" style="text-align:center;cursor:pointer;">&#x21bb; More options</div>');
    refreshBtn.on("click", function () {
        vfShowNameDropdown(serviceId, systemUrl);
    });
    dropdown.append(refreshBtn);
    dropdown.show();
}

function vfRenameServer(serviceId, systemUrl) {
    // Preserve case as the user typed it — VirtFusion's "name" is a display
    // label, not a DNS hostname, so casing is meaningful (a customer typing
    // "VPS-01" doesn't want it silently lower-cased to "vps-01").
    var name = $("#vf-rename-input").val().trim();
    var alertDiv = $("#vf-rename-alert");
    var input = $("#vf-rename-input");
    var btn = $("#vf-rename-save");
    var randomiseBtn = $("#vf-randomise-btn");
    alertDiv.hide();

    // Loose validation — VF accepts virtually any printable string for the
    // display name. We only enforce non-empty + length cap + reject control
    // characters (matches what VF itself rejects).
    if (!name) {
        vfShowAlert(alertDiv, "danger", "Name cannot be empty.");
        return;
    }
    if (name.length > 63) {
        vfShowAlert(alertDiv, "danger", "Name too long (63 character maximum).");
        return;
    }
    if (/[\x00-\x1F\x7F]/.test(name)) {
        vfShowAlert(alertDiv, "danger", "Name contains invalid control characters.");
        return;
    }

    // Disable the entire rename row until the request settles so the
    // customer can't double-submit or edit mid-flight.
    input.prop("disabled", true);
    btn.prop("disabled", true);
    randomiseBtn.prop("disabled", true);

    $.ajax({
        type: "POST",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, "rename"),
        data: { name: name }
    }).done(function (response) {
        if (response.success) {
            vfShowAlert(alertDiv, "success", "Server renamed successfully.");
            $("#vf-rename-display").text(name);
            vfSetRenameEditing(false);
            vfApplyIpMask();
        } else {
            vfShowAlert(alertDiv, "danger", (response && response.errors) || "Rename failed. Please try again.");
        }
        alertDiv.show();
    }).fail(function () {
        vfShowAlert(alertDiv, "danger", "An error occurred. Please try again.");
    }).always(function () {
        input.prop("disabled", false);
        btn.prop("disabled", false);
        randomiseBtn.prop("disabled", false);
        setTimeout(function () { alertDiv.fadeOut(); }, 3000);
    });
}

// =========================================================================
// Utility — Copy to Clipboard
// =========================================================================

function vfCopyButton(text) {
    var btn = $('<button type="button" class="btn btn-sm vf-ip-copy" title="Copy"></button>');
    btn.html('<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M4 2a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V2zm2-1a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V2a1 1 0 0 0-1-1H6z"/><path d="M2 5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-1h1v1a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h1v1H2z"/></svg>');
    btn.on("click", function () {
        var $this = $(this);
        navigator.clipboard.writeText(text).then(function () {
            $this.html('<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M13.485 1.929a.75.75 0 0 1 .086 1.057l-7.5 9a.75.75 0 0 1-1.1.043l-3.5-3.5a.75.75 0 0 1 1.06-1.06l2.915 2.915 6.982-8.382a.75.75 0 0 1 1.057-.073z"/></svg>');
            var tooltip = $('<span class="vf-copy-tooltip">Copied!</span>');
            $this.parent().append(tooltip);
            setTimeout(function () {
                tooltip.remove();
                $this.html('<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M4 2a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V2zm2-1a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V2a1 1 0 0 0-1-1H6z"/><path d="M2 5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-1h1v1a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h1v1H2z"/></svg>');
            }, 1500);
        }).catch(function () {
            var tooltip = $('<span class="vf-copy-tooltip" style="background:#dc3545;">Failed</span>');
            $this.parent().append(tooltip);
            setTimeout(function () { tooltip.remove(); }, 1500);
        });
    });
    return btn;
}

// Render the IPv4 / IPv6 cell in Server Overview as a stack of compact
// rows: each row holds a single address (or v6 subnet) with a copy button.
// Falls back to "-" when the list is empty so the cell never renders empty.
// Marks each address span with .vf-ip so vfApplyIpMask() can mask it.
// Returns true if any address was rendered, false if the empty fallback was
// used — callers that want a richer empty-state message (see the IPv6 call
// site in vfServerData) check this instead of re-deriving it themselves.
function vfRenderIpCells(selector, list) {
    var cell = $(selector);
    if (cell.length === 0) return false;
    cell.empty();
    if (!Array.isArray(list) || list.length === 0) {
        cell.text("-");
        return false;
    }
    list.forEach(function (addr) {
        var row = $('<div class="vf-ip-cell-row"></div>');
        row.append($('<span class="vf-ip vf-ip-address"></span>').text(addr));
        row.append(vfCopyButton(addr));
        cell.append(row);
    });
    return true;
}

// =========================================================================
// Network tab — interface identity + per-IP detail
// =========================================================================
//
// Populates the always-visible Network panel (separate from the
// conditionally-rendered Reverse DNS panel further down this tab) from
// ServerResource::process()'s networkDetail block. VirtFusion's API exposes
// no signal distinguishing "IPv6 available but not assigned" from "not
// offered at all" and no self-service attach/enable endpoint — see the
// Network tab note in CLAUDE.md — so an empty ipv6 list can only ever say
// "No IPv6 assigned", not reproduce VirtFusion's own "available, click to
// enable" messaging.

function vfRenderNetworkInfo(net) {
    net = net || {};
    $("#vf-net-interface").text(net.interface || "-");
    $("#vf-net-mac").text(net.mac || "-");
    $("#vf-net-type").text(net.type && net.type !== "-" ? (net.type.charAt(0).toUpperCase() + net.type.slice(1)) : "-");
    $("#vf-net-speed-in").text(net.speedInMbps > 0 ? (net.speedInMbps + " Mbps") : "∞");
    $("#vf-net-speed-out").text(net.speedOutMbps > 0 ? (net.speedOutMbps + " Mbps") : "∞");

    var joinResolvers = function (a) {
        return [a.resolver1, a.resolver2].filter(function (r) { return r && r !== "-"; }).join(", ") || "-";
    };

    var ipv4Body = $("#vf-net-ipv4-table").empty();
    if (Array.isArray(net.ipv4) && net.ipv4.length) {
        net.ipv4.forEach(function (ip) {
            var row = $("<tr></tr>");
            row.append($("<td></td>").addClass("vf-ip").text(ip.address || "-"));
            row.append($("<td></td>").text(ip.gateway || "-"));
            row.append($("<td></td>").text(ip.netmask || "-"));
            row.append($("<td></td>").text(joinResolvers(ip)));
            row.append($("<td></td>").addClass("vf-sensitive").text(ip.rdns || "-"));
            ipv4Body.append(row);
        });
    } else {
        ipv4Body.append('<tr><td colspan="5" class="text-muted">No IPv4 addresses.</td></tr>');
    }

    var v6Section = $("#vf-net-ipv6-section").empty();
    if (Array.isArray(net.ipv6) && net.ipv6.length) {
        net.ipv6.forEach(function (sub) {
            var row = $('<div class="vf-net-ipv6-row"></div>');
            row.append($('<div class="vf-ip vf-bold"></div>').text(sub.subnet + "/" + sub.cidr));
            var metaBits = ["Gateway: " + (sub.gateway || "-"), "Resolvers: " + joinResolvers(sub)];
            if (sub.exhausted) metaBits.push("fully allocated");
            row.append($('<div class="vf-small text-muted"></div>').text(metaBits.join(" · ")));
            v6Section.append(row);
        });
    } else if (net.ipv6BlocksExist) {
        // Best-effort, account-wide signal only — VirtFusion's API has no way
        // to tell us whether IPv6 is specifically available for THIS
        // server's hypervisor group, and no self-service attach endpoint, so
        // this is deliberately phrased as a maybe, not a guarantee or a
        // button (see checkIpv6BlocksExist()'s docblock in Module.php).
        v6Section.html('<div class="text-muted vf-small">No IPv6 assigned yet. IPv6 may be available for this server — contact support to request a subnet.</div>');
    } else {
        v6Section.html('<div class="text-muted vf-small">No IPv6 assigned to this server.</div>');
    }

    vfApplyIpMask();
}

// =========================================================================
// Reverse DNS (PowerDNS)
// =========================================================================
//
// Feature gate: this section only activates when the VirtFusionDns addon is
// installed AND enabled. The PHP side renders the rDNS panel in overview.tpl
// only when $rdnsEnabled is true; if the panel isn't in the DOM, these
// functions are never called.
//
// Admin-side counterparts (vfAdminLoadRdns, vfAdminReconcileRdns) target
// admin.php instead of client.php and are used by the rdnsSection() admin
// widget rendered via AdminHTML::rdnsSection().
//
// Status badge colours match what most operators expect:
//   OK (green)        = PTR present, forward DNS agrees (FCrDNS passes)
//   unverified (amber) = PTR present but forward DNS no longer agrees
//   missing (gray)     = No PTR exists yet
//   no-zone (red)      = The IP's reverse zone isn't hosted in PowerDNS
//   error (red)        = PowerDNS unreachable or similar
//
// The server-side always decides the status; we just colour it.

/** Badge metadata used by vfRdnsBadge(). Kept here so colours/labels are tweakable in one place. */
var VF_RDNS_STATUS = {
    "ok":           { label: "OK",          bg: "#28a745", fg: "#fff" },
    "unverified":   { label: "unverified",  bg: "#f0ad4e", fg: "#000" },
    "missing":      { label: "no PTR",      bg: "#6c757d", fg: "#fff" },
    "no-zone":      { label: "no zone",     bg: "#dc3545", fg: "#fff" },
    "error":        { label: "error",       bg: "#dc3545", fg: "#fff" },
    "disabled":     { label: "disabled",    bg: "#6c757d", fg: "#fff" },
    "subnet-only":  { label: "subnet",      bg: "#17a2b8", fg: "#fff" }
};

function vfRdnsBadge(status) {
    var s = VF_RDNS_STATUS[status] || VF_RDNS_STATUS["error"];
    var span = $('<span class="vf-rdns-badge"></span>');
    span.text(s.label);
    span.css({ background: s.bg, color: s.fg });
    return span;
}

function vfLoadRdns(serviceId, systemUrl) {
    var list = $("#vf-rdns-list");
    $.ajax({
        url: vfUrl(systemUrl, serviceId, "rdnsList"),
        method: "GET",
        dataType: "json"
    }).done(function (resp) {
        if (!resp || !resp.success) {
            list.html('<div class="text-muted">Unable to load reverse DNS.</div>');
            return;
        }
        if (!resp.data.enabled) {
            $("#vf-sec-rdns").hide();
            return;
        }
        vfRenderRdnsPanel(serviceId, systemUrl, resp.data.ips || []);
    }).fail(function () {
        list.html('<div class="text-muted">Unable to load reverse DNS.</div>');
    });
}

function vfRenderRdnsPanel(serviceId, systemUrl, ips) {
    var list = $("#vf-rdns-list");
    list.empty();
    if (!ips.length) {
        list.html('<div class="text-muted">No IP addresses assigned to this server yet.</div>');
        return;
    }
    ips.forEach(function (row) {
        // Subnet-only rows (IPv6 /64 allocations) render as a distinct informational
        // anchor with an expandable "Add host PTR" form — the customer types a
        // specific address inside the subnet + hostname, backend verifies containment.
        if (row.status === "subnet-only") {
            list.append(vfRenderSubnetRow(serviceId, systemUrl, row));
            return;
        }
        list.append(vfRenderIpRow(serviceId, systemUrl, row));
    });
    // rDNS rows are added to the DOM after the initial vfApplyIpMask() pass
    // in vfServerData ran — re-apply now so the screenshot mask covers them.
    vfApplyIpMask();
}

/** Standard per-IP row with inline PTR editor. Used for v4 addresses + discrete v6 hosts. */
function vfRenderIpRow(serviceId, systemUrl, row) {
    var wrap = $('<div class="vf-rdns-row"></div>');
    // .vf-ip class makes the address subject to vfApplyIpMask() (screenshot mode).
    var ipLabel = $('<div class="vf-rdns-ip vf-ip"></div>').text(row.ip);
    var badge = vfRdnsBadge(row.status);

    var display = $('<span class="vf-inline-edit-value vf-sensitive"></span>').text(row.ptr || "");

    // "no-zone" means PtrManager::listPtrs() couldn't find ANY reverse zone
    // (standard or RFC 2317 classless) covering this IP on the nameserver —
    // a purely operator-side configuration gap, not something the customer
    // can fix. Offering an edit affordance here is a guaranteed dead end
    // (the same "no-zone" reason rdnsUpdate would reject it with) — show
    // why instead of a pencil that leads nowhere.
    if (row.status === "no-zone") {
        var note = $('<span class="vf-rdns-nozone-note text-muted vf-small"></span>').text("No reverse DNS zone configured for this IP — contact support.");
        var view = $('<div class="vf-inline-edit vf-rdns-view"></div>').append(display).append(note);
        return wrap.append(ipLabel).append(view).append(badge);
    }

    // .vf-sensitive lets the screenshot mask blur the PTR hostname value via
    // CSS text-security when "Mask Sensitive" is toggled on.
    var input = $('<input type="text" class="form-control form-control-sm vf-rdns-input vf-sensitive" maxlength="253" placeholder="host.example.com (blank to delete)">');
    input.val(row.ptr || "");

    var saveBtn = $('<button type="button" class="btn btn-sm btn-primary">Save</button>');
    var cancelBtn = $('<button type="button" class="btn btn-sm btn-link">Cancel</button>');
    var msg = $('<div class="vf-rdns-msg"></div>');

    // View mode (default): current PTR as plain text + a pencil button,
    // same pattern as the Server Overview name field — an always-open input
    // made every single IP row look like it was mid-edit even when the
    // customer just wanted to glance at what's set.
    var editBtn = $('<button type="button" class="vf-inline-edit-btn" title="Edit PTR" aria-label="Edit PTR"></button>').html(
        '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>'
    );
    var view = $('<div class="vf-inline-edit vf-rdns-view"></div>').append(display).append(editBtn);
    var editor = $('<div class="vf-rdns-edit" style="display:none;"></div>').append(input).append(saveBtn).append(cancelBtn);

    function setEditing(editing) {
        view.toggle(!editing);
        editor.toggle(editing);
        if (editing) {
            input.val(display.text());
            input.trigger("focus");
        }
    }

    editBtn.on("click", function () { setEditing(true); });
    cancelBtn.on("click", function () { msg.hide(); setEditing(false); });

    saveBtn.on("click", function () {
        vfUpdateRdns(serviceId, systemUrl, row.ip, input, saveBtn, msg, badge, function () {
            display.text(input.val().trim());
            setEditing(false);
            vfApplyIpMask();
        });
    });
    input.on("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); saveBtn.click(); }
        if (e.key === "Escape") { cancelBtn.click(); }
    });

    return wrap.append(ipLabel).append(view).append(editor).append(badge).append(msg);
}

/**
 * Subnet-only row: shows "2001:db8::/64" with a collapsible "Add host PTR" form.
 *
 * Why collapsed by default: most customers won't set custom v6 PTRs, so burying
 * the form until explicitly requested keeps the panel uncluttered for the common
 * case. Adding a host PTR is a power-user operation (needs a pre-existing AAAA
 * record) so surfacing it as a secondary action is UX-appropriate.
 */
function vfRenderSubnetRow(serviceId, systemUrl, row) {
    var wrap = $('<div class="vf-rdns-row vf-rdns-subnet-row"></div>');
    // .vf-ip class makes the subnet address subject to vfApplyIpMask().
    var label = $('<div class="vf-rdns-ip vf-ip"></div>').text(row.subnet + "/" + row.cidr);
    var badge = vfRdnsBadge(row.status);

    var toggleBtn = $('<button type="button" class="btn btn-sm btn-outline-secondary">+ Add host PTR</button>');
    var form = $('<div class="vf-rdns-subnet-form" style="display:none;"></div>');

    // Both inputs hold sensitive customer-facing strings (a host IPv6 + a PTR
    // hostname). vf-sensitive plus the body's vf-mask-active class hides
    // their values via text-security in the screenshot mode.
    var ipInput = $('<input type="text" class="form-control form-control-sm vf-rdns-input vf-sensitive" placeholder="Host IPv6 address inside this subnet (e.g. 2001:db8::10)">');
    var ptrInput = $('<input type="text" class="form-control form-control-sm vf-rdns-input vf-sensitive" maxlength="253" placeholder="Hostname for PTR (e.g. mail.example.com)">');
    var addBtn = $('<button type="button" class="btn btn-sm btn-primary">Add PTR</button>');
    var cancelBtn = $('<button type="button" class="btn btn-sm btn-link">Cancel</button>');
    var msg = $('<div class="vf-rdns-msg"></div>');

    toggleBtn.on("click", function () {
        form.toggle();
        toggleBtn.text(form.is(":visible") ? "− Hide" : "+ Add host PTR");
    });
    cancelBtn.on("click", function () {
        form.hide();
        toggleBtn.text("+ Add host PTR");
        ipInput.val(""); ptrInput.val(""); msg.hide();
    });

    addBtn.on("click", function () {
        var ip = (ipInput.val() || "").trim();
        var ptr = (ptrInput.val() || "").trim();
        if (!ip) { msg.text("Enter a host IPv6 address.").css("color", "#dc3545").show(); return; }
        if (!ptr) { msg.text("Enter a hostname for the PTR.").css("color", "#dc3545").show(); return; }
        // Same server-side validation guards apply; we reuse the normal update flow.
        vfUpdateRdns(serviceId, systemUrl, ip, ptrInput, addBtn, msg, null, function () {
            // On success, refresh the whole panel so the new host PTR shows up as its own row
            // alongside the subnet it came from.
            setTimeout(function () { vfLoadRdns(serviceId, systemUrl); }, 1500);
        });
    });
    ipInput.on("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); ptrInput.focus(); } });
    ptrInput.on("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); addBtn.click(); } });

    var inputsRow = $('<div class="vf-rdns-subnet-inputs"></div>').append(ipInput).append(ptrInput);
    var actionsRow = $('<div class="vf-rdns-subnet-actions"></div>').append(addBtn).append(cancelBtn);
    form.append(inputsRow).append(actionsRow).append(msg);

    var editorWrap = $('<div class="vf-rdns-edit"></div>').append(toggleBtn);
    return wrap.append(label).append(editorWrap).append(badge).append(form);
}

function vfUpdateRdns(serviceId, systemUrl, ip, input, saveBtn, msg, badge, onSuccess) {
    var ptr = (input.val() || "").trim();
    // Light client-side regex mirrors the server-side one — strict enforcement is on the server.
    if (ptr !== "" && !/^([a-zA-Z0-9]([a-zA-Z0-9\-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}\.?$/.test(ptr)) {
        msg.text("Invalid hostname.").css("color", "#dc3545").show();
        return;
    }
    saveBtn.prop("disabled", true);
    msg.hide();

    $.ajax({
        url: vfUrl(systemUrl, serviceId, "rdnsUpdate"),
        method: "POST",
        data: { ip: ip, ptr: ptr },
        dataType: "json"
    }).done(function (resp) {
        saveBtn.prop("disabled", false);
        if (resp && resp.success) {
            var verb = (ptr === "") ? "deleted" : "saved";
            msg.text("rDNS " + verb + ".").css("color", "#28a745").show();
            setTimeout(function () { msg.fadeOut(); }, 2500);
            // Badge may be null (e.g. when called from the subnet row's Add-PTR form
            // which has no per-row badge to update). Guard rather than crash.
            if (badge) {
                // Optimistically update the badge; a background refresh will correct it.
                if (ptr === "") {
                    badge.replaceWith(vfRdnsBadge("missing"));
                } else {
                    badge.replaceWith(vfRdnsBadge("ok"));
                }
            }
            if (typeof onSuccess === "function") { onSuccess(); }
        } else {
            var err = (resp && resp.errors) ? resp.errors : "Save failed.";
            msg.text(err).css("color", "#dc3545").show();
        }
    }).fail(function (xhr) {
        saveBtn.prop("disabled", false);
        var err = "Save failed.";
        try {
            var r = JSON.parse(xhr.responseText);
            if (r && r.errors) err = r.errors;
        } catch (e) {}
        msg.text(err).css("color", "#dc3545").show();
    });
}

// Admin-side wrappers — different endpoint ("admin"), no ownership check on server side.

function vfAdminLoadRdns(serviceId, systemUrl) {
    var list = $("#vf-rdns-list");
    $.ajax({
        url: vfUrl(systemUrl, serviceId, "rdnsStatus", "admin"),
        method: "GET",
        dataType: "json"
    }).done(function (resp) {
        if (!resp || !resp.success) {
            list.html('<em class="text-muted">Unable to load PTR state.</em>');
            return;
        }
        if (!resp.data.enabled) {
            list.html('<em class="text-muted">Reverse DNS addon is not activated.</em>');
            return;
        }
        list.empty();
        if (!resp.data.ips.length) {
            list.html('<em class="text-muted">No IPs assigned.</em>');
            return;
        }
        resp.data.ips.forEach(function (row) {
            var line = $('<div class="vf-rdns-admin-row"></div>');
            $('<span class="vf-rdns-ip-admin"></span>').text(row.ip).appendTo(line);
            $('<span class="vf-rdns-ptr-admin"></span>').text(row.ptr || "(no PTR)").appendTo(line);
            vfRdnsBadge(row.status).appendTo(line);
            list.append(line);
        });
    }).fail(function () {
        list.html('<em class="text-muted">Unable to load PTR state.</em>');
    });
}

function vfAdminReconcileRdns(serviceId, systemUrl, force) {
    var out = $("#vf-rdns-report");
    out.text("Reconciling…").css("color", "#555");
    $.ajax({
        url: vfUrl(systemUrl, serviceId, "rdnsReconcile", "admin"),
        method: "POST",
        data: { force: force ? 1 : 0 },
        dataType: "json"
    }).done(function (resp) {
        if (resp && resp.success) {
            var s = resp.data;
            var parts = [];
            ["added", "reset", "preserved", "forward_missing", "no_zone", "not_built", "errors"].forEach(function (k) {
                if (s[k] > 0) parts.push(k + "=" + s[k]);
            });
            out.text(parts.length ? parts.join(" ") : "no changes needed").css("color", "#28a745");
            vfAdminLoadRdns(serviceId, systemUrl);
        } else {
            out.text((resp && resp.errors) ? resp.errors : "Reconcile failed").css("color", "#dc3545");
        }
    }).fail(function () {
        out.text("Reconcile failed").css("color", "#dc3545");
    });
}

// =============================================================
// Dashboard Tabs
// =============================================================
//
// Switches between the top-level [data-vf-tab] panes (Overview, Power &
// Rebuild, Performance, Network, Manage, Self-Service). Panes not present
// in the DOM (Network/Self-Service are Smarty-gated by $rdnsEnabled /
// $selfServiceMode) simply have no matching button — nothing special to
// handle. Every panel inside a pane keeps its own independent show/hide
// logic (vfServerData, vfLoadTrafficStats, vfRenderLiveStats, etc.) — those
// only ever toggle display on their own element, and a display:block child
// inside a display:none tab pane still renders nothing, so none of that
// code needed to change for the tab redesign.

function vfActivateTab(tabId, updateHash) {
    var pane = document.getElementById(tabId);
    if (!pane) return;

    document.querySelectorAll(".vf-tab-pane").forEach(function (p) {
        var active = p.id === tabId;
        p.style.display = active ? "" : "none";
        p.classList.toggle("vf-tab-pane-active", active);
    });

    document.querySelectorAll("[data-vf-tab]").forEach(function (btn) {
        var active = btn.getAttribute("data-vf-tab") === tabId;
        btn.classList.toggle("vf-tab-active", active);
        btn.setAttribute("aria-selected", active ? "true" : "false");
    });

    // The traffic chart (Performance tab) draws to its canvas as soon as
    // vfLoadTrafficStats' AJAX call resolves — which, on first page load,
    // happens while this tab is still display:none (Overview is the default
    // active tab), so the canvas has zero size and nothing visible gets
    // drawn. vfLoadTrafficStats already binds a debounced window "resize"
    // redraw for actual window-resize events; firing that same event here
    // reuses it to redraw with real dimensions the moment the tab
    // (and therefore the canvas) actually becomes visible. Harmless no-op
    // for tabs without a canvas.
    $(window).trigger("resize");

    if (typeof vfRunLazy === "function") vfRunLazy(pane);

    if (updateHash !== false && history && history.replaceState) {
        history.replaceState(null, "", "#" + tabId);
    }
}

document.addEventListener("click", function (e) {
    var btn = e.target && e.target.closest && e.target.closest("[data-vf-tab]");
    if (!btn) return;
    e.preventDefault();
    vfActivateTab(btn.getAttribute("data-vf-tab"));
    btn.focus();
});

// Left/Right arrow navigation between tab buttons when one has focus.
document.addEventListener("keydown", function (e) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    var current = document.activeElement;
    if (!current || !current.hasAttribute("data-vf-tab")) return;
    var tabs = Array.prototype.slice.call(document.querySelectorAll("[data-vf-tab]"));
    var idx = tabs.indexOf(current);
    if (idx === -1) return;
    var next = e.key === "ArrowRight" ? tabs[(idx + 1) % tabs.length] : tabs[(idx - 1 + tabs.length) % tabs.length];
    e.preventDefault();
    vfActivateTab(next.getAttribute("data-vf-tab"));
    next.focus();
});

(function _vfInitTabs() {
    function init() {
        var hashId = (location.hash || "").replace("#", "");
        var initial = (hashId && document.getElementById(hashId) && document.querySelector("[data-vf-tab='" + hashId + "']"))
            ? hashId
            : "vf-tab-overview";
        if (document.getElementById(initial)) {
            vfActivateTab(initial, false);
        }
    }
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();

// =============================================================
// Live Stats + Filesystem rendering
// =============================================================

// Format a byte count for human display (KB / MB / GB / TB).
function _vfFormatBytes(bytes) {
    if (!isFinite(bytes) || bytes < 0) bytes = 0;
    var units = ["B", "KB", "MB", "GB", "TB", "PB"];
    var u = 0;
    var n = bytes;
    while (n >= 1024 && u < units.length - 1) { n /= 1024; u++; }
    return (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)) + " " + units[u];
}

function vfRenderLiveStats(live, cpuCores) {
    if (!live || (live.cpu === null && live.memoryActualKB === null && live.diskRdBytes === null)) {
        // No remoteState payload — keep the panel hidden. Section nav will
        // skip it because it's display:none.
        return;
    }
    $("#vf-sec-livestats").show();

    // CPU — VirtFusion returns a percentage of total allocated capacity
    // (not per-core), clamped to [0, 100] defensively. The bare percentage
    // alone has no sense of scale — pairing it with the core count it's a
    // percentage OF (matching how Memory always shows both the percentage
    // AND the absolute GB figures) makes "0.9%" read as "0.9% of 4 cores"
    // instead of an unqualified number.
    var cpu = live.cpu;
    var coreLabel = cpuCores > 0 ? ("of " + cpuCores + " core" + (cpuCores === 1 ? "" : "s")) : "load";
    if (cpu === null) {
        $("#vf-live-cpu-pct").text("-");
        $("#vf-live-cpu-bar").css("width", "0%");
        $("#vf-live-cpu-cores").text(coreLabel);
    } else {
        var cpuPct = Math.max(0, Math.min(100, cpu));
        $("#vf-live-cpu-pct").text(cpuPct.toFixed(1) + "%");
        $("#vf-live-cpu-cores").text(coreLabel);
        var cpuBar = $("#vf-live-cpu-bar").css("width", cpuPct + "%");
        cpuBar.removeClass("bg-warning bg-danger");
        if (cpuPct > 90) cpuBar.addClass("bg-danger");
        else if (cpuPct > 70) cpuBar.addClass("bg-warning");
    }

    // Memory — libvirt returns kilobytes. used = actual - unused; pct against actual.
    // "unused" requires the guest's memory-balloon driver to be actively reporting stats;
    // "actual" (allocated) is usually available even when the guest isn't reporting usage.
    var actual = live.memoryActualKB, unused = live.memoryUnusedKB;
    if (actual !== null && unused !== null) {
        var usedKB = Math.max(0, actual - unused);
        var memPct = actual > 0 ? Math.min(100, (usedKB / actual) * 100) : 0;
        $("#vf-live-mem-text").text(_vfFormatBytes(usedKB * 1024) + " / " + _vfFormatBytes(actual * 1024));
        $("#vf-live-mem-pct").text(memPct.toFixed(0) + "%");
        var memBar = $("#vf-live-mem-bar").css("width", memPct + "%");
        memBar.removeClass("bg-warning bg-danger");
        if (memPct > 90) memBar.addClass("bg-danger");
        else if (memPct > 75) memBar.addClass("bg-warning");
    } else if (actual !== null) {
        $("#vf-live-mem-text").text(_vfFormatBytes(actual * 1024) + " allocated");
        $("#vf-live-mem-pct").text("usage not reported by guest");
        $("#vf-live-mem-bar").css("width", "0%").removeClass("bg-warning bg-danger");
    } else {
        $("#vf-live-mem-text").text("-");
        $("#vf-live-mem-pct").text("");
        $("#vf-live-mem-bar").css("width", "0%");
    }

    // Disk I/O — cumulative bytes since boot.
    $("#vf-live-disk-rd").text(live.diskRdBytes === null ? "-" : _vfFormatBytes(live.diskRdBytes));
    $("#vf-live-disk-wr").text(live.diskWrBytes === null ? "-" : _vfFormatBytes(live.diskWrBytes));

    var now = new Date();
    $("#vf-live-updated").text("Updated " + now.toLocaleTimeString());
}

function vfRenderFilesystems(filesystems) {
    var container = $("#vf-fs-container");
    if (container.length === 0) return;
    container.empty();
    if (!Array.isArray(filesystems) || filesystems.length === 0) {
        $("#vf-fs-section").hide();
        return;
    }
    $("#vf-fs-section").show();
    filesystems.forEach(function (fs) {
        var pct = fs.totalBytes > 0 ? Math.min(100, (fs.usedBytes / fs.totalBytes) * 100) : 0;
        var barColor = pct > 90 ? "bg-danger" : (pct > 75 ? "bg-warning" : "");
        // A bare "/" (the common single-mount case) reads as a stray
        // character rather than meaningful info at a glance — spell out the
        // common root case, and show the filesystem type inline (was
        // previously only visible on hover via a title attribute) rather
        // than hidden.
        var label = fs.mountpoint === "/" ? "Root Filesystem" : fs.mountpoint;
        if (fs.type) label += " (" + fs.type + ")";
        var row = $('<div class="vf-fs-row mb-3"></div>');
        var head = $('<div class="d-flex justify-content-between vf-small mb-1"></div>');
        var labelSpan = $('<span class="vf-bold vf-row-label"><svg class="vf-row-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="8" ry="3"></ellipse><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"></path></svg></span>');
        labelSpan.append(document.createTextNode(label));
        head.append(labelSpan);
        head.append($('<span class="text-muted"></span>').text(
            _vfFormatBytes(fs.usedBytes) + " / " + _vfFormatBytes(fs.totalBytes) +
            " (" + pct.toFixed(0) + "%)"
        ));
        row.append(head);
        var bar = $('<div class="progress" style="height:8px;"></div>');
        bar.append($('<div class="progress-bar"></div>').addClass(barColor).css("width", pct + "%"));
        row.append(bar);
        container.append(row);
    });
}

// -------------------------------------------------------------
// Live Stats auto-refresh
// -------------------------------------------------------------
//
// Polls the serverData endpoint every 30 seconds while the Live Stats
// panel is visible AND the page has focus. Pausing on visibilitychange
// avoids hammering the hypervisor when the customer alt-tabs away. The
// underlying serverData call is the same one vfServerData uses, so cache
// hits in client.php (when added) would benefit both paths.

(function _vfLiveStatsRefresh() {
    var REFRESH_MS = 30000;
    var timer = null;
    var serviceId = null, systemUrl = null;

    function tick() {
        if (!serviceId || document.hidden) return;
        var panel = document.getElementById("vf-sec-livestats");
        if (!panel || panel.style.display === "none" || panel.offsetParent === null) return;
        $.ajax({
            type: "GET",
            dataType: "json",
            url: vfUrl(systemUrl, serviceId, "serverData")
        }).done(function (response) {
            if (response && response.success && response.data) {
                vfRenderLiveStats(response.data.live, response.data.cpuRaw);
                vfRenderFilesystems(response.data.live ? response.data.live.filesystems : []);
            }
        });
    }

    // The first vfServerData call (from the inline <script> in overview.tpl)
    // captures the args the panel needs for refresh. We piggyback by walking
    // the DOM for the script's args isn't reliable across themes — instead,
    // expose an init hook the inline script can call.
    window.vfStartLiveStatsRefresh = function (sid, url) {
        serviceId = sid;
        systemUrl = url;
        if (timer) clearInterval(timer);
        timer = setInterval(tick, REFRESH_MS);
    };

    document.addEventListener("visibilitychange", function () {
        // No need to do anything special; tick() short-circuits when hidden.
        if (!document.hidden && serviceId) tick();
    });
})();

// =========================================================================
// VirtFusion 8 features: shared helpers
// =========================================================================

// Lazy tabs: a pane with data-vf-lazy="fnName" calls window[fnName](serviceId, systemUrl)
// the first time it is opened (vfActivateTab), so its panel calls only run when wanted.
var vfLazyLoaded = {};
function vfRunLazy(pane) {
    if (!pane || !window.vfCtx) return;
    var fn = pane.getAttribute("data-vf-lazy");
    if (!fn || vfLazyLoaded[pane.id] || typeof window[fn] !== "function") return;
    vfLazyLoaded[pane.id] = true;
    window[fn](window.vfCtx.serviceId, window.vfCtx.systemUrl);
}

function vfXhrError(xhr, fallback) {
    return (xhr && xhr.responseJSON && xhr.responseJSON.errors) || fallback || "Something went wrong. Please try again.";
}

function vfMoney(quote, amount) {
    var n = Number(amount);
    return (quote.prefix || "") + (Number.isInteger(n) ? n.toLocaleString() : n.toFixed(2)) + (quote.prefix ? "" : " " + (quote.currency || ""));
}

function vfBytes(bytes) {
    var n = Number(bytes) || 0;
    if (n >= 1e12) return (n / 1e12).toFixed(2) + " TB";
    if (n >= 1e9) return (n / 1e9).toFixed(1) + " GB";
    if (n >= 1e6) return (n / 1e6).toFixed(0) + " MB";
    return n ? n + " B" : "-";
}

function vfBtnBusy(btn, busy) {
    if (!btn) return;
    var b = $(btn);
    b.prop("disabled", busy);
    b.find(".vf-btn-spinner").toggle(!!busy);
}

// POST a change; shows the result in alertSel and calls onDone(data) on success.
function vfPost(serviceId, systemUrl, action, data, alertSel, btn, onDone) {
    var alertDiv = $(alertSel);
    vfBtnBusy(btn, true);
    $.ajax({
        type: "POST",
        dataType: "json",
        url: vfUrl(systemUrl, serviceId, action),
        data: data || {}
    }).done(function (response) {
        if (response && response.success) {
            if (response.data && response.data.message) vfShowAlert(alertDiv, "success", response.data.message);
            if (onDone) onDone(response.data || {});
        } else {
            vfShowAlert(alertDiv, "danger", (response && response.errors) || "The request failed.");
        }
    }).fail(function (xhr) {
        vfShowAlert(alertDiv, xhr.status === 429 ? "warning" : "danger", xhr.status === 429 ? "Please wait a moment before trying again." : vfXhrError(xhr));
    }).always(function () {
        vfBtnBusy(btn, false);
    });
}

// Paid actions (on-demand backup, bandwidth this month): raise the invoice, then open it.
function vfBuy(serviceId, systemUrl, action, data, alertSel, btn) {
    vfPost(serviceId, systemUrl, action, data, alertSel, btn, function (res) {
        if (res.url) {
            vfShowAlert($(alertSel), "info", "Invoice #" + res.invoiceId + " created. Opening it now; this is added as soon as it is paid.");
            window.location.href = res.url;
        }
    });
}

// =========================================================================
// Bandwidth: notice on Overview, top-up on Performance
// =========================================================================

function vfApplyTrafficNotice(usedGb, limitGb, serviceId, systemUrl) {
    var box = $("#vf-traffic-notice").hide().removeClass("alert-warning alert-danger");
    if (!(limitGb > 0)) return;
    var pct = usedGb / limitGb * 100;
    if (pct >= 100) {
        box.addClass("alert-danger").text("Your server has used its bandwidth for this month and is slowed down until the next billing month. Add bandwidth in the Performance tab to lift it at once.").show();
    } else if (pct >= 80) {
        box.addClass("alert-warning").text("Your server has used " + Math.floor(pct) + "% of this month's bandwidth. When it runs out the server is slowed down (not suspended); you can add more in the Performance tab.").show();
    }
    vfLoadTopup(serviceId, systemUrl);
}

var vfTopupLoaded = false;
function vfLoadTopup(serviceId, systemUrl) {
    if (vfTopupLoaded || !serviceId) return;
    vfTopupLoaded = true;
    $.ajax({ type: "GET", dataType: "json", url: vfUrl(systemUrl, serviceId, "paidQuote") }).done(function (response) {
        var q = response && response.success ? response.data : null;
        if (!q || !q.traffic) return;
        var sel = $("#vf-topup-tb").empty();
        [1, 2, 3, 5, 10].forEach(function (tb) {
            sel.append($("<option></option>").val(tb).text(tb + " TB - " + vfMoney(q, q.traffic * tb)));
        });
        $("#vf-sec-topup").show();
    });
}

// =========================================================================
// Recovery: rescue mode + ISO
// =========================================================================

function vfLoadRecovery(serviceId, systemUrl) {
    vfLoadRescue(serviceId, systemUrl);
    vfLoadIso(serviceId, systemUrl);
}

function vfLoadRescue(serviceId, systemUrl) {
    $("#vf-rescue-loader").show();
    $.ajax({ type: "GET", dataType: "json", url: vfUrl(systemUrl, serviceId, "rescue") }).done(function (response) {
        if (!response.success) {
            vfShowAlert($("#vf-rescue-alert"), "danger", response.errors || "Unable to load rescue mode.");
            return;
        }
        var r = response.data || {};
        $("#vf-rescue-badge").text(r.active ? "Active" : "Off").toggleClass("vf-badge-awaiting", !!r.active).toggleClass("vf-badge-off", !r.active);
        $("#vf-rescue-on").toggle(!!r.active);
        $("#vf-rescue-off").toggle(!r.active);
        var images = (r.images || []).filter(function (i) { return !i.arch || i.arch === "x86_64"; });
        var sel = $("#vf-rescue-image").empty();
        images.forEach(function (i) { sel.append($("<option></option>").val(i.id).text(i.name)); });
        $("#vf-rescue-image-wrap").toggle(images.length > 1);
        var login = $("#vf-rescue-login").empty().hide();
        if (r.active && r.ssh) {
            [["Address", r.ssh.ip + (r.ssh.port && Number(r.ssh.port) !== 22 ? " port " + r.ssh.port : "")], ["User", r.ssh.user], ["Password", r.ssh.password]].forEach(function (row) {
                login.append($('<div class="d-flex justify-content-between vf-resource-item"></div>')
                    .append($('<span class="vf-bold"></span>').text(row[0]))
                    .append($("<code></code>").text(row[1] || "-")));
            });
            login.show();
        }
        $("#vf-rescue-booting").toggle(!!r.active && !r.ssh);
    }).fail(function (xhr) {
        vfShowAlert($("#vf-rescue-alert"), "danger", vfXhrError(xhr, "Unable to load rescue mode."));
    }).always(function () {
        $("#vf-rescue-loader").hide();
    });
}

function vfRescue(serviceId, systemUrl, start, btn) {
    if (start && !window.confirm("Start rescue mode? Your server restarts into the rescue system now; running services stop until you leave rescue mode.")) return;
    if (!start && !window.confirm("Leave rescue mode? Your server restarts on its own disks.")) return;
    var data = start ? { imageId: $("#vf-rescue-image").val() || "" } : {};
    vfPost(serviceId, systemUrl, start ? "rescueStart" : "rescueEnd", data, "#vf-rescue-alert", btn, function () {
        setTimeout(function () { vfLoadRescue(serviceId, systemUrl); }, start ? 15000 : 5000);
    });
}

function vfLoadIso(serviceId, systemUrl) {
    $("#vf-iso-loader").show();
    $.ajax({ type: "GET", dataType: "json", url: vfUrl(systemUrl, serviceId, "iso") }).done(function (response) {
        if (!response.success) {
            vfShowAlert($("#vf-iso-alert"), "danger", response.errors || "Unable to load ISO images.");
            return;
        }
        var d = response.data || {};
        $("#vf-iso-mounted").toggle(!!d.mounted);
        $("#vf-iso-unmounted").toggle(!d.mounted);
        $("#vf-iso-mounted-name").text(d.mounted ? (d.mounted.name || d.mounted.filename || "ISO") : "");
        var list = d.available || [];
        var sel = $("#vf-iso-select").empty();
        list.forEach(function (i) { sel.append($("<option></option>").val(i.id).text(i.name)); });
        $("#vf-iso-pick").toggle(list.length > 0);
        $("#vf-iso-none").toggle(list.length === 0);
    }).fail(function (xhr) {
        vfShowAlert($("#vf-iso-alert"), "danger", vfXhrError(xhr, "Unable to load ISO images."));
    }).always(function () {
        $("#vf-iso-loader").hide();
    });
}

function vfIso(serviceId, systemUrl, mount, btn) {
    vfPost(serviceId, systemUrl, mount ? "isoMount" : "isoEject", mount ? { isoId: $("#vf-iso-select").val() } : {}, "#vf-iso-alert", btn, function () {
        setTimeout(function () { vfLoadIso(serviceId, systemUrl); }, 4000);
    });
}

// =========================================================================
// Firewall
// =========================================================================

var vfFirewallEnabled = false;
function vfLoadFirewall(serviceId, systemUrl) {
    $("#vf-fw-loader").show();
    $.ajax({ type: "GET", dataType: "json", url: vfUrl(systemUrl, serviceId, "firewall") }).done(function (response) {
        if (!response.success) {
            vfShowAlert($("#vf-fw-alert"), "danger", response.errors || "Unable to load the firewall.");
            return;
        }
        var d = response.data || {};
        vfFirewallEnabled = !!d.enabled;
        $("#vf-fw-badge").text(d.enabled ? "On" : "Off").toggleClass("vf-badge-active", !!d.enabled).toggleClass("vf-badge-off", !d.enabled);
        $("#vf-fw-toggle").toggleClass("btn-primary", !d.enabled).toggleClass("vf-btn-outline-danger", !!d.enabled)
            .find(".vf-btn-label").text(d.enabled ? "Turn firewall off" : "Turn firewall on");
        var tbody = $("#vf-fw-table tbody").empty();
        var rules = d.rules || [];
        if (!rules.length) {
            tbody.append('<tr><td colspan="6" class="text-muted">No rules yet. With no rules the firewall lets everything through.</td></tr>');
        }
        rules.forEach(function (r) {
            var dir = r.direction === "in" ? "Incoming" : (r.direction === "out" ? "Outgoing" : "Both");
            var addr = (r.direction === "out" ? r.destinationAddress : r.sourceAddress) || "Any";
            var tr = $("<tr></tr>").toggleClass("text-muted", r.enabled === false);
            tr.append($("<td></td>").text(dir + " (IPv" + r.ipType + ")"));
            tr.append($("<td></td>").text(r.protocol === "all" ? "Any" : String(r.protocol || "").toUpperCase()));
            tr.append($("<td></td>").text(r.destinationPort || "Any"));
            tr.append($("<td></td>").text(addr));
            tr.append($("<td></td>").text(r.action === "allow" ? "Allow" : (r.action === "reject" ? "Reject" : "Block")));
            var cell = $('<td class="text-right text-nowrap"></td>');
            if (r.locked) {
                cell.append($('<span class="vf-badge vf-badge-info"></span>').text("Provider").attr("title", r.note || "Set by your provider"));
            } else {
                var t = $('<button type="button" class="btn btn-link btn-sm p-0 mr-2"></button>').text(r.enabled === false ? "Enable" : "Disable");
                t.on("click", function () { vfFirewallCall(serviceId, systemUrl, "firewallRuleToggle", { ruleId: r.id, enabled: r.enabled === false ? "1" : "0" }, t); });
                var del = $('<button type="button" class="btn btn-link btn-sm p-0 text-danger">Delete</button>');
                del.on("click", function () { if (window.confirm("Delete this rule?")) vfFirewallCall(serviceId, systemUrl, "firewallRuleDelete", { ruleId: r.id }, del); });
                cell.append(t).append(del);
            }
            tr.append(cell);
            tbody.append(tr);
        });
        $("#vf-fw-body").show();
    }).fail(function (xhr) {
        vfShowAlert($("#vf-fw-alert"), "danger", vfXhrError(xhr, "Unable to load the firewall."));
    }).always(function () {
        $("#vf-fw-loader").hide();
    });
}

function vfFirewallCall(serviceId, systemUrl, action, data, btn) {
    vfPost(serviceId, systemUrl, action, data, "#vf-fw-alert", btn, function () {
        vfLoadFirewall(serviceId, systemUrl);
    });
}

function vfFirewallToggle(serviceId, systemUrl, btn) {
    var turnOn = !vfFirewallEnabled;
    if (!turnOn && !window.confirm("Turn the firewall off? All your rules stop filtering until you turn it back on.")) return;
    vfFirewallCall(serviceId, systemUrl, "firewallToggle", { enabled: turnOn ? "1" : "0" }, btn);
}

function vfFirewallAdd(serviceId, systemUrl, btn) {
    vfFirewallCall(serviceId, systemUrl, "firewallRuleAdd", {
        direction: $("#vf-fw-direction").val(),
        protocol: $("#vf-fw-protocol").val(),
        port: $.trim($("#vf-fw-port").val()),
        source: $.trim($("#vf-fw-source").val()),
        ipType: $("#vf-fw-ip").val(),
        ruleAction: $("#vf-fw-action").val()
    }, btn);
}

// =========================================================================
// Extra storage (Resources panel)
// =========================================================================

function vfLoadDisks(serviceId, systemUrl) {
    $.ajax({ type: "GET", dataType: "json", url: vfUrl(systemUrl, serviceId, "disks") }).done(function (response) {
        if (!response || !response.success) return;
        var extra = (response.data || []).filter(function (d) { return !d.primary && d.status !== "deleting"; });
        if (!extra.length) return;
        $("#vf-res-disks").text(extra.map(function (d) { return d.sizeGb + " GB"; }).join(", "));
        var pending = extra.filter(function (d) { return d.pendingAction; });
        if (pending.length) {
            $("#vf-res-disks-note").text("A storage change is waiting for the server to restart (" + pending.map(function (d) { return d.pendingSizeGb ? "growing to " + d.pendingSizeGb + " GB" : "new disk"; }).join(", ") + "). Shut it down and boot it to apply.").show();
        } else {
            $("#vf-res-disks-note").text("A separate disk inside your server (e.g. /dev/vdb). Format and mount it to use it.").show();
        }
        $("#vf-res-disks-item").show();
    });
}

// =========================================================================
// Extra storage / bandwidth for good (Overview): a WHMCS option upgrade,
// prorated and invoiced by WHMCS, applied once paid (lib/ResourceUpgrade.php)
// =========================================================================

var vfUpg = null;
var vfUpgTimer = null;
var vfUpgSeq = 0;

function vfUpgAmount(key, gb) {
    return key === "bandwidth" ? (gb / 1000) + " TB" : gb + " GB";
}

function vfUpgPer(d) {
    return d.cycleSuffix.charAt(0) === "/" ? d.cycleSuffix : " " + d.cycleSuffix;
}

function vfUpgDate(ymd) {
    var t = new Date(String(ymd) + "T00:00:00");
    return isNaN(t.getTime()) ? String(ymd) : t.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function vfLoadUpgrade(serviceId, systemUrl) {
    $.ajax({ type: "GET", dataType: "json", url: vfUrl(systemUrl, serviceId, "upgradeOptions") }).done(function (response) {
        var d = response && response.success ? response.data : null;
        if (!d || !d.available) return;
        vfUpg = d;
        ["storage", "bandwidth"].forEach(function (key) {
            var a = d.addons[key];
            if (!a) return;
            var left = a.max - a.current;
            var sel = $("#vf-upg-" + key).empty().append($("<option></option>").val(0).text("Nothing added"));
            for (var u = 1; u <= left; u++) {
                sel.append($("<option></option>").val(u).text("+" + vfUpgAmount(key, u * a.unitGb) + " - " + vfMoney(d, u * a.unitPrice) + vfUpgPer(d)));
            }
            sel.prop("disabled", left <= 0);
            var info = (a.current > 0 ? "You have " + vfUpgAmount(key, a.current * a.unitGb) + " extra now. " : "")
                + (left > 0 ? vfMoney(d, a.unitPrice) + vfUpgPer(d) + " per " + vfUpgAmount(key, a.unitGb) + "." : "Your plan's maximum is reached.");
            $("#vf-upg-" + key + "-info").text(info);
            $("#vf-upg-row-" + key).show();
        });
        if (d.pending) {
            var box = $("#vf-upg-pending").empty().show();
            box.append(document.createTextNode("Invoice #" + d.pending.invoiceId + " for an earlier upgrade is waiting for payment. "));
            box.append($("<a></a>").attr("href", (systemUrl || "") + "viewinvoice.php?id=" + encodeURIComponent(d.pending.invoiceId)).text("Pay it"));
            box.append(document.createTextNode(", or choose a different amount below to replace it."));
        }
        $("#vf-sec-upgrade").show();
    });
}

function vfUpgradeChoice() {
    return { storage: Number($("#vf-upg-storage").val()) || 0, bandwidth: Number($("#vf-upg-bandwidth").val()) || 0 };
}

function vfUpgStorageNote(units) {
    var note = $("#vf-upg-storage-note");
    var a = vfUpg && vfUpg.addons.storage;
    if (!units || !a) { note.hide(); return; }
    note.text(a.current > 0
        ? "Your extra disk grows the next time the server is shut down and started again. Then extend its partition and filesystem to use the new space."
        : "It arrives as a second disk (e.g. /dev/vdb) the next time the server is shut down and started again. Format and mount it to use it.").show();
}

function vfUpgradeQuote() {
    if (!vfUpg || !window.vfCtx) return;
    var c = vfUpgradeChoice();
    var btn = $("#vf-upg-btn");
    var out = $("#vf-upg-summary");
    var seq = ++vfUpgSeq;
    clearTimeout(vfUpgTimer);
    btn.prop("disabled", true);
    vfUpgStorageNote(c.storage);
    if (!c.storage && !c.bandwidth) { out.empty(); return; }
    out.text("Working out the price...");
    vfUpgTimer = setTimeout(function () {
        $.ajax({
            type: "GET",
            dataType: "json",
            url: vfUrl(window.vfCtx.systemUrl, window.vfCtx.serviceId, "upgradeQuote") + "&storage=" + c.storage + "&bandwidth=" + c.bandwidth
        }).done(function (r) {
            if (seq !== vfUpgSeq) return;
            if (!r || !r.success) { out.text((r && r.errors) || "The price could not be worked out."); return; }
            var q = r.data;
            out.empty()
                .append($("<div class=\"vf-bold\"></div>").text("Pay today: " + vfMoney(vfUpg, q.payNow) + " (until " + vfUpgDate(q.nextDue) + ")"))
                .append($("<div class=\"text-muted\"></div>").text("Then " + vfMoney(vfUpg, q.recurringIncrease) + vfUpgPer(vfUpg) + " more, with your server's renewal. Added as soon as the invoice is paid."));
            btn.prop("disabled", false);
        }).fail(function (xhr) {
            if (seq === vfUpgSeq) out.text(vfXhrError(xhr, "The price could not be worked out."));
        });
    }, 300);
}

function vfUpgradeOrder(btn) {
    var c = vfUpgradeChoice();
    if (!window.vfCtx || (!c.storage && !c.bandwidth)) return;
    vfBuy(window.vfCtx.serviceId, window.vfCtx.systemUrl, "upgradeOrder", c, "#vf-upg-alert", btn);
}

// =========================================================================
// Admin: migration between hypervisors, backup now
// =========================================================================

function vfAdminPost(serviceId, systemUrl, action, data, out, onDone) {
    $.ajax({ type: "POST", dataType: "json", url: vfUrl(systemUrl, serviceId, action, "admin"), data: data || {} })
        .done(function (r) {
            out.text(r && r.success ? (r.data && r.data.message) || "Done." : (r && r.errors) || "Failed.").css("color", r && r.success ? "#276900" : "#a94442");
            if (r && r.success && onDone) onDone(r.data);
        })
        .fail(function (xhr) { out.text(vfXhrError(xhr, "Failed.")).css("color", "#a94442"); });
}

function vfAdminBackupNow(serviceId, systemUrl, btn) {
    if (!window.confirm("Start a backup of this server now?")) return;
    $(btn).prop("disabled", true);
    vfAdminPost(serviceId, systemUrl, "adminBackupNow", {}, $("#vf-backup-admin-report"));
    setTimeout(function () { $(btn).prop("disabled", false); }, 5000);
}

function vfAdminLoadMigration(serviceId, systemUrl) {
    var box = $("#vf-mig-status");
    $.ajax({ type: "GET", dataType: "json", url: vfUrl(systemUrl, serviceId, "migration", "admin") }).done(function (r) {
        if (!r || !r.success) { box.html('<em class="text-muted"></em>').find("em").text((r && r.errors) || "Unable to load migration options."); return; }
        var d = r.data.destinations || {};
        var st = r.data.status || {};
        box.empty();
        var running = [["hybrid", st.hybrid], ["live", st.live]].filter(function (x) { return x[1] && x[1].active && x[1].migration; });
        running.forEach(function (x) {
            var type = x[0], m = x[1].migration;
            var line = $("<div></div>").text(type.charAt(0).toUpperCase() + type.slice(1) + " migration: " + (m.state || m.status) + (m.progress !== undefined ? " (" + m.progress + "%)" : "") + (m.lastError ? " - " + m.lastError : ""));
            (m.actions || []).filter(function (a) { return ["complete", "revert", "cancel", "retry", "abort", "resume"].indexOf(a) !== -1; }).forEach(function (a) {
                var b = $('<button type="button" class="btn btn-default btn-xs" style="margin-left:6px"></button>').text(a);
                b.on("click", function () {
                    if (!window.confirm("Run '" + a + "' on this migration?")) return;
                    vfAdminPost(serviceId, systemUrl, "migrationAction", { type: type, migrationAction: a }, $("#vf-mig-report"), function () { setTimeout(function () { vfAdminLoadMigration(serviceId, systemUrl); }, 3000); });
                });
                line.append(b);
            });
            box.append(line);
        });
        if (running.length) return;
        if (!d.migratable) { box.append($('<em class="text-muted"></em>').text(d.reason || "This server cannot be migrated right now.")); return; }
        var sel = $("#vf-mig-dest").empty();
        (d.destinations || []).filter(function (h) { return h.available && !h.disabled && !h.maintenance; }).forEach(function (h) {
            sel.append($("<option></option>").val(h.id).text(h.name + " (" + ((h.group && h.group.name) || "group " + (h.group && h.group.id)) + ")"));
        });
        if (!sel.children().length) { box.append('<em class="text-muted">No available destination.</em>'); return; }
        box.append('<em class="text-muted">No migration running.</em>');
        $("#vf-mig-start").show();
    }).fail(function (xhr) { box.text(vfXhrError(xhr, "Unable to load migration options.")); });
}

function vfAdminMigrationStart(serviceId, systemUrl) {
    var dest = $("#vf-mig-dest option:selected").text();
    var type = $("#vf-mig-type").val();
    if (!window.confirm("Start a " + type + " migration to " + dest + "? The customer is emailed.")) return;
    vfAdminPost(serviceId, systemUrl, "migrationStart", { destinationId: $("#vf-mig-dest").val(), type: type }, $("#vf-mig-report"), function () {
        $("#vf-mig-start").hide();
        setTimeout(function () { vfAdminLoadMigration(serviceId, systemUrl); }, 4000);
    });
}
