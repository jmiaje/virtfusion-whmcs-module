<?php

namespace WHMCS\Module\Server\VirtFusionDirect;

use WHMCS\Database\Capsule as DB;

/**
 * One-off purchases from the client area that run on the server once paid:
 *
 *   backup   an on-demand backup (Backup Manager), outside the scheduled ones
 *   traffic  extra traffic for the server's current month (a traffic block), per TB
 *
 * FLOW
 * ----
 * The client area calls create(): it raises a WHMCS invoice in the client's
 * currency and stores a pending row. When WHMCS marks the invoice paid, the
 * InvoicePaid hook calls applyForInvoice(), which runs the action through
 * Features and marks the row applied. A failure is kept on the row, logged, and
 * put on the staff To-Do list, because the customer has paid for it.
 *
 * PRICES
 * ------
 * config/PaidActions.php (optional) returns ['backup' => ['BDT' => 300, 'USD' => 3],
 * 'traffic' => [...per TB...]]. Without a traffic price there, the product's own
 * "Extra Bandwidth" option's monthly price is used, so a top-up costs what a month
 * of extra bandwidth does. A currency without a price cannot buy the action.
 */
class PaidActions
{
    public const TABLE = 'mod_virtfusion_direct_paid_actions';

    public const TYPES = ['backup', 'traffic'];

    /** Defaults when config/PaidActions.php does not set a price. */
    private const DEFAULT_PRICES = ['backup' => ['BDT' => 300, 'USD' => 3]];

    /** Create the table on first use (called from Database::schema()). */
    public static function schema(): void
    {
        if (DB::schema()->hasTable(self::TABLE)) {
            return;
        }
        try {
            DB::schema()->create(self::TABLE, function ($table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('service_id')->index();
                $table->unsignedBigInteger('user_id');
                $table->unsignedBigInteger('invoice_id')->nullable()->index();
                $table->string('type', 16);
                $table->unsignedInteger('quantity')->default(1);
                $table->decimal('amount', 12, 2);
                $table->string('currency', 8);
                $table->string('status', 16)->default('pending')->index();
                $table->text('error')->nullable();
                $table->timestamp('applied_at')->nullable();
                $table->timestamps();
            });
        } catch (\Exception $e) {
            Log::insert(__METHOD__, [], $e->getMessage());
        }
    }

    /** The client's currency code (e.g. BDT) for a WHMCS client id. */
    public static function clientCurrency(int $userId): ?string
    {
        $currencyId = (int) DB::table('tblclients')->where('id', $userId)->value('currency');
        $code = DB::table('tblcurrencies')->where('id', $currencyId ?: 0)->value('code')
            ?? DB::table('tblcurrencies')->where('default', 1)->value('code');

        return $code ? strtoupper((string) $code) : null;
    }

    /**
     * The unit price of an action for a service in a currency, or null when it is not sold
     * in that currency. Traffic is per TB.
     */
    public static function unitPrice(string $type, int $serviceId, string $currency): ?float
    {
        $config = self::config();
        $price = $config[$type][$currency] ?? self::DEFAULT_PRICES[$type][$currency] ?? null;
        if ($price === null && $type === 'traffic') {
            $price = self::extraBandwidthMonthlyPrice($serviceId, $currency);
        }

        return is_numeric($price) && (float) $price > 0 ? round((float) $price, 2) : null;
    }

    /** Monthly price of one unit of the product's "Extra Bandwidth" option, if it has one. */
    private static function extraBandwidthMonthlyPrice(int $serviceId, string $currency): ?float
    {
        $pid = (int) DB::table('tblhosting')->where('id', $serviceId)->value('packageid');
        $name = Module::configOptionName('trafficAddon', 'Extra Bandwidth');
        $sub = DB::table('tblproductconfiglinks as l')
            ->join('tblproductconfigoptions as o', 'o.gid', '=', 'l.gid')
            ->join('tblproductconfigoptionssub as s', 's.configid', '=', 'o.id')
            ->where('l.pid', $pid)
            ->where(fn ($q) => $q->where('o.optionname', $name)->orWhere('o.optionname', 'like', $name . '|%'))
            ->orderBy('s.sortorder')
            ->value('s.id');
        if (! $sub) {
            return null;
        }
        $monthly = DB::table('tblpricing as p')->join('tblcurrencies as c', 'c.id', '=', 'p.currency')
            ->where('p.type', 'configoptions')->where('p.relid', $sub)->where('c.code', $currency)->value('p.monthly');

        return is_numeric($monthly) && (float) $monthly > 0 ? (float) $monthly : null;
    }

    private static function config(): array
    {
        static $config = null;
        if ($config === null) {
            $file = ROOTDIR . '/modules/servers/VirtFusionDirect/config/PaidActions.php';
            $config = file_exists($file) ? (array) require $file : [];
        }

        return $config;
    }

    /** Prices for the client area, in the service owner's currency. */
    public static function quote(int $serviceId, int $userId): array
    {
        $currency = self::clientCurrency($userId);
        $prefix = $currency ? (string) DB::table('tblcurrencies')->where('code', $currency)->value('prefix') : '';
        $out = ['currency' => $currency, 'prefix' => $prefix, 'pending' => []];
        foreach (self::TYPES as $type) {
            $out[$type] = $currency ? self::unitPrice($type, $serviceId, $currency) : null;
        }
        $out['pending'] = DB::table(self::TABLE)->where('service_id', $serviceId)->where('status', 'pending')
            ->whereNotNull('invoice_id')->orderByDesc('id')->limit(5)->get(['type', 'quantity', 'invoice_id'])
            ->map(fn ($r) => ['type' => $r->type, 'quantity' => (int) $r->quantity, 'invoiceId' => (int) $r->invoice_id])->all();

        return $out;
    }

    /**
     * Raise the invoice for an action and record it as pending.
     *
     * @return array ['ok' => bool, 'invoiceId' => ?int, 'error' => ?string]
     */
    public static function create(int $serviceId, int $userId, string $type, int $quantity = 1): array
    {
        if (! in_array($type, self::TYPES, true)) {
            return ['ok' => false, 'invoiceId' => null, 'error' => 'Unknown purchase.'];
        }
        $quantity = $type === 'traffic' ? max(1, min(20, $quantity)) : 1;
        $currency = self::clientCurrency($userId);
        $unit = $currency ? self::unitPrice($type, $serviceId, $currency) : null;
        if ($unit === null) {
            return ['ok' => false, 'invoiceId' => null, 'error' => 'This is not available in your account currency. Please contact support.'];
        }

        // An unpaid invoice for the same purchase is reused, not duplicated.
        $open = DB::table(self::TABLE . ' as a')->join('tblinvoices as i', 'i.id', '=', 'a.invoice_id')
            ->where('a.service_id', $serviceId)->where('a.type', $type)->where('a.quantity', $quantity)
            ->where('a.status', 'pending')->where('i.status', 'Unpaid')->value('a.invoice_id');
        if ($open) {
            return ['ok' => true, 'invoiceId' => (int) $open, 'error' => null];
        }

        $domain = (string) DB::table('tblhosting')->where('id', $serviceId)->value('domain');
        $label = $domain !== '' ? $domain : 'service #' . $serviceId;
        $description = $type === 'backup'
            ? 'On-demand VPS backup - ' . $label
            : 'Extra bandwidth for the current month: ' . $quantity . ' TB - ' . $label;
        $amount = round($unit * $quantity, 2);

        $result = localAPI('CreateInvoice', [
            'userid' => $userId,
            'status' => 'Unpaid',
            'sendinvoice' => true,
            'duedate' => date('Y-m-d'),
            'itemdescription1' => $description,
            'itemamount1' => $amount,
            'itemtaxed1' => false,
        ]);
        if (($result['result'] ?? '') !== 'success' || empty($result['invoiceid'])) {
            Log::insert(__METHOD__, ['serviceId' => $serviceId, 'type' => $type], $result);

            return ['ok' => false, 'invoiceId' => null, 'error' => 'The invoice could not be created. Please contact support.'];
        }

        DB::table(self::TABLE)->insert([
            'service_id' => $serviceId, 'user_id' => $userId, 'invoice_id' => (int) $result['invoiceid'],
            'type' => $type, 'quantity' => $quantity, 'amount' => $amount, 'currency' => $currency,
            'status' => 'pending', 'created_at' => date('Y-m-d H:i:s'), 'updated_at' => date('Y-m-d H:i:s'),
        ]);

        return ['ok' => true, 'invoiceId' => (int) $result['invoiceid'], 'error' => null];
    }

    /** Run every pending action paid by this invoice (InvoicePaid hook). */
    public static function applyForInvoice(int $invoiceId): void
    {
        $rows = DB::table(self::TABLE)->where('invoice_id', $invoiceId)->where('status', 'pending')->get();
        foreach ($rows as $row) {
            // Claim the row first so a second InvoicePaid (or a retry) cannot run it twice.
            $claimed = DB::table(self::TABLE)->where('id', $row->id)->where('status', 'pending')
                ->update(['status' => 'running', 'updated_at' => date('Y-m-d H:i:s')]);
            if (! $claimed) {
                continue;
            }
            $features = new Features;
            $r = $row->type === 'backup'
                ? $features->startBackup((int) $row->service_id)
                : $features->addTrafficToCurrentPeriod((int) $row->service_id, (int) $row->quantity * Module::TRAFFIC_ADDON_GB_PER_UNIT);

            if ($r['ok']) {
                DB::table(self::TABLE)->where('id', $row->id)->update(['status' => 'applied', 'applied_at' => date('Y-m-d H:i:s'), 'updated_at' => date('Y-m-d H:i:s')]);
                logActivity('VirtFusion: ' . $row->type . ' purchase applied for service #' . $row->service_id . ' (invoice #' . $invoiceId . ')');

                continue;
            }

            DB::table(self::TABLE)->where('id', $row->id)->update(['status' => 'failed', 'error' => (string) $r['error'], 'updated_at' => date('Y-m-d H:i:s')]);
            $what = $row->type === 'backup' ? 'on-demand backup' : $row->quantity . ' TB extra bandwidth';
            logActivity('VirtFusion: paid ' . $what . ' FAILED for service #' . $row->service_id . ' (invoice #' . $invoiceId . '): ' . $r['error']);
            try {
                DB::table('tbltodolist')->insert([
                    'date' => date('Y-m-d'), 'title' => 'VirtFusion: apply paid ' . $what . ' for service #' . $row->service_id,
                    'description' => 'Invoice #' . $invoiceId . ' was paid but the panel refused: ' . $r['error'] . '. Apply it by hand, or refund.',
                    'admin' => 0, 'status' => 'Pending', 'duedate' => date('Y-m-d'),
                ]);
            } catch (\Exception $e) {
                Log::insert(__METHOD__ . ':todo', [], $e->getMessage());
            }
        }
    }
}
