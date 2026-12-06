<?php

/**
 * Client-area endpoints for the VirtFusion 8.0.0 features: Backup Manager
 * (restore points, restore, paid on-demand backups), paid traffic top-ups,
 * extra storage and bandwidth for good (a WHMCS option upgrade),
 * rescue mode, ISO media, the firewall and the server's disks.
 *
 * Included by client.php after its session check, for the actions listed in
 * CLIENT_FEATURE_ACTIONS; same guards and response shape as client.php:
 * ownership on every call, POST + same-origin + a rate limit on every change,
 * and an Active service for anything that changes the server or bills.
 *
 * @var WHMCS\Module\Server\VirtFusionDirect\Module $vf
 * @var string $action
 */

use WHMCS\Database\Capsule;
use WHMCS\Module\Server\VirtFusionDirect\Features;
use WHMCS\Module\Server\VirtFusionDirect\PaidActions;
use WHMCS\Module\Server\VirtFusionDirect\ResourceUpgrade;

if (! defined('WHMCS')) {
    exit('This file cannot be accessed directly');
}

$features = new Features;

/** Guards for one call; returns the owned, provisioned service id. */
$guard = function (bool $change = false, int $rateWindow = 0) use ($vf, $action): int {
    if ($change) {
        $vf->requirePost();
        $vf->requireSameOrigin();
    }
    $serviceID = (int) $vf->validateServiceID(true);
    if (! $vf->validateUserOwnsService($serviceID)) {
        $vf->output(['success' => false, 'errors' => 'service <> owner mismatch'], true, true, 403);
    }
    $vf->requireProvisionedService($serviceID);
    if ($change) {
        $vf->requireServiceStatus($serviceID, ['Active']);
    }
    if ($rateWindow > 0) {
        $vf->requireRateLimit($action . ':' . $serviceID, $rateWindow);
    }

    return $serviceID;
};

/** Send a Features result: its data on success, else the panel's reason with a fitting status. */
$respond = function (array $r, $data = null) use ($vf): void {
    if ($r['ok']) {
        $vf->output(['success' => true, 'data' => $data ?? $r['data']], true, true, 200);
    }
    $code = (int) ($r['code'] ?? 500);
    $vf->output(['success' => false, 'errors' => (string) ($r['error'] ?? 'The request failed.')], true, true, $code >= 400 && $code < 500 ? $code : 502);
};

$post = fn (string $key, $default = null) => $_POST[$key] ?? $default;
$owner = fn (int $serviceID): int => (int) Capsule::table('tblhosting')->where('id', $serviceID)->value('userid');
$invoiceUrl = fn (int $invoiceId): string => rtrim((string) \WHMCS\Config\Setting::getValue('SystemURL'), '/') . '/viewinvoice.php?id=' . $invoiceId;

switch ($action) {

    // ---------------------------------------------------------------- Backups

    case 'backups':
        $serviceID = $guard();
        $points = $features->backups($serviceID);
        if (! $points['ok']) {
            $respond($points);
        }
        $jobs = $features->backupJobs($serviceID, 3);
        // Only a server with a backup plan is backed up on a schedule, and can take a paid
        // on-demand backup; without one the panel would refuse it after the customer paid.
        $plan = $features->backupPlan($serviceID);
        $hasPlan = $plan['ok'] ? $plan['plan'] !== null : null;
        $respond($points, [
            'points' => $points['data'],
            'jobs' => $jobs['ok'] ? $jobs['data'] : [],
            'hasPlan' => $hasPlan,
            'quote' => $hasPlan ? PaidActions::quote($serviceID, $owner($serviceID)) : null,
        ]);
        break;

    case 'backupRestore':
        $serviceID = $guard(true, 300);
        if (strtoupper(trim((string) $post('confirm', ''))) !== 'RESTORE') {
            $vf->output(['success' => false, 'errors' => 'Type RESTORE to confirm.'], true, true, 400);
        }
        $respond($features->restoreBackup($serviceID, (string) $post('disk', ''), (int) $post('chainId', -1), (int) $post('timestamp', 0)), ['message' => 'Restore started. Your server will be unavailable until it finishes.']);
        break;

    case 'backupBuy':
        $serviceID = $guard(true, 10);
        $plan = $features->backupPlan($serviceID);
        if (! $plan['ok'] || $plan['plan'] === null) {
            $vf->output(['success' => false, 'errors' => $plan['ok'] ? 'Backups are not set up for this server. Please contact support.' : 'Please try again in a moment.'], true, true, $plan['ok'] ? 409 : 503);
        }
        $r = PaidActions::create($serviceID, $owner($serviceID), 'backup');
        $r['ok']
            ? $vf->output(['success' => true, 'data' => ['invoiceId' => $r['invoiceId'], 'url' => $invoiceUrl($r['invoiceId'])]], true, true, 200)
            : $vf->output(['success' => false, 'errors' => $r['error']], true, true, 400);
        break;

    // ------------------------------------------------------ Traffic top-ups

    case 'paidQuote':
        $serviceID = $guard();
        $vf->output(['success' => true, 'data' => PaidActions::quote($serviceID, $owner($serviceID))], true, true, 200);
        break;

    case 'trafficBuy':
        $serviceID = $guard(true, 10);
        $tb = (int) $post('tb', 0);
        if ($tb < 1 || $tb > 20) {
            $vf->output(['success' => false, 'errors' => 'Choose between 1 and 20 TB.'], true, true, 400);
        }
        // An unlimited allowance cannot take a traffic block; never bill for one.
        $server = $features->serviceCall($serviceID, 'GET', '');
        if (! $server['ok'] || (int) ($server['data']['traffic']['public']['currentPeriod']['limit'] ?? 0) <= 0) {
            $vf->output(['success' => false, 'errors' => 'This server has no bandwidth limit to extend.'], true, true, 400);
        }
        $r = PaidActions::create($serviceID, $owner($serviceID), 'traffic', $tb);
        $r['ok']
            ? $vf->output(['success' => true, 'data' => ['invoiceId' => $r['invoiceId'], 'url' => $invoiceUrl($r['invoiceId'])]], true, true, 200)
            : $vf->output(['success' => false, 'errors' => $r['error']], true, true, 400);
        break;

    // ------------------------------------------------------------ Rescue mode

    case 'rescue':
        $serviceID = $guard();
        $respond($features->rescue($serviceID));
        break;

    case 'rescueStart':
        $serviceID = $guard(true, 30);
        $image = (int) $post('imageId', 0);
        $respond($features->startRescue($serviceID, $image > 0 ? $image : null), ['message' => 'Rescue mode is starting. Your server restarts into the rescue system; the login appears here (and by email) once it has booted.']);
        break;

    case 'rescueEnd':
        $serviceID = $guard(true, 30);
        $respond($features->endRescue($serviceID), ['message' => 'Leaving rescue mode. Your server restarts on its own disks.']);
        break;

    // -------------------------------------------------------------- ISO media

    case 'iso':
        $serviceID = $guard();
        $respond($features->iso($serviceID));
        break;

    case 'isoMount':
        $serviceID = $guard(true, 15);
        $respond($features->mountIso($serviceID, (int) $post('isoId', 0)), ['message' => 'ISO mounted. Restart the server to boot from it.']);
        break;

    case 'isoEject':
        $serviceID = $guard(true, 15);
        $respond($features->ejectIso($serviceID), ['message' => 'ISO ejected. The server boots from its disk again.']);
        break;

    // --------------------------------------------------------------- Firewall

    case 'firewall':
        $serviceID = $guard();
        $respond($features->firewall($serviceID));
        break;

    case 'firewallToggle':
        $serviceID = $guard(true, 10);
        $on = (string) $post('enabled', '') === '1';
        $respond($features->setFirewall($serviceID, $on), ['message' => $on ? 'Firewall enabled.' : 'Firewall disabled.']);
        break;

    case 'firewallRuleAdd':
        $serviceID = $guard(true, 3);
        $respond($features->addFirewallRule($serviceID, [
            'direction' => $post('direction'), 'protocol' => $post('protocol'), 'action' => $post('ruleAction'),
            'ipType' => $post('ipType'), 'port' => $post('port'), 'source' => $post('source'),
        ]), ['message' => 'Rule added.']);
        break;

    case 'firewallRuleToggle':
        $serviceID = $guard(true, 2);
        $respond($features->setFirewallRuleEnabled($serviceID, (int) $post('ruleId', 0), (string) $post('enabled', '') === '1'), ['message' => 'Rule updated.']);
        break;

    case 'firewallRuleDelete':
        $serviceID = $guard(true, 2);
        $respond($features->deleteFirewallRule($serviceID, (int) $post('ruleId', 0)), ['message' => 'Rule removed.']);
        break;

    case 'firewallApply':
        $serviceID = $guard(true, 10);
        $respond($features->applyFirewall($serviceID), ['message' => 'Rules applied.']);
        break;

    // ------------------------------- Extra storage / bandwidth for good (upgrade)

    case 'upgradeOptions':
        $serviceID = $guard();
        $vf->output(['success' => true, 'data' => ResourceUpgrade::options($serviceID)], true, true, 200);
        break;

    case 'upgradeQuote':
        $serviceID = $guard();
        $add = ['storage' => $_GET['storage'] ?? 0, 'bandwidth' => $_GET['bandwidth'] ?? 0];
        $r = ResourceUpgrade::quote($serviceID, $add);
        $r['ok']
            ? $vf->output(['success' => true, 'data' => $r], true, true, 200)
            : $vf->output(['success' => false, 'errors' => $r['error']], true, true, 400);
        break;

    case 'upgradeOrder':
        $serviceID = $guard(true, 10);
        $r = ResourceUpgrade::order($serviceID, ['storage' => $post('storage', 0), 'bandwidth' => $post('bandwidth', 0)]);
        $r['ok']
            ? $vf->output(['success' => true, 'data' => ['invoiceId' => $r['invoiceId'], 'url' => $invoiceUrl($r['invoiceId'])]], true, true, 200)
            : $vf->output(['success' => false, 'errors' => $r['error']], true, true, 400);
        break;

    // ------------------------------------------------------------------ Disks

    case 'disks':
        $serviceID = $guard();
        $respond($features->disks($serviceID));
        break;
}
