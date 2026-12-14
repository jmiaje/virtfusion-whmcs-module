<?php

/**
 * Staff endpoints for the VirtFusion 8.0.0 features: migration between
 * hypervisors, an on-demand backup, the server's disks and the control server's
 * health. Included by admin.php after adminOnly(); changes need POST + same origin.
 *
 * @var WHMCS\Module\Server\VirtFusionDirect\Module $vf
 * @var string $action
 */

use WHMCS\Module\Server\VirtFusionDirect\Features;

if (! defined('WHMCS')) {
    exit('This file cannot be accessed directly');
}

$features = new Features;
$change = function () use ($vf): void {
    $vf->requirePost();
    $vf->requireSameOrigin();
};
$respond = function (array $r, $data = null) use ($vf): void {
    if ($r['ok']) {
        $vf->output(['success' => true, 'data' => $data ?? $r['data']], true, true, 200);
    }
    $code = (int) ($r['code'] ?? 500);
    $vf->output(['success' => false, 'errors' => (string) ($r['error'] ?? 'The request failed.')], true, true, $code >= 400 && $code < 500 ? $code : 502);
};

switch ($action) {

    case 'migration':
        $serviceID = (int) $vf->validateServiceID(true);
        $dest = $features->migrationDestinations($serviceID);
        $status = $features->migrationStatus($serviceID);
        $respond($dest, ['destinations' => $dest['data'], 'status' => $status['data']]);
        break;

    case 'migrationStart':
        $change();
        $serviceID = (int) $vf->validateServiceID(true);
        $type = ($_POST['type'] ?? '') === 'live' ? 'live' : 'hybrid';
        $respond($features->startMigration($serviceID, $type, (int) ($_POST['destinationId'] ?? 0)), ['message' => ucfirst($type) . ' migration queued.']);
        break;

    case 'migrationAction':
        $change();
        $serviceID = (int) $vf->validateServiceID(true);
        $type = ($_POST['type'] ?? '') === 'live' ? 'live' : 'hybrid';
        $respond($features->migrationAction($serviceID, $type, preg_replace('/[^a-z]/', '', (string) ($_POST['migrationAction'] ?? ''))), ['message' => 'Migration action queued.']);
        break;

    case 'adminBackupNow':
        $change();
        $serviceID = (int) $vf->validateServiceID(true);
        $respond($features->startBackup($serviceID), ['message' => 'Backup started.']);
        break;

    case 'adminDisks':
        $serviceID = (int) $vf->validateServiceID(true);
        $respond($features->disks($serviceID));
        break;

    case 'controlStatus':
        $respond($features->controlStatus());
        break;
}
