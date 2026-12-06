<?php

namespace WHMCS\Module\Server\VirtFusionDirect;

use WHMCS\Database\Capsule as DB;

/**
 * Extra storage and extra bandwidth bought for good from the client area, after the order.
 *
 * HOW
 * ---
 * It is a WHMCS configurable-option upgrade (localAPI UpgradeProduct, type configoptions), so
 * WHMCS does the billing: it prorates the add-on to the service's next due date, raises the
 * invoice (and emails it), and once it is paid sets the new quantity, raises the recurring
 * price and runs the module's Change Package, which grows the second disk
 * (Module::syncExtraStorage()) or the monthly allowance (Module::trafficWithAddon()).
 *
 * WHY NOT WHMCS'S OWN UPGRADE PAGE
 * --------------------------------
 * That page offers every option of the product, including Location, so config-option
 * upgrades stay off on the VPS plans. The API works regardless, and only the two add-on
 * options are ever sent, so nothing else can change. Only increases are offered: a
 * reduction would shrink a disk (data loss) and is agreed with staff instead.
 *
 * An unpaid upgrade blocks the next one in WHMCS. If it is one of ours and nothing has
 * been paid on it, choosing a different amount cancels it and raises a new one; the same
 * amount returns the same invoice.
 */
class ResourceUpgrade
{
    /** Add-ons offered, keyed as the client area names them. */
    public const ADDONS = [
        'storage' => ['map' => 'storageAddon', 'default' => 'Extra Storage', 'unitGb' => Module::STORAGE_ADDON_GB_PER_UNIT],
        'bandwidth' => ['map' => 'trafficAddon', 'default' => 'Extra Bandwidth', 'unitGb' => Module::TRAFFIC_ADDON_GB_PER_UNIT],
    ];

    /** tblhosting.billingcycle => tblpricing column, and the price suffix shown to the customer. */
    private const CYCLES = [
        'Monthly' => ['monthly', '/mo'],
        'Quarterly' => ['quarterly', 'every 3 months'],
        'Semi-Annually' => ['semiannually', 'every 6 months'],
        'Annually' => ['annually', '/yr'],
        'Biennially' => ['biennially', 'every 2 years'],
        'Triennially' => ['triennially', 'every 3 years'],
    ];

    /**
     * What the service can add: per add-on its WHMCS option id, current and maximum quantity,
     * GB per unit and the recurring price of one unit for the service's billing cycle, in the
     * client's currency. Add-ons the product does not offer, or that have no price for the
     * cycle, are left out. 'available' is false for anything but an Active, recurring service.
     */
    public static function options(int $serviceId): array
    {
        $svc = DB::table('tblhosting')->where('id', $serviceId)
            ->first(['packageid', 'userid', 'billingcycle', 'nextduedate', 'domainstatus']);
        $cycle = $svc ? (self::CYCLES[$svc->billingcycle] ?? null) : null;
        $currency = $svc ? DB::table('tblcurrencies')->where('id', (int) DB::table('tblclients')->where('id', $svc->userid)->value('currency'))->first(['id', 'code', 'prefix']) : null;
        $out = ['available' => false, 'addons' => [], 'pending' => null];
        if (! $svc || ! $cycle || ! $currency || $svc->domainstatus !== 'Active') {
            return $out;
        }

        foreach (self::ADDONS as $key => $def) {
            $name = Module::configOptionName($def['map'], $def['default']);
            $option = DB::table('tblproductconfiglinks as l')
                ->join('tblproductconfigoptions as o', 'o.gid', '=', 'l.gid')
                ->where('l.pid', $svc->packageid)->where('o.optiontype', 4)
                ->where(fn ($q) => $q->where('o.optionname', $name)->orWhere('o.optionname', 'like', $name . '|%'))
                ->first(['o.id', 'o.qtymaximum']);
            $sub = $option ? DB::table('tblproductconfigoptionssub')->where('configid', $option->id)->orderBy('sortorder')->value('id') : null;
            $price = $sub ? DB::table('tblpricing')->where('type', 'configoptions')->where('relid', $sub)
                ->where('currency', $currency->id)->value($cycle[0]) : null;
            if (! is_numeric($price) || (float) $price <= 0) {
                continue;
            }
            $current = (int) DB::table('tblhostingconfigoptions')->where('relid', $serviceId)->where('configid', $option->id)->value('qty');
            $max = (int) $option->qtymaximum > 0 ? (int) $option->qtymaximum : 50;
            $out['addons'][$key] = [
                'configId' => (int) $option->id,
                'current' => $current,
                'max' => max($current, $max),
                'unitGb' => $def['unitGb'],
                'unitPrice' => round((float) $price, 2),
            ];
        }

        $out['available'] = $out['addons'] !== [];
        $out['currency'] = $currency->code;
        $out['prefix'] = (string) $currency->prefix;
        $out['cycleSuffix'] = $cycle[1];
        $out['nextDue'] = (string) $svc->nextduedate;
        $pending = self::pending($serviceId);
        $out['pending'] = $pending ? ['invoiceId' => $pending['invoiceId'], 'total' => $pending['total']] : null;

        return $out;
    }

    /**
     * Price of adding units now, as WHMCS will invoice it (calconly): what is paid today for the
     * rest of the billing period, and how much the recurring price rises.
     *
     * @param  array  $add  ['storage' => units, 'bandwidth' => units]
     */
    public static function quote(int $serviceId, array $add): array
    {
        $plan = self::plan($serviceId, $add);
        if (! $plan['ok']) {
            return $plan;
        }
        $r = localAPI('UpgradeProduct', [
            'serviceid' => $serviceId, 'calconly' => true, 'type' => 'configoptions',
            'configoptions' => $plan['configoptions'], 'paymentmethod' => $plan['paymentmethod'],
        ]);
        if (($r['result'] ?? '') !== 'success') {
            Log::insert(__METHOD__, ['serviceId' => $serviceId, 'add' => $add], $r);

            return ['ok' => false, 'error' => 'The price could not be calculated. Please contact support.'];
        }

        return ['ok' => true, 'payNow' => self::number($r['total'] ?? 0), 'recurringIncrease' => $plan['recurringIncrease'], 'nextDue' => $plan['nextDue']];
    }

    /**
     * Raise the upgrade order and its invoice. WHMCS applies it when the invoice is paid.
     *
     * @return array ['ok' => bool, 'invoiceId' => ?int, 'error' => ?string]
     */
    public static function order(int $serviceId, array $add): array
    {
        $plan = self::plan($serviceId, $add);
        if (! $plan['ok']) {
            return ['ok' => false, 'invoiceId' => null, 'error' => $plan['error']];
        }

        $pending = self::pending($serviceId);
        if ($pending) {
            if ($pending['targets'] == $plan['configoptions']) {
                return ['ok' => true, 'invoiceId' => $pending['invoiceId'], 'error' => null];
            }
            if (! $pending['replaceable'] || ! self::cancel($pending)) {
                return ['ok' => false, 'invoiceId' => null, 'error' => 'Invoice #' . $pending['invoiceId'] . ' for an earlier upgrade is still unpaid. Please pay it first, or contact support to change it.'];
            }
        }

        $r = localAPI('UpgradeProduct', [
            'serviceid' => $serviceId, 'type' => 'configoptions',
            'configoptions' => $plan['configoptions'], 'paymentmethod' => $plan['paymentmethod'],
        ]);
        if (($r['result'] ?? '') !== 'success' || empty($r['invoiceid'])) {
            Log::insert(__METHOD__, ['serviceId' => $serviceId, 'add' => $add], $r);

            return ['ok' => false, 'invoiceId' => null, 'error' => 'The upgrade could not be ordered. Please contact support.'];
        }
        logActivity('VirtFusion: client ordered ' . self::describe($plan['adds']) . ' for service #' . $serviceId . ' (invoice #' . (int) $r['invoiceid'] . ')');

        return ['ok' => true, 'invoiceId' => (int) $r['invoiceid'], 'error' => null];
    }

    /**
     * Validate a request against what the service offers. Returns the absolute quantities to send
     * (only the add-ons being raised), the recurring increase and the service's payment method.
     */
    private static function plan(int $serviceId, array $add): array
    {
        $options = self::options($serviceId);
        if (! $options['available']) {
            return ['ok' => false, 'error' => 'Extra resources cannot be added to this service right now.'];
        }
        $configoptions = [];
        $adds = [];
        $increase = 0.0;
        foreach ($add as $key => $units) {
            if (! isset(self::ADDONS[$key]) || ! is_numeric($units) || (int) $units != $units || (int) $units < 0) {
                return ['ok' => false, 'error' => 'Choose how much to add.'];
            }
            $units = (int) $units;
            if ($units === 0) {
                continue;
            }
            $addon = $options['addons'][$key] ?? null;
            if (! $addon) {
                return ['ok' => false, 'error' => 'This add-on is not available for your plan.'];
            }
            if ($addon['current'] + $units > $addon['max']) {
                return ['ok' => false, 'error' => 'That is more than the plan allows (' . ($addon['max'] * $addon['unitGb']) . ' GB in all).'];
            }
            $configoptions[$addon['configId']] = $addon['current'] + $units;
            $adds[$key] = $units;
            $increase += $units * $addon['unitPrice'];
        }
        if ($configoptions === []) {
            return ['ok' => false, 'error' => 'Choose how much to add.'];
        }
        ksort($configoptions);

        return [
            'ok' => true,
            'configoptions' => $configoptions,
            'adds' => $adds,
            'recurringIncrease' => round($increase, 2),
            'nextDue' => $options['nextDue'],
            'paymentmethod' => (string) DB::table('tblhosting')->where('id', $serviceId)->value('paymentmethod'),
        ];
    }

    /**
     * The service's newest unpaid upgrade, if any: its order, invoice, the quantities it sets
     * ([configId => qty]) and whether we may cancel it (only add-on options of ours, nothing paid).
     */
    public static function pending(int $serviceId): ?array
    {
        $order = DB::table('tblupgrades as u')
            ->join('tblorders as o', 'o.id', '=', 'u.orderid')
            ->join('tblinvoices as i', 'i.id', '=', 'o.invoiceid')
            ->where('u.relid', $serviceId)->where('u.paid', 'N')->where('i.status', 'Unpaid')
            ->orderByDesc('u.id')->first(['u.orderid', 'o.invoiceid', 'i.total', 'i.credit']);
        if (! $order) {
            return null;
        }
        $rows = DB::table('tblupgrades')->where('orderid', $order->orderid)->get(['type', 'originalvalue', 'newvalue']);
        $ours = [];
        foreach (self::ADDONS as $def) {
            $name = Module::configOptionName($def['map'], $def['default']);
            foreach (DB::table('tblproductconfigoptions')->where(fn ($q) => $q->where('optionname', $name)->orWhere('optionname', 'like', $name . '|%'))->pluck('id') as $id) {
                $ours[(int) $id] = true;
            }
        }
        $targets = [];
        $replaceable = true;
        foreach ($rows as $row) {
            $configId = (int) strstr((string) $row->originalvalue, '=>', true);
            if ($row->type !== 'configoptions' || ! isset($ours[$configId])) {
                $replaceable = false;

                continue;
            }
            $targets[$configId] = (int) $row->newvalue;
        }
        ksort($targets);
        $paid = (float) DB::table('tblaccounts')->where('invoiceid', $order->invoiceid)->sum('amountin');

        return [
            'orderId' => (int) $order->orderid,
            'invoiceId' => (int) $order->invoiceid,
            'total' => (float) $order->total,
            'targets' => $targets,
            'replaceable' => $replaceable && $paid <= 0 && (float) $order->credit <= 0,
        ];
    }

    /** Cancel an unpaid upgrade of ours (order, invoice, upgrade rows) so a new one can be raised. */
    private static function cancel(array $pending): bool
    {
        $r = localAPI('CancelOrder', ['orderid' => $pending['orderId'], 'noemail' => true]);
        if (($r['result'] ?? '') !== 'success') {
            Log::insert(__METHOD__, $pending, $r);

            return false;
        }
        if (DB::table('tblinvoices')->where('id', $pending['invoiceId'])->value('status') === 'Unpaid') {
            localAPI('UpdateInvoice', ['invoiceid' => $pending['invoiceId'], 'status' => 'Cancelled']);
        }
        DB::table('tblupgrades')->where('orderid', $pending['orderId'])->where('paid', 'N')->update(['status' => 'Cancelled']);
        logActivity('VirtFusion: replaced the unpaid upgrade on invoice #' . $pending['invoiceId'] . ' with a new choice');

        return true;
    }

    /**
     * Mark an upgrade order of one of our services Active once every upgrade in it is completed.
     * WHMCS applies a paid upgrade but leaves its order Pending; orders that are not upgrades, or
     * not for this module, are left alone.
     */
    public static function activateOrder(int $orderId): void
    {
        $rows = DB::table('tblupgrades')->where('orderid', $orderId)->get(['relid', 'status']);
        if ($orderId <= 0 || $rows->isEmpty() || $rows->contains(fn ($r) => $r->status !== 'Completed')) {
            return;
        }
        $module = DB::table('tblhosting as h')->join('tblproducts as p', 'p.id', '=', 'h.packageid')
            ->where('h.id', $rows->first()->relid)->value('p.servertype');
        if ($module === 'VirtFusionDirect') {
            DB::table('tblorders')->where('id', $orderId)->where('status', 'Pending')->update(['status' => 'Active']);
        }
    }

    private static function describe(array $adds): string
    {
        $parts = [];
        foreach ($adds as $key => $units) {
            $gb = $units * self::ADDONS[$key]['unitGb'];
            $parts[] = $key === 'bandwidth' ? '+' . ($gb / 1000) . ' TB bandwidth' : '+' . $gb . ' GB storage';
        }

        return implode(' and ', $parts);
    }

    /** UpgradeProduct returns WHMCS Price objects; read them as numbers. */
    private static function number($value): float
    {
        if (is_object($value) && method_exists($value, 'toNumeric')) {
            $value = $value->toNumeric();
        }

        return round((float) preg_replace('/[^0-9.\-]/', '', (string) $value), 2);
    }
}
