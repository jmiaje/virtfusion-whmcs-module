<?php

namespace WHMCS\Module\Server\VirtFusionDirect;

/**
 * Admin dashboard widget: the VirtFusion control server's own health (GET /status,
 * 8.0.0): version, failing checks and overdue scheduled tasks. WHMCS caches the
 * data for five minutes so the dashboard does not call the panel on every load.
 */
class StatusWidget extends \WHMCS\Module\AbstractWidget
{
    protected $title = 'VirtFusion';

    protected $description = 'Control server health';

    protected $weight = 150;

    protected $cache = true;

    protected $cacheExpiry = 300;

    public function getData()
    {
        $r = (new Features)->controlStatus();

        return ['ok' => $r['ok'], 'error' => $r['error'], 'status' => $r['data']];
    }

    public function generateOutput($data)
    {
        $e = fn ($s) => htmlspecialchars((string) $s, ENT_QUOTES, 'UTF-8');
        if (empty($data['ok']) || ! is_array($data['status'] ?? null)) {
            return '<div class="widget-content-padded"><span class="label label-danger">Unreachable</span> ' . $e($data['error'] ?? 'No answer from the control server.') . '</div>';
        }
        $s = $data['status'];
        $problems = [];
        foreach ((array) ($s['checks'] ?? []) as $name => $check) {
            if (is_array($check) && array_key_exists('ok', $check) && ! $check['ok']) {
                $detail = $name === 'scheduler' && ! empty($check['overdue']) ? ': overdue ' . implode(', ', (array) $check['overdue']) : '';
                $detail .= $name === 'cron' && ! empty($check['issues']) ? ': ' . implode(', ', (array) $check['issues']) : '';
                $problems[] = ucfirst((string) $name) . $detail;
            }
        }
        if (! empty($s['checks']['hypervisorAlerts'])) {
            $problems[] = (int) $s['checks']['hypervisorAlerts'] . ' hypervisor alert(s)';
        }
        $badge = ! empty($s['ok']) && ! $problems
            ? '<span class="label label-success">Healthy</span>'
            : '<span class="label label-warning">Needs attention</span>';
        $list = $problems ? '<ul style="margin:8px 0 0 18px;padding:0">' . implode('', array_map(fn ($p) => '<li>' . $e($p) . '</li>', $problems)) . '</ul>' : '';

        return '<div class="widget-content-padded">' . $badge . ' Version ' . $e($s['version']['name'] ?? '?')
            . ' <span class="text-muted" style="float:right">checked ' . $e(isset($s['checkedAt']) ? date('H:i', strtotime($s['checkedAt'])) : '') . '</span>'
            . $list . '</div>';
    }
}
