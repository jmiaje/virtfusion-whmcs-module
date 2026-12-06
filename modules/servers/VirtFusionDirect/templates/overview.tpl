<link href="{$systemURL}modules/servers/VirtFusionDirect/templates/css/module.css?v={$smarty.now}" rel="stylesheet">
<script src="{$systemURL}modules/servers/VirtFusionDirect/templates/js/module.js?v={$smarty.now}"></script>
<script>window.vfCtx = { serviceId: '{$serviceid}', systemUrl: '{$systemURL}' };</script>

{if $serviceStatus eq 'Active'}

<div class="vf-dashboard">

    {* Hypervisor maintenance banner — populated by vfServerData. Hidden by
       default; surfaces only when hypervisor.maintenance=true so the customer
       knows operations may be unavailable. *}
    <div id="vf-maintenance-banner" class="alert alert-warning mb-3" style="display:none;">
        <strong>Hypervisor maintenance.</strong>
        Your server's hypervisor is currently in maintenance. Some operations may be temporarily unavailable.
    </div>

    {* Dashboard header — server identity, status, and the actions a customer
       reaches for first (console, SSO login, screenshot-safe masking). Stays
       visible across every tab below instead of living in its own scrolled-to
       panel. *}
    <div class="vf-dash-header panel card panel-default mb-2">
        <div class="panel-body card-body p-4">
            <div class="vf-dash-header-row">
                <div class="vf-dash-title">
                    <h3 class="m-0">{$product|escape:'htmlall'}</h3>
                    <span id="vf-status-badge" class="vf-badge"></span>
                </div>
                <div class="vf-dash-quick-actions">
                    {* Disabled by default (fail-closed) until vfApplyVncState()
                       confirms data.vncEnabled from the first serverData load — avoids a
                       flash of an enabled-looking button before we actually know. *}
                    <button id="vf-vnc-button" onclick="vfOpenVnc('{$serviceid}','{$systemURL}')" type="button" class="btn btn-primary btn-sm d-flex align-items-center vf-vnc-open-btn" title="Checking VNC status…" disabled>
                        <span id="vf-vnc-spinner" class="spinner-border spinner-border-sm vf-spinner-margin vf-vnc-open-spinner" style="display:none;"></span>
                        Open Console
                    </button>
                    <button id="vf-mask-ips-btn" type="button" class="btn btn-sm vf-btn-outline-secondary vf-mask-ips-btn" onclick="vfToggleIpMask()" title="Hide IPs and rDNS hostnames for screenshots">
                        <span id="vf-mask-ips-label">Mask Sensitive</span>
                    </button>
                </div>
            </div>

            <div id="vf-login-error" class="alert alert-danger mt-2 mb-0" style="display:none;"></div>
            <div id="vf-vnc-alert" class="alert mt-2 mb-0 vf-vnc-open-alert" style="display: none;"></div>
            {* De-emphasized on purpose — everything a customer needs should be
               doable from this panel; direct control panel access is a
               fallback, not a primary action, so it's a plain text link (still
               a real <button> — .btn-link keeps it a proper form control so
               the loading/disabled state in vfLoginAsServerOwner() still
               works — not a styled button) tucked into the small-print line
               rather than sitting in the header's main action row.
               Client-facing copy never names the underlying platform — it's
               always "Control Panel" or the branded "Optimus VMS Panel". *}
            <p class="mb-0 mt-2 vf-small text-muted">
                Prefer to use the VMS Control Panel directly?
                <button id="vf-login-button" onclick="vfLoginAsServerOwner('{$serviceid}','{$systemURL}',true)" type="button" class="btn btn-link btn-sm p-0 align-baseline">
                    <span id="vf-login-button-spinner" class="spinner-border spinner-border-sm vf-spinner-margin" style="display:none;"></span>
                    Login to Control Panel
                </button>
                (opens in a new tab). Trouble? <a href="#" onclick="vfLoginAsServerOwner('{$serviceid}','{$systemURL}',false); return false;">Open in this tab instead</a>.
            </p>

            {* Meta chips — populated by JS once server data loads. Holds the
               data-center chip (flag + city), OS chip, and lifetime chip. *}
            <div id="vf-overview-meta" class="vf-overview-meta mt-3" style="display:none;">
                <span id="vf-data-location" class="vf-meta-chip" style="display:none;"></span>
                <span id="vf-data-os" class="vf-meta-chip" style="display:none;"></span>
                <span id="vf-data-created" class="vf-meta-chip vf-meta-chip-muted" style="display:none;"></span>
            </div>
        </div>
    </div>

    {* Tab strip. Network/Self-Service tabs are Smarty-gated so they never
       render (and never appear as sidebar deep-links) when the feature is
       off for this product/install — mirrors the {if} gates their panels
       already used before the redesign. *}
    <div class="vf-tabs" role="tablist" aria-label="Server management sections">
        <button type="button" class="vf-tab vf-tab-active" role="tab" id="vf-tabbtn-overview" data-vf-tab="vf-tab-overview" aria-selected="true" aria-controls="vf-tab-overview">Overview</button>
        <button type="button" class="vf-tab" role="tab" id="vf-tabbtn-power" data-vf-tab="vf-tab-power" aria-selected="false" aria-controls="vf-tab-power">Power &amp; Rebuild</button>
        <button type="button" class="vf-tab" role="tab" id="vf-tabbtn-performance" data-vf-tab="vf-tab-performance" aria-selected="false" aria-controls="vf-tab-performance">Performance</button>
        <button type="button" class="vf-tab" role="tab" id="vf-tabbtn-vnc" data-vf-tab="vf-tab-vnc" aria-selected="false" aria-controls="vf-tab-vnc">VNC</button>
        <button type="button" class="vf-tab" role="tab" id="vf-tabbtn-network" data-vf-tab="vf-tab-network" aria-selected="false" aria-controls="vf-tab-network">Network</button>
        <button type="button" class="vf-tab" role="tab" id="vf-tabbtn-backups" data-vf-tab="vf-tab-backups" aria-selected="false" aria-controls="vf-tab-backups">Backups</button>
        <button type="button" class="vf-tab" role="tab" id="vf-tabbtn-recovery" data-vf-tab="vf-tab-recovery" aria-selected="false" aria-controls="vf-tab-recovery">Recovery</button>
        <button type="button" class="vf-tab" role="tab" id="vf-tabbtn-firewall" data-vf-tab="vf-tab-firewall" aria-selected="false" aria-controls="vf-tab-firewall">Firewall</button>
        <button type="button" class="vf-tab" role="tab" id="vf-tabbtn-manage" data-vf-tab="vf-tab-manage" aria-selected="false" aria-controls="vf-tab-manage">Manage</button>
        {if $selfServiceMode > 0}
        <button type="button" class="vf-tab" role="tab" id="vf-tabbtn-selfservice" data-vf-tab="vf-tab-selfservice" aria-selected="false" aria-controls="vf-tab-selfservice">Self-Service</button>
        {/if}
    </div>

    {* ============================= Overview tab ============================= *}
    <div class="vf-tab-pane vf-tab-pane-active" id="vf-tab-overview" role="tabpanel" aria-labelledby="vf-tabbtn-overview">

        {* Bandwidth notice: shown by vfApplyTrafficNotice() from 80% of the month's allowance. *}
        <div id="vf-traffic-notice" class="alert mb-2" style="display:none;"></div>

        {* Server Overview Panel *}
        <div id="vf-sec-overview" class="panel card panel-default mb-2">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">Server Overview</h3>
            </div>
            <div class="panel-body card-body p-4">
                {* Shown instead of everything below when mod_virtfusion_direct.server_id
                   isn't set yet (order accepted, VF server not created) — the normal
                   state for the first minute or two after checkout. *}
                <div id="vf-provisioning-notice" class="alert alert-info" style="display:none;">
                    <strong>Your server is being set up.</strong> This usually only takes a few minutes. This page will update automatically once it's ready — feel free to refresh.
                </div>
                {* Shown once a VF server exists but the OS build hasn't finished yet
                   (actively queued/building — nothing for the customer to do but wait). *}
                <div id="vf-building-notice" class="alert alert-info" style="display:none;">
                    <strong>Your server is still being built<span id="vf-building-state"></span>.</strong> Power and rebuild actions are unavailable until the build completes.
                </div>
                {* Shown when the server was allocated but no OS has ever been
                   installed (e.g. checkout didn't collect one) — actionable by
                   the customer, so it links straight to the Rebuild panel
                   (relabelled "Set Up Your Server" for this case; see
                   vfApplyProvisioningState in module.js) instead of leaving
                   them stuck needing the VirtFusion panel to pick an OS. *}
                <div id="vf-needs-setup-notice" class="alert alert-info" style="display:none;">
                    <strong>Your server needs an operating system installed.</strong>
                    <a href="#" onclick="vfActivateTab('vf-tab-power'); return false;">Choose one now</a> to finish setting up your server.
                </div>
                {* Shown when VirtFusion reports the build itself failed. *}
                <div id="vf-build-failed-notice" class="alert alert-danger" style="display:none;">
                    <strong>Server build failed.</strong>
                    <a href="#" onclick="vfActivateTab('vf-tab-power'); return false;">Try installing an operating system again</a>, or contact support if this keeps happening.
                </div>
                <div id="vf-server-info-loader-container">
                    <div id="vf-server-info-loader">
                        <div class="vf-overview-cols">
                            <div class="vf-overview-col">
                                <div class="vf-skeleton vf-skeleton-line vf-skeleton-line-medium"></div>
                                <div class="vf-skeleton vf-skeleton-line vf-skeleton-line-short"></div>
                            </div>
                            <div class="vf-overview-col">
                                <div class="vf-skeleton vf-skeleton-line vf-skeleton-line-medium"></div>
                                <div class="vf-skeleton vf-skeleton-line vf-skeleton-line-short"></div>
                            </div>
                        </div>
                    </div>
                </div>
                <script>vfServerData('{$serviceid}', '{$systemURL}');</script>
                <div id="vf-server-info-error">
                    <div class="alert alert-warning mb-0">Information unavailable. Try again later.</div>
                </div>

                {* Memory/CPU/Storage/Traffic deliberately live only in the Resources
                   panel below (and Traffic/Filesystem get real progress bars there) —
                   showing the same four numbers twice in adjacent panels was pure
                   duplication, not two different views of anything. This section stays
                   focused on server identity: name + hostname in the heading block
                   above, IPv4/IPv6 in the grid below, reusing the Resources panel's
                   own row markup (.vf-resource-item, bold label left / value right)
                   so the two panels look and feel consistent.

                   The 2-column split (.vf-overview-cols, plain flexbox) lives on an
                   INNER div, not on #vf-server-info itself — vfServerData() toggles
                   #vf-server-info via jQuery .show()/.hide(), which sets an inline
                   style="display: block" that would silently override any
                   display:flex/grid placed directly on that same element (inline
                   styles beat any class rule). Same reason Resources' own .row/
                   .col-md-6 split lives on an inner div under #vf-resources-panel,
                   not on the toggled panel element itself. *}
                <div id="vf-server-info" class="mb-2">
                  <div class="vf-overview-cols">
                    <div class="vf-overview-col">
                        <div class="vf-resource-item mb-3">
                            <div class="d-flex justify-content-between mb-1">
                                <span class="vf-bold vf-row-label"><svg class="vf-row-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="14" rx="2"></rect><path d="M8 21h8M12 17v4"></path></svg>Name</span>
                                <span class="text-right">
                                    {* View mode (default) — plain text + pencil icon. Switches to the
                                       input row below only when the customer clicks to edit, so a
                                       field they're not touching doesn't look like an open text box. *}
                                    <div class="vf-inline-edit" id="vf-rename-view">
                                        <span class="vf-inline-edit-value vf-sensitive" id="vf-rename-display"></span>
                                        <button type="button" class="vf-inline-edit-btn" id="vf-rename-edit-btn" title="Edit name" aria-label="Edit name">
                                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>
                                        </button>
                                    </div>
                                    <div class="vf-rename-row" id="vf-rename-edit-row" style="display:none;">
                                        <input type="text" id="vf-rename-input" class="form-control form-control-sm vf-rename-input-field vf-sensitive" maxlength="63" placeholder="Server name">
                                        <button id="vf-randomise-btn" onclick="vfShowNameDropdown('{$serviceid}','{$systemURL}')" type="button" class="btn btn-sm vf-btn-outline-secondary vf-rename-btn-randomise" title="Randomise">&#x21bb;</button>
                                        <button id="vf-rename-save" onclick="vfRenameServer('{$serviceid}','{$systemURL}')" type="button" class="btn btn-sm btn-primary vf-rename-btn-save">Save</button>
                                        <button id="vf-rename-cancel" type="button" class="btn btn-sm btn-link vf-rename-btn-cancel">Cancel</button>
                                    </div>
                                    <div id="vf-name-dropdown" style="display:none;"></div>
                                    <div id="vf-rename-alert" class="mt-1" style="display:none;"></div>
                                </span>
                            </div>
                        </div>
                        <div class="vf-resource-item mb-3">
                            <div class="d-flex justify-content-between mb-1">
                                <span class="vf-bold vf-row-label"><svg class="vf-row-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16v16H4z"></path><path d="M4 9h16M9 9v11"></path></svg>Hostname</span>
                                <span class="vf-sensitive" id="vf-data-server-hostname"></span>
                            </div>
                        </div>
                    </div>
                    <div class="vf-overview-col">
                        <div class="vf-resource-item mb-3">
                            <div class="d-flex justify-content-between mb-1">
                                <span class="vf-bold vf-row-label"><svg class="vf-row-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="M3 12h18M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18Z"></path></svg>IPv4</span>
                                <span id="vf-data-server-ipv4"></span>
                            </div>
                        </div>
                        <div class="vf-resource-item mb-3">
                            <div class="d-flex justify-content-between mb-1">
                                <span class="vf-bold vf-row-label"><svg class="vf-row-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="M3 12h18M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18Z"></path></svg>IPv6</span>
                                <span id="vf-data-server-ipv6"></span>
                            </div>
                            {* Shown instead of a bare "-" when no IPv6 is assigned — same
                               "maybe available" vs. "not assigned" message the Network tab
                               uses, see vfRenderNetworkInfo()'s ipv6BlocksExist handling. *}
                            <div id="vf-data-server-ipv6-empty" class="vf-small text-muted" style="display:none;"></div>
                        </div>
                    </div>
                  </div>
                </div>
            </div>
        </div>

        {* Resources Panel — populated by JS after server data loads *}
        <div id="vf-resources-panel" class="panel card panel-default mb-2" style="display: none;">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">Resources</h3>
            </div>
            <div class="panel-body card-body p-4">
                <div class="row">
                    <div class="col-md-6">
                        <div class="vf-resource-item mb-3">
                            <div class="d-flex justify-content-between mb-1">
                                <span class="vf-bold vf-row-label"><svg class="vf-row-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"></rect><path d="M9 9h6v6H9z"></path></svg>Memory</span>
                                <span id="vf-res-memory"></span>
                            </div>
                        </div>
                        <div class="vf-resource-item mb-3">
                            <div class="d-flex justify-content-between mb-1">
                                <span class="vf-bold vf-row-label"><svg class="vf-row-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="1"></rect><path d="M2 9h4M2 15h4M18 9h4M18 15h4M9 2v4M15 2v4M9 18v4M15 18v4"></path></svg>CPU Cores</span>
                                <span id="vf-res-cpu"></span>
                            </div>
                        </div>
                        <div class="vf-resource-item mb-3">
                            <div class="d-flex justify-content-between mb-1">
                                <span class="vf-bold vf-row-label"><svg class="vf-row-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="8" ry="3"></ellipse><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"></path></svg>Storage</span>
                                <span id="vf-res-storage"></span>
                            </div>
                        </div>
                        <div class="vf-resource-item mb-3" id="vf-res-disks-item" style="display:none;">
                            <div class="d-flex justify-content-between mb-1">
                                <span class="vf-bold vf-row-label"><svg class="vf-row-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="8" ry="3"></ellipse><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 11v8c0 1.7 3.6 3 8 3s8-1.3 8-3v-8"></path></svg>Extra storage</span>
                                <span id="vf-res-disks"></span>
                            </div>
                            <div id="vf-res-disks-note" class="vf-small text-muted" style="display:none;"></div>
                        </div>
                    </div>
                    <div class="col-md-6">
                        <div class="vf-resource-item mb-3">
                            <div class="d-flex justify-content-between mb-1">
                                <span class="vf-bold vf-row-label"><svg class="vf-row-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17V3M7 3 4 6M7 3l3 3"></path><path d="M17 7v14M17 21l3-3M17 21l-3-3"></path></svg>Traffic</span>
                                <span id="vf-res-traffic"></span>
                            </div>
                            <div class="progress" style="height: 8px;">
                                <div id="vf-res-traffic-bar" class="progress-bar" role="progressbar" style="width: 0%"></div>
                            </div>
                        </div>

                        {* Filesystem usage grouped with Traffic (not a separate
                           section below) — both are the same kind of metric,
                           "how much of my quota am I using," just for different
                           resources. Only renders when qemu-guest-agent is
                           running on the guest; vfRenderFilesystems() shows or
                           hides this based on whether remoteState.agent.fsinfo
                           came back populated. *}
                        <div id="vf-fs-section" class="mt-3" style="display:none;">
                            <div id="vf-fs-container" class="mt-1"></div>
                            <p class="vf-small text-muted mt-1 mb-0">Reported by qemu-guest-agent inside the VM. Install <code>qemu-guest-agent</code> if no filesystems show.</p>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        {* Extra storage / bandwidth for good: a WHMCS option upgrade (lib/ResourceUpgrade.php).
           WHMCS prorates it to the next due date, invoices it, and applies it once paid.
           Hidden when the plan offers neither add-on or the service is not Active. *}
        <div id="vf-sec-upgrade" class="panel card panel-default mb-2" style="display:none;">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">Add storage or bandwidth</h3>
            </div>
            <div class="panel-body card-body p-4">
                <p class="vf-small text-muted mb-3">Added to your server for good and billed with it from now on. Today you pay only for the rest of the current billing period.</p>
                <div id="vf-upg-alert" class="alert" style="display:none;"></div>
                <div id="vf-upg-pending" class="alert alert-info vf-small" style="display:none;"></div>
                <div class="vf-upg-row" id="vf-upg-row-storage" style="display:none;">
                    <div>
                        <div class="vf-bold">Extra NVMe storage</div>
                        <div class="vf-small text-muted" id="vf-upg-storage-info"></div>
                    </div>
                    <select id="vf-upg-storage" class="form-control form-control-sm" aria-label="Extra NVMe storage to add" onchange="vfUpgradeQuote()"></select>
                </div>
                <div class="vf-upg-row" id="vf-upg-row-bandwidth" style="display:none;">
                    <div>
                        <div class="vf-bold">Extra monthly bandwidth</div>
                        <div class="vf-small text-muted" id="vf-upg-bandwidth-info"></div>
                    </div>
                    <select id="vf-upg-bandwidth" class="form-control form-control-sm" aria-label="Extra monthly bandwidth to add" onchange="vfUpgradeQuote()"></select>
                </div>
                <div id="vf-upg-summary" class="vf-small mt-3" aria-live="polite"></div>
                <div id="vf-upg-storage-note" class="vf-small text-muted mt-2" style="display:none;"></div>
                <div class="mt-3">
                    <button type="button" id="vf-upg-btn" class="btn btn-primary btn-sm d-flex align-items-center" disabled onclick="vfUpgradeOrder(this)">
                        <span class="spinner-border spinner-border-sm vf-spinner-margin vf-btn-spinner" style="display:none;"></span>
                        Continue to payment
                    </button>
                </div>
            </div>
        </div>

    </div>

    {* ========================= Power & Rebuild tab ========================= *}
    <div class="vf-tab-pane" id="vf-tab-power" role="tabpanel" aria-labelledby="vf-tabbtn-power" style="display:none;">

        {* Mirrors the Overview tab's provisioning/building/build-failed
           notices (see vfApplyProvisioningState in module.js) — Power and
           Rebuild buttons are disabled for the same underlying reason, so a
           customer landing directly on this tab still gets an explanation
           instead of just greyed-out buttons. *}
        <div id="vf-power-disabled-notice" class="alert alert-info mb-2" style="display:none;"></div>

        {* Rebuild progress banner — shown here (not Overview) since this is
           where the rebuild action that drives it lives. *}
        <div id="vf-action-progress" style="display:none;">
            <div class="spinner-border spinner-border-sm text-light"></div>
            <span id="vf-action-progress-text"></span>
            <span id="vf-action-progress-timer" class="ml-auto" style="margin-left:auto;"></span>
        </div>

        {* Power Management Panel *}
        <div id="vf-sec-power" class="panel card panel-default mb-2">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">Power Management</h3>
            </div>
            <div class="panel-body card-body p-4">
                <div id="vf-power-alert" class="alert" style="display: none;"></div>
                <div class="row">
                    <div class="col-12">
                        <div class="vf-power-buttons">
                            <button id="vf-power-boot" onclick="vfPowerAction('{$serviceid}','{$systemURL}','boot')" type="button" class="btn btn-success vf-btn-power">
                                <span class="vf-btn-spinner spinner-border spinner-border-sm" style="display:none;"></span>
                                Start
                            </button>
                            <button id="vf-power-restart" onclick="vfPowerAction('{$serviceid}','{$systemURL}','restart')" type="button" class="btn btn-warning vf-btn-power">
                                <span class="vf-btn-spinner spinner-border spinner-border-sm" style="display:none;"></span>
                                Restart
                            </button>
                            <button id="vf-power-shutdown" onclick="vfPowerAction('{$serviceid}','{$systemURL}','shutdown')" type="button" class="btn btn-info vf-btn-power">
                                <span class="vf-btn-spinner spinner-border spinner-border-sm" style="display:none;"></span>
                                Shutdown
                            </button>
                            <button id="vf-power-poweroff" onclick="vfPowerAction('{$serviceid}','{$systemURL}','poweroff')" type="button" class="btn btn-danger vf-btn-power">
                                <span class="vf-btn-spinner spinner-border spinner-border-sm" style="display:none;"></span>
                                Force Off
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        {* Rebuild Panel — also doubles as the first-time "install an OS"
           flow for a server that was created but never built (e.g. checkout
           didn't collect an initial OS, or that first build failed). Both
           cases hit the exact same VirtFusion endpoint
           (POST /servers/{id}/build) — vfApplyProvisioningState() in
           module.js only relabels this panel and toggles which alert shows;
           the underlying vfRebuildServer() action is unchanged. *}
        <div id="vf-sec-rebuild" class="panel card panel-default mb-2">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0"><span id="vf-rebuild-title">Rebuild Server</span></h3>
            </div>
            <div class="panel-body card-body p-4">
                <div id="vf-rebuild-alert" class="alert" style="display: none;"></div>
                <div id="vf-rebuild-intro" class="alert alert-info" style="display:none;">
                    Choose an operating system below to finish setting up your server.
                </div>
                <div id="vf-rebuild-warning" class="alert alert-warning">
                    <strong>Warning:</strong> Rebuilding your server will erase all data on the server and reinstall the operating system. This action cannot be undone.
                </div>

                {* Collapsed by default for a genuine rebuild (destructive — an
                   extra deliberate click before the full form even appears is
                   worth the friction here) — vfApplyProvisioningState() shows
                   the form immediately instead when the server has never been
                   built, where this IS the primary reason the customer is on
                   this tab and there's nothing to lose yet. *}
                <div id="vf-rebuild-trigger-row">
                    <button id="vf-rebuild-trigger-btn" onclick="vfShowRebuildForm()" type="button" class="btn btn-danger">
                        Rebuild Now
                    </button>
                </div>

                <div id="vf-rebuild-form" style="display:none;">
                    <input type="hidden" id="vf-rebuild-os" value="">
                    <div class="form-group mb-3">
                        <label for="vf-rebuild-hostname">Hostname</label>
                        <input type="text" id="vf-rebuild-hostname" class="form-control" placeholder="e.g. vps1.example.com" maxlength="253">
                        <small class="form-text text-muted" id="vf-rebuild-hostname-hint"></small>
                    </div>
                    <div class="form-group mb-3">
                        <label>Operating System</label>
                        <input type="text" id="vf-os-search" class="form-control vf-os-search" placeholder="Search templates...">
                    </div>
                    <div id="vf-os-gallery-loader" class="mb-3">
                        <div class="vf-skeleton" style="height:120px;"></div>
                    </div>
                    <div id="vf-os-gallery" class="mb-3" style="display:none;"></div>
                    <div id="vf-os-details" class="mb-3" style="display:none;"></div>
                    <div class="form-group mb-3">
                        <label>SSH Key <span class="text-muted">(optional)</span></label>
                        <select id="vf-rebuild-ssh" class="form-control mb-2">
                            <option value="">No SSH key</option>
                        </select>
                        <textarea id="vf-rebuild-ssh-paste" class="form-control" rows="2" placeholder="…or paste a new public key (ssh-ed25519, ssh-rsa, ecdsa-sha2-…)"></textarea>
                    </div>
                    <div class="vf-power-buttons">
                        <button id="vf-rebuild-button" onclick="vfRebuildServer('{$serviceid}','{$systemURL}')" type="button" class="btn btn-danger text-uppercase d-flex align-items-center">
                            <span id="vf-rebuild-spinner" class="spinner-border spinner-border-sm vf-spinner-margin" style="display:none;"></span>
                            <span id="vf-rebuild-btn-label">Rebuild Server</span>
                        </button>
                        <button id="vf-rebuild-form-cancel" onclick="vfHideRebuildForm()" type="button" class="btn btn-link">Cancel</button>
                    </div>
                </div>
                <script>vfLoadOsTemplates('{$serviceid}', '{$systemURL}'); vfLoadRebuildSshKeys('{$serviceid}', '{$systemURL}');</script>
            </div>
        </div>

    </div>

    {* ============================ Performance tab =========================== *}
    <div class="vf-tab-pane" id="vf-tab-performance" role="tabpanel" aria-labelledby="vf-tabbtn-performance" style="display:none;">

        {* Traffic Panel — last N months of monthly aggregates from VF. *}
        <div id="vf-sec-traffic" class="panel card panel-default mb-2" style="display:none;">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">Traffic</h3>
            </div>
            <div class="panel-body card-body p-4">
                <div id="vf-traffic-chart-section">
                    <canvas id="vf-traffic-chart" style="width:100%; height:240px;"></canvas>
                    <div class="row mt-3 text-center">
                        <div class="col-4"><small class="text-muted">This Period Used</small><div id="vf-traffic-used" class="vf-bold">-</div></div>
                        <div class="col-4"><small class="text-muted">Period Limit</small><div id="vf-traffic-limit" class="vf-bold">-</div></div>
                        <div class="col-4"><small class="text-muted">Remaining</small><div id="vf-traffic-remaining" class="vf-bold">-</div></div>
                    </div>
                </div>
                <script>
                if (typeof vfLoadTrafficStats === 'function') {
                    vfLoadTrafficStats('{$serviceid}', '{$systemURL}');
                }
                </script>
            </div>
        </div>

        {* Extra bandwidth for this month: a one-off traffic block, billed on an invoice and
           added when it is paid. Hidden for unmetered servers and when no price is set. *}
        <div id="vf-sec-topup" class="panel card panel-default mb-2" style="display:none;">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">Need more bandwidth this month?</h3>
            </div>
            <div class="panel-body card-body p-4">
                <p class="vf-small text-muted mb-3">Add bandwidth to the current month only; it ends with the month. It is added as soon as the invoice is paid, and lifts any slowdown at once. For more every month, use <strong>Add storage or bandwidth</strong> on the Overview tab.</p>
                <div id="vf-topup-alert" class="alert" style="display:none;"></div>
                <div class="form-inline" style="gap:8px;">
                    <select id="vf-topup-tb" class="form-control form-control-sm"></select>
                    <button type="button" class="btn btn-primary btn-sm d-flex align-items-center" onclick="vfBuy('{$serviceid}','{$systemURL}','trafficBuy',{ tb: $('#vf-topup-tb').val() },'#vf-topup-alert',this)">
                        <span class="spinner-border spinner-border-sm vf-spinner-margin vf-btn-spinner" style="display:none;"></span>
                        Buy
                    </button>
                </div>
            </div>
        </div>

        {* Live Stats Panel — CPU, memory, disk I/O sourced from VirtFusion's
           ?remoteState=true introspection (libvirt + qemu-agent). Hidden by default;
           surfaces only when the upstream call returns a remoteState block. Auto-
           refreshes every 30s; refresh stops when this tab isn't active to keep
           hypervisor load proportional to actual customer attention. *}
        <div id="vf-sec-livestats" class="panel card panel-default mb-2" style="display:none;">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">
                    Live Stats
                    <small class="text-muted vf-livestats-updated" id="vf-live-updated" style="float:right; font-size:11px; font-weight:normal;"></small>
                </h3>
            </div>
            <div class="panel-body card-body p-4">
                <div class="row">
                    <div class="col-md-4 mb-3">
                        <div class="vf-bold mb-2">CPU</div>
                        <div class="vf-live-gauge">
                            <div class="vf-live-bar"><div id="vf-live-cpu-bar" class="vf-live-bar-fill" style="width:0%;"></div></div>
                            <div class="d-flex justify-content-between vf-small mt-1">
                                <span id="vf-live-cpu-pct">-</span>
                                <span id="vf-live-cpu-cores" class="text-muted">load</span>
                            </div>
                        </div>
                    </div>
                    <div class="col-md-4 mb-3">
                        <div class="vf-bold mb-2">Memory</div>
                        <div class="vf-live-gauge">
                            <div class="vf-live-bar"><div id="vf-live-mem-bar" class="vf-live-bar-fill" style="width:0%;"></div></div>
                            <div class="d-flex justify-content-between vf-small mt-1">
                                <span id="vf-live-mem-text">-</span>
                                <span id="vf-live-mem-pct" class="text-muted">-</span>
                            </div>
                        </div>
                    </div>
                    <div class="col-md-4 mb-3">
                        <div class="vf-bold mb-2">Disk I/O <small class="text-muted">(since boot)</small></div>
                        <div class="d-flex justify-content-between vf-small">
                            <span class="text-muted">Read</span>
                            <span id="vf-live-disk-rd">-</span>
                        </div>
                        <div class="d-flex justify-content-between vf-small mt-1">
                            <span class="text-muted">Write</span>
                            <span id="vf-live-disk-wr">-</span>
                        </div>
                    </div>
                </div>
            </div>
        </div>

    </div>

    {* ================================ VNC tab ================================ *}
    <div class="vf-tab-pane" id="vf-tab-vnc" role="tabpanel" aria-labelledby="vf-tabbtn-vnc" style="display:none;">

        <div id="vf-sec-vnc" class="panel card panel-default mb-2">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">
                    VNC Console
                    <span id="vf-vnc-status-badge" class="vf-badge" style="float:right;"></span>
                </h3>
            </div>
            <div class="panel-body card-body p-4">
                <p class="vf-small text-muted mb-3">Virtual Network Computing (VNC) lets you connect to your server as if you were sitting in front of it — useful for troubleshooting or installing from mounted media. Enable it below, then open the console.</p>
                <div id="vf-vnc-tab-alert" class="alert vf-vnc-open-alert" style="display:none;"></div>

                <div id="vf-vnc-disabled-panel">
                    <button id="vf-vnc-enable-btn" onclick="vfToggleVncTab('{$serviceid}','{$systemURL}',true)" type="button" class="btn btn-primary d-flex align-items-center">
                        <span id="vf-vnc-enable-spinner" class="spinner-border spinner-border-sm vf-spinner-margin" style="display:none;"></span>
                        Enable VNC Access
                    </button>
                </div>

                <div id="vf-vnc-enabled-panel" style="display:none;">
                    {* No IP/Port/Password shown here on purpose — direct
                       external VNC client login is blocked at the network
                       level for this install, so exposing the plaintext
                       password would serve no purpose except risk. The
                       browser console below is the only supported way in. *}
                    <div class="vf-power-buttons">
                        <button id="vf-vnc-open-btn" onclick="vfOpenVnc('{$serviceid}','{$systemURL}')" type="button" class="btn btn-primary d-flex align-items-center vf-vnc-open-btn">
                            <span id="vf-vnc-open-spinner" class="spinner-border spinner-border-sm vf-spinner-margin vf-vnc-open-spinner" style="display:none;"></span>
                            Open Console
                        </button>
                        <button id="vf-vnc-disable-btn" onclick="vfToggleVncTab('{$serviceid}','{$systemURL}',false)" type="button" class="btn vf-btn-outline-danger d-flex align-items-center">
                            <span id="vf-vnc-disable-spinner" class="spinner-border spinner-border-sm vf-spinner-margin" style="display:none;"></span>
                            Disable VNC Access
                        </button>
                    </div>
                </div>
                {* No lazy-load script here — unlike Reverse DNS/Self-Service,
                   this tab's only state (enabled/disabled) is already
                   carried by data.vncEnabled on the regular serverData
                   response (see vfApplyVncState in module.js), so it's
                   already correct the moment the page loads, no matter
                   which tab is active. *}
            </div>
        </div>

    </div>

    {* =============================== Network tab ============================ *}
    <div class="vf-tab-pane" id="vf-tab-network" role="tabpanel" aria-labelledby="vf-tabbtn-network" style="display:none;">

        {* Network Panel — interface identity + per-IP detail, populated by
           vfRenderNetworkInfo() from the same serverData call the Overview
           tab uses (see networkDetail in ServerResource::process()). *}
        <div id="vf-sec-network" class="panel card panel-default mb-2">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">Network</h3>
            </div>
            <div class="panel-body card-body p-4">
                <div class="row mb-3">
                    <div class="col-md-6">
                        <div class="row p-1">
                            <div class="col-xs-4 col-4 text-right vf-bold">Interface:</div>
                            <div class="col-xs-8 col-8" id="vf-net-interface"></div>
                        </div>
                        <div class="row p-1">
                            <div class="col-xs-4 col-4 text-right vf-bold">MAC:</div>
                            <div class="col-xs-8 col-8" id="vf-net-mac"></div>
                        </div>
                    </div>
                    <div class="col-md-6">
                        <div class="row p-1">
                            <div class="col-xs-4 col-4 text-right vf-bold">Type:</div>
                            <div class="col-xs-8 col-8" id="vf-net-type"></div>
                        </div>
                        <div class="row p-1">
                            <div class="col-xs-4 col-4 text-right vf-bold">Speed:</div>
                            <div class="col-xs-8 col-8"><span id="vf-net-speed-in"></span> in / <span id="vf-net-speed-out"></span> out</div>
                        </div>
                    </div>
                </div>

                <h5 class="vf-bold mb-2">IPv4 Addresses</h5>
                <div class="table-responsive mb-4">
                    <table class="table table-sm">
                        <thead>
                            <tr><th>Address</th><th>Gateway</th><th>Netmask</th><th>Resolvers</th><th>RDNS</th></tr>
                        </thead>
                        <tbody id="vf-net-ipv4-table"></tbody>
                    </table>
                </div>

                <h5 class="vf-bold mb-2">IPv6</h5>
                <div id="vf-net-ipv6-section"></div>
            </div>
        </div>

        {if $rdnsEnabled}
        {* Reverse DNS Panel *}
        <div id="vf-sec-rdns" class="panel card panel-default mb-2">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">Reverse DNS</h3>
            </div>
            <div class="panel-body card-body p-4">
                <p class="vf-small text-muted mb-3">Set a custom PTR record for each assigned IP. Forward DNS (A/AAAA) for the hostname must already resolve to the IP before the PTR can be saved.</p>
                <div id="vf-rdns-alert" class="alert" style="display:none;"></div>
                <div id="vf-rdns-list">
                    <div class="vf-skeleton vf-skeleton-line vf-skeleton-line-medium"></div>
                    <div class="vf-skeleton vf-skeleton-line vf-skeleton-line-medium"></div>
                </div>
                <script>
                if (typeof vfLoadRdns === 'function') {
                    vfLoadRdns('{$serviceid}', '{$systemURL}');
                }
                </script>
            </div>
        </div>
        {/if}

    </div>

    {* ================================ Manage tab ============================= *}
    <div class="vf-tab-pane" id="vf-tab-manage" role="tabpanel" aria-labelledby="vf-tabbtn-manage" style="display:none;">

        {* Manage Panel *}
        <div id="vf-sec-manage" class="panel card panel-default mb-2">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">Manage</h3>
            </div>
            <div class="panel-body card-body p-4">
                <div class="row">
                    {if $serverHostname}
                    <div class="col-12">
                        <div id="vf-password-reset-error" class="alert alert-danger">Oops! Something went wrong. Try again later.</div>
                        <div id="vf-password-reset-success" class="alert alert-success">
                            <div class="mb-2 font-weight-bold">Your new login credentials. These will only be displayed once.</div>
                            <div class="font-weight-bold">Email: <span class="font-weight-normal" id="vf-data-user-email"></span></div>
                            <div class="font-weight-bold">Password: <span class="font-weight-normal" id="vf-data-user-password"></span></div>
                        </div>
                        <p class="pt-0">Alternatively you may directly access the control panel at <a target="_blank" href="https://{$serverHostname|escape:'htmlall'}">{$serverHostname|escape:'htmlall'}</a></p>
                        <button id="vf-password-reset-button" onclick="vfUserPasswordReset('{$serviceid}','{$systemURL}')" type="button" class="btn btn-primary text-uppercase d-flex align-items-center">
                            <div id="vf-password-reset-button-spinner" class="spinner-border spinner-border-sm text-light vf-spinner-margin"></div>
                            Reset Login Credentials
                        </button>
                    </div>
                    {/if}
                    <div class="col-12">
                        <hr>
                        <div id="vf-server-password-alert" class="alert" style="display:none;"></div>
                        <p class="vf-small text-muted">Reset the server's root password. The new password will be copied to your clipboard automatically.</p>
                        <button id="vf-server-password-btn" onclick="vfResetServerPassword('{$serviceid}','{$systemURL}')" type="button" class="btn btn-warning text-uppercase d-flex align-items-center">
                            <span id="vf-server-password-spinner" class="spinner-border spinner-border-sm vf-spinner-margin" style="display:none;"></span>
                            Reset Server Password
                        </button>
                    </div>
                    <div class="col-12">
                        <hr>
                        <h5 class="vf-bold">SSH Keys</h5>
                        <p class="vf-small text-muted mb-2">Manage the SSH keys offered during server rebuilds. Adding or removing a key here does not affect a currently-running server — it only changes what's available the next time you rebuild.</p>
                        <div id="vf-sshkeys-alert" class="alert" style="display:none;"></div>
                        <div id="vf-sshkeys-loader"><div class="spinner-border spinner-border-sm"></div></div>
                        <div id="vf-sshkeys-list" class="mb-3"></div>
                        <div class="form-group mb-2">
                            <label class="vf-small mb-1">Add a new key</label>
                            <input type="text" id="vf-sshkey-name" class="form-control form-control-sm mb-2" placeholder="Name (e.g. laptop, work desktop)" maxlength="64">
                            <textarea id="vf-sshkey-paste" class="form-control" rows="2" placeholder="ssh-ed25519 AAAA... or ssh-rsa AAAA..."></textarea>
                        </div>
                        <button id="vf-sshkey-add-btn" onclick="vfAddSshKey('{$serviceid}','{$systemURL}')" type="button" class="btn btn-primary btn-sm d-flex align-items-center">
                            <span id="vf-sshkey-add-spinner" class="spinner-border spinner-border-sm vf-spinner-margin" style="display:none;"></span>
                            Add Key
                        </button>
                        <script>
                        if (typeof vfLoadSshKeysManage === 'function') {
                            vfLoadSshKeysManage('{$serviceid}', '{$systemURL}');
                        }
                        </script>
                    </div>
                    {* Backups moved to their own tab (Backup Manager restore points). *}
                </div>
            </div>
        </div>

    </div>

    {* ============================== Backups tab ============================== *}
    <div class="vf-tab-pane" id="vf-tab-backups" role="tabpanel" aria-labelledby="vf-tabbtn-backups" style="display:none;" data-vf-lazy="vfLoadBackups">
        <div id="vf-sec-backups" class="panel card panel-default mb-2">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">Backups</h3>
            </div>
            <div class="panel-body card-body p-4">
                <p id="vf-backups-intro-plan" class="vf-small text-muted mb-3" style="display:none;">Your server is backed up on a schedule. Restore it to any point below, or take an extra backup now (for example before a big change).</p>
                <p id="vf-backups-intro-none" class="vf-small text-muted mb-3" style="display:none;">Your server has no scheduled backups. Keep your own copies of anything important, and contact support if you would like backups added.</p>
                <div id="vf-backups-alert" class="alert" style="display:none;"></div>
                <div id="vf-backups-jobs" class="mb-3" style="display:none;"></div>
                <div id="vf-backup-buy-wrap" style="display:none;">
                    <div class="d-flex flex-wrap align-items-center mb-3" style="gap:10px;">
                        <button id="vf-backup-buy-btn" type="button" class="btn btn-primary btn-sm d-flex align-items-center" onclick="vfBuy('{$serviceid}','{$systemURL}','backupBuy',null,'#vf-backups-alert',this)">
                            <span class="spinner-border spinner-border-sm vf-spinner-margin vf-btn-spinner" style="display:none;"></span>
                            Back up now <span id="vf-backup-buy-price" class="ml-1"></span>
                        </button>
                        <span class="vf-small text-muted">Billed once; the backup starts as soon as the invoice is paid.</span>
                    </div>
                </div>
                <div id="vf-backups-loader"><div class="spinner-border spinner-border-sm"></div></div>
                <div id="vf-backups-empty" class="text-muted" style="display:none;">No backups yet.</div>
                <div class="table-responsive">
                    <table id="vf-backups-table" class="table table-sm vf-table" style="display:none;">
                        <thead><tr><th>Date</th><th>Type</th><th>Size</th><th></th></tr></thead>
                        <tbody></tbody>
                    </table>
                </div>
            </div>
        </div>
    </div>

    {* ============================== Recovery tab ============================= *}
    <div class="vf-tab-pane" id="vf-tab-recovery" role="tabpanel" aria-labelledby="vf-tabbtn-recovery" style="display:none;" data-vf-lazy="vfLoadRecovery">
        <div id="vf-sec-rescue" class="panel card panel-default mb-2">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">Rescue mode <span id="vf-rescue-badge" class="vf-badge" style="float:right;"></span></h3>
            </div>
            <div class="panel-body card-body p-4">
                <p class="vf-small text-muted mb-3">Locked out, or the server won't boot? Rescue mode restarts it into a small Linux system with your disks attached, so you can fix files, reset a firewall or copy data off. Leave rescue mode to boot normally again.</p>
                <div id="vf-rescue-alert" class="alert" style="display:none;"></div>
                <div id="vf-rescue-loader"><div class="spinner-border spinner-border-sm"></div></div>
                <div id="vf-rescue-off" style="display:none;">
                    <div class="form-inline mb-2" id="vf-rescue-image-wrap" style="display:none;">
                        <label class="vf-small mr-2" for="vf-rescue-image">Rescue system</label>
                        <select id="vf-rescue-image" class="form-control form-control-sm"></select>
                    </div>
                    <button type="button" class="btn btn-warning btn-sm d-flex align-items-center" onclick="vfRescue('{$serviceid}','{$systemURL}',true,this)">
                        <span class="spinner-border spinner-border-sm vf-spinner-margin vf-btn-spinner" style="display:none;"></span>
                        Start rescue mode
                    </button>
                </div>
                <div id="vf-rescue-on" style="display:none;">
                    <p class="vf-small text-muted mb-2">Work in the rescue system from the VNC console (VNC tab), or over SSH with the login below where its address is reachable.</p>
                    <div id="vf-rescue-login" class="vf-rescue-login mb-3" style="display:none;"></div>
                    <p id="vf-rescue-booting" class="vf-small text-muted" style="display:none;">The rescue system is starting. The login appears here (and is emailed to you) once it has booted.</p>
                    <button type="button" class="btn vf-btn-outline-danger btn-sm d-flex align-items-center" onclick="vfRescue('{$serviceid}','{$systemURL}',false,this)">
                        <span class="spinner-border spinner-border-sm vf-spinner-margin vf-btn-spinner" style="display:none;"></span>
                        Leave rescue mode
                    </button>
                </div>
            </div>
        </div>

        <div id="vf-sec-iso" class="panel card panel-default mb-2">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">ISO image</h3>
            </div>
            <div class="panel-body card-body p-4">
                <p class="vf-small text-muted mb-3">Boot your server from an installer or tool image. Mount it, restart the server, and use the VNC console to work with it. Eject it to boot from your disk again.</p>
                <div id="vf-iso-alert" class="alert" style="display:none;"></div>
                <div id="vf-iso-loader"><div class="spinner-border spinner-border-sm"></div></div>
                <div id="vf-iso-mounted" style="display:none;">
                    <p class="mb-2">Mounted: <strong id="vf-iso-mounted-name"></strong></p>
                    <button type="button" class="btn vf-btn-outline-danger btn-sm d-flex align-items-center" onclick="vfIso('{$serviceid}','{$systemURL}',false,this)">
                        <span class="spinner-border spinner-border-sm vf-spinner-margin vf-btn-spinner" style="display:none;"></span>
                        Eject ISO
                    </button>
                </div>
                <div id="vf-iso-unmounted" style="display:none;">
                    <div id="vf-iso-none" class="text-muted" style="display:none;">No ISO images are available for your server. Contact support if you need one.</div>
                    <div id="vf-iso-pick" class="form-inline" style="display:none; gap:8px;">
                        <select id="vf-iso-select" class="form-control form-control-sm"></select>
                        <button type="button" class="btn btn-primary btn-sm d-flex align-items-center" onclick="vfIso('{$serviceid}','{$systemURL}',true,this)">
                            <span class="spinner-border spinner-border-sm vf-spinner-margin vf-btn-spinner" style="display:none;"></span>
                            Mount
                        </button>
                    </div>
                </div>
            </div>
        </div>
    </div>

    {* ============================== Firewall tab ============================= *}
    <div class="vf-tab-pane" id="vf-tab-firewall" role="tabpanel" aria-labelledby="vf-tabbtn-firewall" style="display:none;" data-vf-lazy="vfLoadFirewall">
        <div id="vf-sec-firewall" class="panel card panel-default mb-2">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">Firewall <span id="vf-fw-badge" class="vf-badge" style="float:right;"></span></h3>
            </div>
            <div class="panel-body card-body p-4">
                <p class="vf-small text-muted mb-3">Filter traffic before it reaches your server. Rules run top to bottom; the first one that matches decides. Rules marked <em>Provider</em> are set by us and can't be changed.</p>
                <div id="vf-fw-alert" class="alert" style="display:none;"></div>
                <div id="vf-fw-loader"><div class="spinner-border spinner-border-sm"></div></div>
                <div id="vf-fw-body" style="display:none;">
                    <div class="d-flex flex-wrap mb-3" style="gap:8px;">
                        <button id="vf-fw-toggle" type="button" class="btn btn-sm d-flex align-items-center" onclick="vfFirewallToggle('{$serviceid}','{$systemURL}',this)">
                            <span class="spinner-border spinner-border-sm vf-spinner-margin vf-btn-spinner" style="display:none;"></span>
                            <span class="vf-btn-label"></span>
                        </button>
                        <button type="button" class="btn btn-default btn-sm d-flex align-items-center" onclick="vfFirewallCall('{$serviceid}','{$systemURL}','firewallApply',null,this)">
                            <span class="spinner-border spinner-border-sm vf-spinner-margin vf-btn-spinner" style="display:none;"></span>
                            Re-apply rules
                        </button>
                    </div>
                    <div class="table-responsive">
                        <table id="vf-fw-table" class="table table-sm vf-table">
                            <thead><tr><th>Direction</th><th>Protocol</th><th>Port</th><th>Address</th><th>Action</th><th></th></tr></thead>
                            <tbody></tbody>
                        </table>
                    </div>
                    <h5 class="vf-bold mt-3">Add a rule</h5>
                    <div class="form-row">
                        <div class="col-6 col-md-2 mb-2"><select id="vf-fw-direction" class="form-control form-control-sm"><option value="in">Incoming</option><option value="out">Outgoing</option></select></div>
                        <div class="col-6 col-md-2 mb-2"><select id="vf-fw-protocol" class="form-control form-control-sm"><option value="tcp">TCP</option><option value="udp">UDP</option><option value="icmp">ICMP</option><option value="all">Any</option></select></div>
                        <div class="col-6 col-md-2 mb-2"><input id="vf-fw-port" class="form-control form-control-sm" placeholder="Port, e.g. 443" maxlength="11"></div>
                        <div class="col-6 col-md-3 mb-2"><input id="vf-fw-source" class="form-control form-control-sm" placeholder="Address (any if empty)" maxlength="49"></div>
                        <div class="col-6 col-md-1 mb-2"><select id="vf-fw-ip" class="form-control form-control-sm"><option value="4">IPv4</option><option value="6">IPv6</option></select></div>
                        <div class="col-6 col-md-2 mb-2"><select id="vf-fw-action" class="form-control form-control-sm"><option value="allow">Allow</option><option value="deny">Block</option></select></div>
                    </div>
                    <button type="button" class="btn btn-primary btn-sm d-flex align-items-center" onclick="vfFirewallAdd('{$serviceid}','{$systemURL}',this)">
                        <span class="spinner-border spinner-border-sm vf-spinner-margin vf-btn-spinner" style="display:none;"></span>
                        Add rule
                    </button>
                </div>
            </div>
        </div>
    </div>
    {if $selfServiceMode > 0}
    {* ============================= Self-Service tab ========================== *}
    <div class="vf-tab-pane" id="vf-tab-selfservice" role="tabpanel" aria-labelledby="vf-tabbtn-selfservice" style="display:none;">

        {* Self Service — Billing & Usage Panel *}
        <div id="vf-selfservice-panel" class="panel card panel-default mb-2" style="display: none;">
            <div class="panel-heading card-header">
                <h3 class="panel-title card-title m-0">Billing & Usage</h3>
            </div>
            <div class="panel-body card-body p-4">
                <div id="vf-selfservice-alert" class="alert" style="display: none;"></div>
                <div id="vf-selfservice-loader" class="d-flex align-items-center justify-content-center" style="min-height: 60px;">
                    <div class="spinner-border spinner-border-sm"></div>
                </div>
                <div id="vf-selfservice-content" style="display: none;">
                    <div class="row mb-3">
                        <div class="col-md-6">
                            <h5 class="vf-bold">Credit Balance</h5>
                            <div class="h4 mb-3" id="vf-ss-credit-balance">-</div>
                        </div>
                        <div class="col-md-6">
                            <h5 class="vf-bold">Add Credit</h5>
                            <div class="input-group mb-2">
                                <input type="number" id="vf-ss-credit-amount" class="form-control" placeholder="Amount" min="1" step="1">
                                <div class="input-group-append input-group-btn">
                                    <button id="vf-ss-add-credit-btn" onclick="vfAddCredit('{$serviceid}','{$systemURL}')" type="button" class="btn btn-primary">
                                        <span id="vf-ss-add-credit-spinner" class="spinner-border spinner-border-sm" style="display:none;"></span>
                                        Add Credit
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                    <h5 class="vf-bold">Usage Breakdown</h5>
                    <div class="table-responsive">
                        <table class="table table-sm table-striped">
                            <thead>
                                <tr>
                                    <th>Description</th>
                                    <th class="text-right">Cost</th>
                                </tr>
                            </thead>
                            <tbody id="vf-ss-usage-table">
                                <tr><td colspan="2" class="text-muted">Loading...</td></tr>
                            </tbody>
                        </table>
                    </div>
                </div>
                <script>vfLoadSelfServiceUsage('{$serviceid}', '{$systemURL}');</script>
            </div>
        </div>

    </div>
    {/if}

</div>

{elseif $serviceStatus eq 'Suspended'}

<div class="panel card panel-default mb-2">
    <div class="panel-heading card-header">
        <h3 class="panel-title card-title m-0">Service Suspended</h3>
    </div>
    <div class="panel-body card-body p-4">
        <div class="alert alert-danger mb-0">
            Your service is currently suspended. Please contact support or pay any outstanding invoices to restore access.
        </div>
    </div>
</div>

{/if}

{* Billing Overview - Always visible *}
<div id="vf-sec-billing" class="panel card panel-default mb-2">
    <div class="panel-heading card-header">
        <h3 class="panel-title card-title m-0">Billing Overview</h3>
    </div>
    <div class="panel-body card-body">
        <div class="row">
            <div class="col-lg-6">
                <div class="row p-2">
                    <div class="col-xs-6 col-6 text-right vf-bold">Product:</div>
                    <div class="col-xs-6 col-6">{$groupname|escape:'htmlall'} - {$product|escape:'htmlall'}</div>
                </div>
                <div class="row p-2">
                    <div class="col-xs-6 col-6 text-right vf-bold">{$LANG.recurringamount}:</div>
                    <div class="col-xs-6 col-6">{$recurringamount|escape:'htmlall'}</div>
                </div>
                <div class="row p-2">
                    <div class="col-xs-6 col-6 text-right vf-bold">{$LANG.orderbillingcycle}:</div>
                    <div class="col-xs-6 col-6">{$billingcycle|escape:'htmlall'}</div>
                </div>
            </div>
            <div class="col-lg-6">
                <div class="row p-2">
                    <div class="col-xs-6 col-6 text-right vf-bold">{$LANG.clientareahostingregdate}:</div>
                    <div class="col-xs-6 col-6">{$regdate|escape:'htmlall'}</div>
                </div>
                <div class="row p-2">
                    <div class="col-xs-6 col-6 text-right vf-bold">{$LANG.clientareahostingnextduedate}:</div>
                    <div class="col-xs-6 col-6">{$nextduedate|escape:'htmlall'}</div>
                </div>
                <div class="row p-2">
                    <div class="col-xs-6 col-6 text-right vf-bold">{$LANG.orderpaymentmethod}:</div>
                    <div class="col-xs-6 col-6">{$paymentmethod|escape:'htmlall'}</div>
                </div>
            </div>
        </div>
    </div>
</div>
