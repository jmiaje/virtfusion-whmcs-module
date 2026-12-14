<?php

namespace WHMCS\Module\Server\VirtFusionDirect;

/**
 * VirtFusion 8.0.0 server features: Backup Manager, rescue mode, ISO media, the
 * per-interface firewall, extra disks, traffic blocks, migration and the control
 * server's health. One thin method per panel call, shared by client.php (customer),
 * admin.php (staff), the hooks (paid actions) and ModuleFunctions (extra disks).
 *
 * RETURN SHAPE
 * ------------
 * Every call returns ['ok' => bool, 'code' => int, 'data' => mixed, 'error' => ?string].
 * 'data' is the response's "data" member when it has one, else the whole body;
 * 'error' is the panel's own message (msg or errors[]) so callers can show why.
 *
 * Nothing here checks who is asking. Ownership, CSRF, rate limits and "only the
 * provider's own rules are locked" style guards live in client.php / admin.php;
 * the one exception is the firewall, where unlocked-only is enforced here too
 * because a locked rule is the provider's (e.g. the port 25 block).
 */
class Features extends Module
{
    /** Primary interface for firewall calls ("primary", "secondary" or a 10-digit tag). */
    public const FIREWALL_INTERFACE = 'primary';

    /** One VirtFusion call for a WHMCS service, resolved to its server. */
    public function serviceCall(int $serviceID, string $method, string $path, ?array $body = null): array
    {
        $ctx = $this->resolveServiceContext($serviceID);
        if (! $ctx) {
            return ['ok' => false, 'code' => 404, 'data' => null, 'error' => 'Server not found for this service.'];
        }

        return $this->call($ctx['cp'], $method, '/servers/' . (int) $ctx['serverId'] . $path, $body);
    }

    /** One VirtFusion call against a control server ($cp from getCP()). */
    public function call(array $cp, string $method, string $path, ?array $body = null): array
    {
        try {
            $request = $this->initCurl($cp['token']);
            if ($body !== null) {
                $request->addOption(CURLOPT_POSTFIELDS, json_encode($body === [] ? new \stdClass : $body));
            }
            $url = $cp['url'] . $path;
            switch ($method) {
                case 'POST': $raw = $request->post($url);
                    break;
                case 'PUT': $raw = $request->put($url);
                    break;
                case 'DELETE': $raw = $request->delete($url);
                    break;
                default: $raw = $request->get($url);
            }
            $code = (int) $request->getRequestInfo('http_code');
            $decoded = json_decode((string) $raw, true);
            $ok = $code >= 200 && $code < 300;
            if (! $ok || $method !== 'GET') {
                Log::insert('Features:' . $method . ' ' . preg_replace('#/\d+#', '/{id}', $path), $request->getRequestInfo(), $decoded ?? $raw);
            }

            return [
                'ok' => $ok,
                'code' => $code,
                'data' => is_array($decoded) && array_key_exists('data', $decoded) ? $decoded['data'] : $decoded,
                'body' => $decoded,
                'error' => $ok ? null : (self::apiErrorMessage($decoded) ?? 'The control panel returned HTTP ' . $code . '.'),
            ];
        } catch (\Throwable $e) {
            Log::insert('Features:' . $method . ' ' . $path, [], $e->getMessage());

            return ['ok' => false, 'code' => 500, 'data' => null, 'error' => 'The control panel could not be reached.'];
        }
    }

    /** The control server for catalogue-level calls (no service): the first VirtFusionDirect server. */
    public function anyCp(): ?array
    {
        $cp = $this->getCP(false, true);

        return $cp ?: null;
    }

    // =========================================================================
    // Backup Manager
    // =========================================================================

    /**
     * Restore points for the server, newest first: one row per stored backup file
     * (disk, chain, time, size) from GET /backupManager/backups?serverId=.
     */
    public function backups(int $serviceID): array
    {
        $ctx = $this->resolveServiceContext($serviceID);
        if (! $ctx) {
            return ['ok' => false, 'code' => 404, 'data' => null, 'error' => 'Server not found for this service.'];
        }
        $r = $this->call($ctx['cp'], 'GET', '/backupManager/backups?results=100&serverId=' . (int) $ctx['serverId']);
        if (! $r['ok']) {
            return $r;
        }
        $rows = [];
        foreach ((array) $r['data'] as $b) {
            $ts = is_numeric($b['timestamp'] ?? null) ? (int) $b['timestamp'] : (strtotime((string) ($b['date'] ?? $b['created'] ?? '')) ?: 0);
            $rows[] = [
                'disk' => (string) ($b['disk'] ?? '1'),
                'chainId' => (int) ($b['chainId'] ?? 0),
                'type' => (string) ($b['backupType'] ?? ''),
                'timestamp' => $ts,
                'date' => $ts ? gmdate('c', $ts) : null,
                'size' => (int) ($b['size'] ?? 0),
            ];
        }
        usort($rows, fn ($a, $b) => $b['timestamp'] <=> $a['timestamp']);
        $r['data'] = $rows;

        return $r;
    }

    /**
     * The server's VirtFusion backup plan, which schedules its backups and holds on-demand ones:
     * ['ok' => true, 'plan' => ['id' => int, 'name' => string]|null]. Not ok when the panel
     * could not be asked, so callers can tell "no plan" from "unknown".
     */
    public function backupPlan(int $serviceID): array
    {
        $r = $this->serviceCall($serviceID, 'GET', '');
        if (! $r['ok']) {
            return ['ok' => false, 'plan' => null, 'error' => $r['error']];
        }
        $plan = $r['data']['backupPlan'] ?? null;
        $id = is_array($plan) && is_numeric($plan['id'] ?? null) ? (int) $plan['id'] : 0;

        return ['ok' => true, 'plan' => $id > 0 ? ['id' => $id, 'name' => (string) ($plan['name'] ?? '')] : null, 'error' => null];
    }

    /** The server's latest Backup Manager jobs (backup / restore), newest first. */
    public function backupJobs(int $serviceID, int $limit = 5): array
    {
        $ctx = $this->resolveServiceContext($serviceID);
        if (! $ctx) {
            return ['ok' => false, 'code' => 404, 'data' => null, 'error' => 'Server not found for this service.'];
        }
        $r = $this->call($ctx['cp'], 'GET', '/backupManager/jobs?results=' . max(1, min(20, $limit)) . '&serverId=' . (int) $ctx['serverId']);
        if ($r['ok']) {
            $r['data'] = array_map(fn ($j) => array_intersect_key((array) $j, array_flip(['jobId', 'type', 'status', 'progress', 'error', 'started', 'finished', 'created'])), (array) $r['data']);
        }

        return $r;
    }

    /** Start an on-demand backup now (POST /servers/{id}/backupManager/backup). */
    public function startBackup(int $serviceID): array
    {
        return $this->serviceCall($serviceID, 'POST', '/backupManager/backup');
    }

    /**
     * Restore one disk to a stored point: the chain it belongs to and its time.
     * VirtFusion refuses while another job runs or Do Not Destroy is on (409).
     */
    public function restoreBackup(int $serviceID, string $disk, int $chainId, int $timestamp): array
    {
        if (! preg_match('/^\d{1,2}$/', $disk) || $chainId < 0 || $timestamp <= 0) {
            return ['ok' => false, 'code' => 400, 'data' => null, 'error' => 'Invalid restore point.'];
        }
        // The point must be one of this server's own backups.
        $points = $this->backups($serviceID);
        $match = array_filter((array) ($points['data'] ?? []), fn ($p) => $p['disk'] === $disk && $p['chainId'] === $chainId && $p['timestamp'] === $timestamp);
        if (! $points['ok'] || ! $match) {
            return ['ok' => false, 'code' => 404, 'data' => null, 'error' => 'That backup was not found for this server.'];
        }

        return $this->serviceCall($serviceID, 'POST', '/backupManager/restore', [
            'disks' => [$disk],
            'diskChains' => [$disk => $chainId],
            'diskUntils' => [$disk => $timestamp],
        ]);
    }

    // =========================================================================
    // Rescue mode
    // =========================================================================

    /** Rescue state: active, image, ssh login once booted, and the images on offer. */
    public function rescue(int $serviceID): array
    {
        return $this->serviceCall($serviceID, 'GET', '/rescue');
    }

    /** Boot into rescue (queued; the login is also emailed by the panel). */
    public function startRescue(int $serviceID, ?int $imageId = null): array
    {
        $body = ['sendMail' => true];
        if ($imageId !== null && $imageId > 0) {
            $body['imageId'] = $imageId;
        }

        return $this->serviceCall($serviceID, 'POST', '/rescue', $body);
    }

    /** Leave rescue: the server restarts on its own disks. */
    public function endRescue(int $serviceID): array
    {
        return $this->serviceCall($serviceID, 'DELETE', '/rescue');
    }

    // =========================================================================
    // ISO media
    // =========================================================================

    /**
     * Mounted ISO, boot order and the ISOs this customer may mount: an admin token
     * sees every enabled library ISO, so keep only the global ones and the ones
     * assigned to the server's owner.
     */
    public function iso(int $serviceID): array
    {
        $r = $this->serviceCall($serviceID, 'GET', '/media/iso');
        if ($r['ok'] && is_array($r['data'])) {
            $r['data']['available'] = array_values(array_filter((array) ($r['data']['available'] ?? []), fn ($i) => ! empty($i['global']) || ! empty($i['assignedToOwner'])));
        }

        return $r;
    }

    /** Mount a library ISO the customer may use (boot order becomes CD first). */
    public function mountIso(int $serviceID, int $isoId): array
    {
        $state = $this->iso($serviceID);
        $allowed = array_column((array) ($state['data']['available'] ?? []), 'id');
        if (! $state['ok'] || ! in_array($isoId, array_map('intval', $allowed), true)) {
            return ['ok' => false, 'code' => 404, 'data' => null, 'error' => 'That ISO is not available for this server.'];
        }

        return $this->serviceCall($serviceID, 'POST', '/media/iso', ['isoId' => $isoId]);
    }

    /** Eject the ISO (boot order back to disk first). */
    public function ejectIso(int $serviceID): array
    {
        return $this->serviceCall($serviceID, 'DELETE', '/media/iso');
    }

    // =========================================================================
    // Firewall (primary interface)
    // =========================================================================

    /** Whether the firewall is on, and its rules in enforcement order. */
    public function firewall(int $serviceID): array
    {
        $state = $this->serviceCall($serviceID, 'GET', '/firewall/' . self::FIREWALL_INTERFACE);
        if (! $state['ok']) {
            return $state;
        }
        $rules = $this->serviceCall($serviceID, 'GET', '/firewall/' . self::FIREWALL_INTERFACE . '/rules');
        if (! $rules['ok']) {
            return $rules;
        }
        $keep = ['id', 'protocol', 'direction', 'action', 'ipType', 'priority', 'sourcePort', 'destinationPort', 'sourceAddress', 'destinationAddress', 'enabled', 'locked', 'note'];

        return ['ok' => true, 'code' => 200, 'error' => null, 'data' => [
            'enabled' => ! empty($state['data']['enabled']),
            'rules' => array_map(fn ($rule) => array_intersect_key((array) $rule, array_flip($keep)), (array) $rules['data']),
        ]];
    }

    /** Turn the firewall on or off, applying the rules on the hypervisor now. */
    public function setFirewall(int $serviceID, bool $enabled): array
    {
        return $this->serviceCall($serviceID, 'POST', '/firewall/' . self::FIREWALL_INTERFACE . '/' . ($enabled ? 'enable' : 'disable') . '?sync=true');
    }

    /**
     * Validate a customer's rule and add it (applied now). Only the fields a customer
     * can set; priority and locking stay the provider's.
     *
     * @param  array  $in  direction, protocol, action, ipType, port, source
     */
    public function addFirewallRule(int $serviceID, array $in): array
    {
        $rule = self::firewallRuleFromInput($in);
        if (is_string($rule)) {
            return ['ok' => false, 'code' => 400, 'data' => null, 'error' => $rule];
        }

        // locked: false makes it the customer's own rule (the admin API locks rules by default,
        // which would make them look like the provider's and impossible for the customer to remove).
        return $this->serviceCall($serviceID, 'POST', '/firewall/' . self::FIREWALL_INTERFACE . '/rules', $rule + ['locked' => false, 'apply' => true]);
    }

    /**
     * The rule body for addFirewallRule(), or an error message.
     *
     * @return array|string
     */
    public static function firewallRuleFromInput(array $in)
    {
        $direction = (string) ($in['direction'] ?? 'in');
        $protocol = (string) ($in['protocol'] ?? 'tcp');
        $action = (string) ($in['action'] ?? 'allow');
        $ipType = (int) ($in['ipType'] ?? 4);
        if (! in_array($direction, ['in', 'out', 'both'], true) || ! in_array($protocol, ['tcp', 'udp', 'icmp', 'all'], true)
            || ! in_array($action, ['allow', 'deny'], true) || ! in_array($ipType, [4, 6], true)) {
            return 'Choose a valid direction, protocol, action and IP version.';
        }
        $rule = ['direction' => $direction, 'protocol' => $protocol, 'action' => $action, 'ipType' => $ipType];

        $port = trim((string) ($in['port'] ?? ''));
        if ($port !== '') {
            if (! in_array($protocol, ['tcp', 'udp'], true)) {
                return 'Ports apply to TCP and UDP rules only.';
            }
            if (! preg_match('/^(\d{1,5})(?:-(\d{1,5}))?$/', $port, $m) || (int) $m[1] < 1 || (int) $m[1] > 65535
                || (isset($m[2]) && ((int) $m[2] > 65535 || (int) $m[2] <= (int) $m[1]))) {
                return 'Enter a port (e.g. 443) or a range (e.g. 8000-8100) between 1 and 65535.';
            }
            $rule['destinationPort'] = $port;
        }

        $source = trim((string) ($in['source'] ?? ''));
        if ($source !== '') {
            [$ip, $cidr] = array_pad(explode('/', $source, 2), 2, null);
            $isV6 = filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false;
            $isV4 = filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false;
            $max = $isV6 ? 128 : 32;
            if ((! $isV4 && ! $isV6) || ($isV6 xor $ipType === 6) || ($cidr !== null && (! ctype_digit($cidr) || (int) $cidr > $max))) {
                return 'Enter a source address or CIDR range matching the IP version (e.g. 203.0.113.0/24).';
            }
            $rule[$direction === 'out' ? 'destinationAddress' : 'sourceAddress'] = $source;
        }

        return $rule;
    }

    /** Enable or disable one of the customer's own (unlocked) rules. */
    public function setFirewallRuleEnabled(int $serviceID, int $ruleId, bool $enabled): array
    {
        if (($guard = $this->ownFirewallRule($serviceID, $ruleId)) !== null) {
            return $guard;
        }

        return $this->serviceCall($serviceID, 'PUT', '/firewall/' . self::FIREWALL_INTERFACE . '/rules/' . $ruleId, ['enabled' => $enabled, 'apply' => true]);
    }

    /** Remove one of the customer's own (unlocked) rules. */
    public function deleteFirewallRule(int $serviceID, int $ruleId): array
    {
        if (($guard = $this->ownFirewallRule($serviceID, $ruleId)) !== null) {
            return $guard;
        }

        return $this->serviceCall($serviceID, 'DELETE', '/firewall/' . self::FIREWALL_INTERFACE . '/rules/' . $ruleId, ['apply' => true]);
    }

    /** Push the saved rules to the running server now. */
    public function applyFirewall(int $serviceID): array
    {
        return $this->serviceCall($serviceID, 'POST', '/firewall/' . self::FIREWALL_INTERFACE . '/apply');
    }

    /** Null when the rule exists on this server and is not the provider's (locked); else the refusal. */
    private function ownFirewallRule(int $serviceID, int $ruleId): ?array
    {
        $fw = $this->firewall($serviceID);
        if (! $fw['ok']) {
            return $fw;
        }
        foreach ($fw['data']['rules'] as $rule) {
            if ((int) ($rule['id'] ?? 0) === $ruleId) {
                return empty($rule['locked']) ? null : ['ok' => false, 'code' => 403, 'data' => null, 'error' => 'This rule is set by your provider and cannot be changed.'];
            }
        }

        return ['ok' => false, 'code' => 404, 'data' => null, 'error' => 'Rule not found.'];
    }

    // =========================================================================
    // Disks
    // =========================================================================

    /** The server's disks (primary first), with any queued create/grow. */
    public function disks(int $serviceID): array
    {
        $r = $this->serviceCall($serviceID, 'GET', '/disks');
        if ($r['ok']) {
            $r['data'] = array_map(fn ($d) => [
                'id' => (int) ($d['id'] ?? 0),
                'drive' => (string) ($d['drive'] ?? ''),
                'primary' => ! empty($d['primary']),
                'sizeGb' => (int) ($d['sizeGb'] ?? 0),
                'storagePointId' => (int) ($d['storagePoint']['id'] ?? 0),
                'status' => (string) ($d['status'] ?? ''),
                'pendingAction' => $d['pending']['action'] ?? null,
                'pendingSizeGb' => $d['pending']['newSizeGb'] ?? null,
            ], (array) $r['data']);
        }

        return $r;
    }

    /**
     * Make the server's extra (second) disk at least $sizeGb: create it when there is
     * none, grow it when smaller. Never shrinks or removes one (that destroys data);
     * returns 'unchanged' or an explanation instead. Changes run at the next power change.
     *
     * @return array ['ok' => bool, 'action' => created|grown|unchanged|kept, 'error' => ?string]
     */
    public function ensureExtraDisk(int $serviceID, int $sizeGb): array
    {
        $disks = $this->disks($serviceID);
        if (! $disks['ok']) {
            return ['ok' => false, 'action' => null, 'error' => $disks['error']];
        }
        $extra = array_values(array_filter($disks['data'], fn ($d) => ! $d['primary'] && $d['status'] !== 'deleting'));
        $current = $extra[0] ?? null;
        $currentSize = $current ? max((int) $current['sizeGb'], (int) ($current['pendingSizeGb'] ?? 0)) : 0;

        if ($sizeGb <= 0) {
            return ['ok' => true, 'action' => $current ? 'kept' : 'unchanged', 'error' => null];
        }
        if (! $current) {
            // Same storage as the primary disk (e.g. the RAID 10 NVMe point): hypervisors that
            // disable "Local (default)" refuse a disk without a storage point.
            $primary = array_values(array_filter($disks['data'], fn ($d) => $d['primary']))[0] ?? null;
            $body = ['sizeGb' => $sizeGb];
            if ($primary && $primary['storagePointId'] > 0) {
                $body['storagePointId'] = $primary['storagePointId'];
            }
            $r = $this->serviceCall($serviceID, 'POST', '/disks', $body);

            return ['ok' => $r['ok'], 'action' => 'created', 'error' => $r['error']];
        }
        if ($sizeGb > $currentSize && $current['pendingAction'] === 'disk.create') {
            // Not created yet (waits for the next power change), so it cannot be grown: replace
            // the queued create with one at the new size. Nothing exists on it to lose.
            $cancel = $this->serviceCall($serviceID, 'DELETE', '/disks/' . (int) $current['id'] . '/pending');
            if (! $cancel['ok']) {
                return ['ok' => false, 'action' => null, 'error' => $cancel['error']];
            }
            $body = ['sizeGb' => $sizeGb];
            if ($current['storagePointId'] > 0) {
                $body['storagePointId'] = $current['storagePointId'];
            }
            $r = $this->serviceCall($serviceID, 'POST', '/disks', $body);

            return ['ok' => $r['ok'], 'action' => 'created', 'error' => $r['error']];
        }
        if ($sizeGb > $currentSize) {
            $r = $this->serviceCall($serviceID, 'PUT', '/disks/' . (int) $current['id'], ['sizeGb' => $sizeGb]);

            return ['ok' => $r['ok'], 'action' => 'grown', 'error' => $r['error']];
        }

        return ['ok' => true, 'action' => $sizeGb < $currentSize ? 'kept' : 'unchanged', 'error' => null];
    }

    // =========================================================================
    // Traffic blocks
    // =========================================================================

    /** Add $gb of traffic to the server's current period (a one-off traffic block). */
    public function addTrafficToCurrentPeriod(int $serviceID, int $gb): array
    {
        $blocks = $this->serviceCall($serviceID, 'GET', '/traffic/blocks');
        $month = (int) ($blocks['data']['available']['current']['month'] ?? 0);
        if (! $blocks['ok'] || $month <= 0) {
            return ['ok' => false, 'code' => $blocks['code'], 'data' => null, 'error' => $blocks['error'] ?? 'The current traffic period could not be read.'];
        }

        return $this->serviceCall($serviceID, 'POST', '/traffic/blocks', ['month' => $month, 'amount' => $gb]);
    }

    // =========================================================================
    // Migration (staff only)
    // =========================================================================

    /** Where the server can move, and whether a migration is running. */
    public function migrationDestinations(int $serviceID): array
    {
        return $this->serviceCall($serviceID, 'GET', '/migrate/hybrid/destinations');
    }

    /** Hybrid and live migration state together. */
    public function migrationStatus(int $serviceID): array
    {
        $hybrid = $this->serviceCall($serviceID, 'GET', '/migrate/hybrid');
        $live = $this->serviceCall($serviceID, 'GET', '/migrate/live');

        return ['ok' => $hybrid['ok'] || $live['ok'], 'code' => 200, 'error' => $hybrid['ok'] ? $live['error'] : $hybrid['error'], 'data' => [
            'hybrid' => $hybrid['ok'] ? $hybrid['data'] : null,
            'live' => $live['ok'] ? $live['data'] : null,
        ]];
    }

    /**
     * Start a migration to another hypervisor. Hybrid copies the disks (works across
     * locations; the panel picks storage per disk, as in its own example body); live
     * moves a running server without downtime between compatible hypervisors.
     */
    public function startMigration(int $serviceID, string $type, int $destinationId): array
    {
        if ($destinationId <= 0) {
            return ['ok' => false, 'code' => 400, 'data' => null, 'error' => 'Choose a destination.'];
        }
        if ($type === 'live') {
            return $this->serviceCall($serviceID, 'POST', '/migrate/live', ['destinationId' => $destinationId]);
        }
        $dest = $this->serviceCall($serviceID, 'GET', '/migrate/hybrid/destinations/' . $destinationId);
        $example = $dest['data']['examples'][0] ?? null;
        if (! $dest['ok'] || ! is_array($example) || empty($example['disks'])) {
            return ['ok' => false, 'code' => $dest['code'], 'data' => null, 'error' => $dest['error'] ?? 'The destination has no storage for this server.'];
        }

        return $this->serviceCall($serviceID, 'POST', '/migrate/hybrid', [
            'destinationId' => $destinationId,
            'disks' => array_map(fn ($d) => ['drive' => (string) $d['drive'], 'storageId' => (int) $d['storageId']], $example['disks']),
            'sendMail' => true,
        ]);
    }

    /** Run one of the actions a migration offers (its "actions" list). */
    public function migrationAction(int $serviceID, string $type, string $action): array
    {
        $allowed = $type === 'live'
            ? ['cancel', 'abort', 'resume']
            : ['complete', 'revert', 'cancel', 'retry'];
        if (! in_array($action, $allowed, true)) {
            return ['ok' => false, 'code' => 400, 'data' => null, 'error' => 'Unknown migration action.'];
        }
        $body = $type === 'hybrid' && $action === 'complete' ? ['mailChanges' => true] : [];

        return $this->serviceCall($serviceID, 'POST', '/migrate/' . ($type === 'live' ? 'live' : 'hybrid') . '/' . $action, $body);
    }

    // =========================================================================
    // Control server health (staff only)
    // =========================================================================

    /** GET /status: overall ok, version, and which checks fail (503 when not ok). */
    public function controlStatus(): array
    {
        $cp = $this->anyCp();
        if (! $cp) {
            return ['ok' => false, 'code' => 404, 'data' => null, 'error' => 'No VirtFusion server is configured.'];
        }
        $r = $this->call($cp, 'GET', '/status');
        // 503 still carries the full report: it is how the panel says "not healthy".
        if (! $r['ok'] && is_array($r['data']) && isset($r['data']['ok'])) {
            $r['ok'] = true;
            $r['error'] = null;
        }

        return $r;
    }
}
