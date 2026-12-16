"use client";

import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { Button, Card, EmptyRow, Select, StatCard, Table, Td, Th, cx } from "@/components/ui";
import { date, downloadCsv, inr, qty } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import { modeLabel, type PaymentMode } from "@/lib/types";
import { ReportFrame, ReportLink, SortTh, TotalRow, periodLabel, useSort, type Range } from "./ReportKit";

// ───────────────────────── Vendor performance ─────────────────────────

interface VendorRow {
  vendorId: string | null;
  name: string;
  code: string | null;
  purchasedQty: number;
  purchaseValue: number;
  expenses: number;
  expenseCount: number;
  soldQty: number;
  bills: number;
  sales: number;
  cost: number;
  grossProfit: number;
  netProfit: number;
  netMarginPct: number;
  stockQty: number;
  stockValue: number;
  expensePerUnit: number | null;
  profitPerUnit: number | null;
  expensePerUnitSpread: number | null;
  profitPerUnitSpread: number | null;
  mixedUnits: boolean;
}

interface ProductRow {
  productId: string;
  name: string;
  unit: string;
  purchasedQty: number;
  purchaseValue: number;
  soldQty: number;
  sales: number;
  cost: number;
  grossProfit: number;
  marginPct: number;
  stockQty: number;
  stockValue: number;
}

interface ExpenseLine {
  id: string;
  source: "EXPENSE" | "PETTY_CASH";
  date: string;
  category: string;
  amount: number;
  mode: string | null;
  paidTo: string | null;
  reference: string | null;
  notes: string | null;
  vanTrip: { id: string; tripNo: string } | null;
}

interface VendorPerformance {
  rows: VendorRow[];
  totals: { purchaseValue: number; expenses: number; sales: number; cost: number; grossProfit: number; netProfit: number; stockValue: number };
  detail?: { vendorId: string | null; products: ProductRow[]; expenses: ExpenseLine[] };
}

const EMPTY_ROWS: VendorRow[] = [];
const EMPTY_PRODUCTS: ProductRow[] = [];
/** The goods with no vendor (opening stock…) are opened with this */
const NONE = "none";

const money = (v: number | null) => (v === null ? "—" : inr(v));
const signed = (v: number) => (v < 0 ? "text-red-600" : undefined);

/**
 * One row per vendor: bought, expenses booked against the vendor, sold, profit, stock. A vendor opens its own page:
 * the figures as a calculation, then product by product, then every expense.
 */
export function VendorPerformanceReport({
  range,
  rangeBar,
  vendor,
  onVendor,
}: {
  range: Range;
  rangeBar: ReactNode;
  /** "" = all vendors, "none" = no vendor, else the vendor's id */
  vendor: string;
  onVendor: (v: string) => void;
}) {
  const { data, error, loading, reload } = useApi<VendorPerformance>("/reports/vendor-performance", { ...range, vendorId: vendor });
  const rows = data?.rows ?? EMPTY_ROWS;
  const open = vendor ? rows.find((r) => (r.vendorId ?? NONE) === vendor) : undefined;
  const sort = useSort<VendorRow, keyof VendorRow>(rows, "sales");

  function csv() {
    if (!data) return;
    if (open && data.detail) {
      const slug = (open.code ?? "no-vendor").toLowerCase();
      downloadCsv(
        `vendor-${slug}-${range.from}-to-${range.to}.csv`,
        ["Product", "Unit", "Bought Qty", "Purchase Value", "Sold Qty", "Sales (excl. GST)", "Cost of Sold", "Gross Profit", "Margin %", "Stock Qty", "Stock Value"],
        [
          ...data.detail.products.map((p) => [p.name, p.unit, p.purchasedQty, p.purchaseValue, p.soldQty, p.sales, p.cost, p.grossProfit, p.marginPct, p.stockQty, p.stockValue]),
          [],
          ["Expenses", "", "", open.expenses],
          ["Net profit", "", "", open.netProfit],
          [],
          ["Date", "Source", "Category", "Amount", "Paid To", "Reference", "Notes"],
          ...data.detail.expenses.map((e) => [e.date.slice(0, 10), e.source === "PETTY_CASH" ? "Petty cash" : "Expense", e.category, e.amount, e.paidTo, e.reference, e.notes]),
        ],
      );
      return;
    }
    downloadCsv(
      `vendor-performance-${range.from}-to-${range.to}.csv`,
      [
        "Vendor", "Code", "Bought Qty", "Purchase Value", "Expenses", "Sold Qty", "Bills", "Sales (excl. GST)", "Cost of Sold", "Gross Profit",
        "Net Profit", "Net Margin %", "Stock Qty", "Stock Value", "Expense / Unit Sold", "Profit / Unit Sold", "Expense / Unit (spread)", "Profit / Unit (spread)",
      ],
      [
        ...sort.sorted.map((r) => [
          r.name, r.code, r.purchasedQty, r.purchaseValue, r.expenses, r.soldQty, r.bills, r.sales, r.cost, r.grossProfit, r.netProfit, r.netMarginPct,
          r.stockQty, r.stockValue, r.expensePerUnit, r.profitPerUnit, r.expensePerUnitSpread, r.profitPerUnitSpread,
        ]),
        ["TOTAL", "", "", data.totals.purchaseValue, data.totals.expenses, "", "", data.totals.sales, data.totals.cost, data.totals.grossProfit, data.totals.netProfit, "", "", data.totals.stockValue],
      ],
    );
  }

  const picker = (
    <Select value={vendor} onChange={(e) => onVendor(e.target.value)} className="w-full sm:w-64" aria-label="Vendor">
      <option value="">All vendors</option>
      {rows.map((r) => (
        <option key={r.vendorId ?? NONE} value={r.vendorId ?? NONE}>
          {r.name}
        </option>
      ))}
      {/* Keep the picked vendor in the list even when it has nothing in this period */}
      {vendor && !open && <option value={vendor}>Selected vendor</option>}
    </Select>
  );

  return (
    <ReportFrame
      title={open ? `Vendor Performance · ${open.name}` : "Vendor Performance"}
      period={periodLabel(range)}
      controls={
        <>
          {rangeBar}
          {picker}
        </>
      }
      onCsv={csv}
      loading={loading}
      error={error}
      onRetry={reload}
      hasData={!!data}
    >
      {data &&
        (vendor ? (
          open ? (
            <VendorDetail row={open} detail={data.detail} onBack={() => onVendor("")} />
          ) : (
            <Card>
              <p className="py-6 text-center text-sm text-slate-500">
                Nothing bought, sold, spent or in stock for this vendor in this period.{" "}
                <button type="button" className="font-medium text-brand-700 underline" onClick={() => onVendor("")}>
                  Show all vendors
                </button>
              </p>
            </Card>
          )
        ) : (
          <>
            <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
              <StatCard label="Purchase Value" value={inr(data.totals.purchaseValue)} sub="Goods received, excl. GST" />
              <StatCard label="Vendor Expenses" value={inr(data.totals.expenses)} sub="Booked against a vendor" />
              <StatCard label="Sales" value={inr(data.totals.sales)} sub="Excl. GST, net of returns" />
              <StatCard label="Gross Profit" value={<span className={signed(data.totals.grossProfit)}>{inr(data.totals.grossProfit)}</span>} sub="Sales − cost of sold" />
              <StatCard label="Net Profit" value={<span className={signed(data.totals.netProfit)}>{inr(data.totals.netProfit)}</span>} sub="Gross profit − vendor expenses" />
              <StatCard label="Stock Now" value={inr(data.totals.stockValue)} sub="At cost, today" />
            </div>
            <Card bodyClassName="p-0">
              <Table>
                <thead>
                  <tr>
                    <SortTh label="Vendor" k="name" sort={sort} />
                    <SortTh label="Purchase" k="purchaseValue" sort={sort} right />
                    <SortTh label="Expenses" k="expenses" sort={sort} right />
                    <SortTh label="Sold Qty" k="soldQty" sort={sort} right />
                    <SortTh label="Sales" k="sales" sort={sort} right />
                    <SortTh label="Cost of Sold" k="cost" sort={sort} right />
                    <SortTh label="Gross Profit" k="grossProfit" sort={sort} right />
                    <SortTh label="Net Profit" k="netProfit" sort={sort} right />
                    <SortTh label="Stock" k="stockValue" sort={sort} right />
                    <SortTh label="Exp / Unit" k="expensePerUnit" sort={sort} right />
                    <SortTh label="Profit / Unit" k="profitPerUnit" sort={sort} right />
                  </tr>
                </thead>
                <tbody>
                  {!rows.length ? (
                    <EmptyRow colSpan={11}>Nothing bought, sold or spent in this period</EmptyRow>
                  ) : (
                    sort.sorted.map((r) => (
                      <tr
                        key={r.vendorId ?? NONE}
                        className="cursor-pointer hover:bg-slate-50"
                        onClick={() => onVendor(r.vendorId ?? NONE)}
                        onKeyDown={(e) => e.key === "Enter" && onVendor(r.vendorId ?? NONE)}
                        tabIndex={0}
                        title="Open this vendor"
                      >
                        <Td>
                          <span className={cx("font-medium", r.vendorId ? "text-brand-700" : "text-slate-600")}>{r.name}</span>
                          {r.code && <p className="text-xs text-slate-500">{r.code}</p>}
                        </Td>
                        <Td right>{inr(r.purchaseValue)}</Td>
                        <Td right>
                          {inr(r.expenses)}
                          {r.expenseCount > 0 && <p className="text-xs text-slate-500">{r.expenseCount} entries</p>}
                        </Td>
                        <Td right>
                          {qty(r.soldQty)}
                          {r.bills > 0 && <p className="text-xs text-slate-500">{r.bills} bills</p>}
                        </Td>
                        <Td right className="font-medium">
                          {inr(r.sales)}
                        </Td>
                        <Td right>{inr(r.cost)}</Td>
                        <Td right className={signed(r.grossProfit)}>
                          {inr(r.grossProfit)}
                        </Td>
                        <Td right className={cx("font-medium", signed(r.netProfit))}>
                          {inr(r.netProfit)}
                          {r.sales > 0 && <p className="text-xs font-normal text-slate-500">{r.netMarginPct}%</p>}
                        </Td>
                        <Td right>
                          {inr(r.stockValue)}
                          <p className="text-xs text-slate-500">{qty(r.stockQty)} units</p>
                        </Td>
                        <Td right>{money(r.expensePerUnit)}</Td>
                        <Td right className={r.profitPerUnit !== null ? signed(r.profitPerUnit) : undefined}>
                          {money(r.profitPerUnit)}
                          {r.mixedUnits && <p className="text-xs text-amber-700">mixed units</p>}
                        </Td>
                      </tr>
                    ))
                  )}
                </tbody>
                {rows.length > 0 && (
                  <tfoot>
                    <TotalRow>
                      <Td>Total · {rows.length} vendors</Td>
                      <Td right>{inr(data.totals.purchaseValue)}</Td>
                      <Td right>{inr(data.totals.expenses)}</Td>
                      <Td />
                      <Td right>{inr(data.totals.sales)}</Td>
                      <Td right>{inr(data.totals.cost)}</Td>
                      <Td right>{inr(data.totals.grossProfit)}</Td>
                      <Td right>{inr(data.totals.netProfit)}</Td>
                      <Td right>{inr(data.totals.stockValue)}</Td>
                      <Td />
                      <Td />
                    </TotalRow>
                  </tfoot>
                )}
              </Table>
              <p className="no-print border-t border-slate-100 px-3 py-2 text-xs text-slate-400">
                Sold goods are traced to the vendor through the batch they came in on (GRN), including branch transfers and unpacked packs. Sales and
                profit are excl. GST and net of returns. Expenses count only when booked against the vendor (Expenses, Petty Cash or a van campaign) and are
                charged in full to this period. Stock is as of today. Click a vendor to open it.
              </p>
            </Card>
          </>
        ))}
    </ReportFrame>
  );
}

function VendorDetail({ row: r, detail, onBack }: { row: VendorRow; detail?: VendorPerformance["detail"]; onBack: () => void }) {
  const products = detail?.products ?? EMPTY_PRODUCTS;
  const expenses = detail?.expenses ?? [];
  const sort = useSort<ProductRow, keyof ProductRow>(products, "sales");
  const unitsHandled = r.soldQty + r.stockQty;

  return (
    <div className="space-y-4">
      <div className="no-print flex flex-wrap items-center gap-2">
        <Button variant="secondary" icon={<ArrowLeft className="size-4" />} onClick={onBack}>
          All vendors
        </Button>
        <p className="text-sm text-slate-500">
          <span className="font-semibold text-slate-900">{r.name}</span>
          {r.code && <span> · {r.code}</span>}
          {r.vendorId && (
            <>
              {" · "}
              <ReportLink href={`/vendors/${r.vendorId}`} perms={["vendors.view"]} className="text-brand-700 hover:underline">
                Vendor page
              </ReportLink>
            </>
          )}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Purchase Value" value={inr(r.purchaseValue)} sub={`${qty(r.purchasedQty)} units received`} />
        <StatCard label="Expenses" value={inr(r.expenses)} sub={`${r.expenseCount} entries`} />
        <StatCard label="Sold" value={inr(r.sales)} sub={`${qty(r.soldQty)} units · ${r.bills} bills`} />
        <StatCard label="Gross Profit" value={<span className={signed(r.grossProfit)}>{inr(r.grossProfit)}</span>} sub="Sales − cost of sold" />
        <StatCard label="Net Profit" value={<span className={signed(r.netProfit)}>{inr(r.netProfit)}</span>} sub={r.sales > 0 ? `${r.netMarginPct}% of sales` : "Gross profit − expenses"} />
        <StatCard label="Stock Now" value={inr(r.stockValue)} sub={`${qty(r.stockQty)} units at cost`} />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="How the profit adds up">
          <dl className="space-y-1.5 text-sm">
            <Line label="Sales (excl. GST, net of returns)" value={inr(r.sales)} />
            <Line label={`− Cost of the ${qty(r.soldQty)} units sold (purchase price)`} value={inr(r.cost)} />
            <Line label="= Gross profit" value={inr(r.grossProfit)} strong tone={r.grossProfit} />
            <Line label={`− Expenses booked against ${r.vendorId ? "this vendor" : "no vendor"}`} value={inr(r.expenses)} />
            <Line label="= Net profit" value={inr(r.netProfit)} strong tone={r.netProfit} />
          </dl>
        </Card>
        <Card title="Per unit">
          <dl className="space-y-1.5 text-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Expenses on the units sold so far</p>
            <Line label="Expense per unit sold" value={money(r.expensePerUnit)} />
            <Line label="Profit per unit sold" value={money(r.profitPerUnit)} strong tone={r.profitPerUnit ?? 0} />
            <p className="pt-2 text-xs font-medium uppercase tracking-wide text-slate-500">
              If all stock sells · expenses spread over {qty(unitsHandled)} units (sold + in stock)
            </p>
            <Line label="Expense per unit" value={money(r.expensePerUnitSpread)} />
            <Line label="Profit per unit" value={money(r.profitPerUnitSpread)} strong tone={r.profitPerUnitSpread ?? 0} />
          </dl>
          {r.mixedUnits && <p className="mt-2 text-xs text-amber-700">This vendor&apos;s products are sold in different units (bags, litres…), so per-unit figures mix them. See the products below.</p>}
        </Card>
      </div>

      <Card title="Products" bodyClassName="p-0">
        <Table>
          <thead>
            <tr>
              <SortTh label="Product" k="name" sort={sort} />
              <SortTh label="Bought" k="purchaseValue" sort={sort} right />
              <SortTh label="Sold Qty" k="soldQty" sort={sort} right />
              <SortTh label="Sales" k="sales" sort={sort} right />
              <SortTh label="Cost of Sold" k="cost" sort={sort} right />
              <SortTh label="Gross Profit" k="grossProfit" sort={sort} right />
              <SortTh label="Margin" k="marginPct" sort={sort} right />
              <SortTh label="Stock" k="stockValue" sort={sort} right />
            </tr>
          </thead>
          <tbody>
            {!products.length ? (
              <EmptyRow colSpan={8}>No products bought, sold or in stock</EmptyRow>
            ) : (
              sort.sorted.map((p) => (
                <tr key={p.productId} className="hover:bg-slate-50">
                  <Td>
                    <ReportLink href={`/products/${p.productId}`} perms={["products.view"]} className="font-medium text-slate-900 hover:text-brand-700">
                      {p.name}
                    </ReportLink>
                  </Td>
                  <Td right>
                    {inr(p.purchaseValue)}
                    {p.purchasedQty > 0 && (
                      <p className="text-xs text-slate-500">
                        {qty(p.purchasedQty)} {p.unit}
                      </p>
                    )}
                  </Td>
                  <Td right>
                    {qty(p.soldQty)} <span className="text-xs text-slate-500">{p.unit}</span>
                  </Td>
                  <Td right className="font-medium">
                    {inr(p.sales)}
                  </Td>
                  <Td right>{inr(p.cost)}</Td>
                  <Td right className={signed(p.grossProfit)}>
                    {inr(p.grossProfit)}
                  </Td>
                  <Td right>{p.sales > 0 ? `${p.marginPct}%` : "—"}</Td>
                  <Td right>
                    {inr(p.stockValue)}
                    <p className="text-xs text-slate-500">
                      {qty(p.stockQty)} {p.unit}
                    </p>
                  </Td>
                </tr>
              ))
            )}
          </tbody>
        </Table>
      </Card>

      <Card title={`Expenses · ${inr(r.expenses)}`} bodyClassName="p-0">
        <Table>
          <thead>
            <tr>
              <Th>Date</Th>
              <Th>Category</Th>
              <Th>Paid To</Th>
              <Th>Ref</Th>
              <Th right>Amount</Th>
            </tr>
          </thead>
          <tbody>
            {!expenses.length ? (
              <EmptyRow colSpan={5}>
                {r.vendorId ? "No expenses booked against this vendor in this period. Pick the vendor when adding an expense." : "Expenses without a vendor are not part of this report."}
              </EmptyRow>
            ) : (
              expenses.map((e) => (
                <tr key={e.id} className="hover:bg-slate-50">
                  <Td className="whitespace-nowrap">{date(e.date)}</Td>
                  <Td>
                    <span className="font-medium text-slate-900">{e.category}</span>
                    <p className="text-xs text-slate-500">
                      {e.source === "PETTY_CASH" ? "Petty cash" : e.mode ? modeLabel(e.mode as PaymentMode) : "Expense"}
                      {e.vanTrip && (
                        <>
                          {" · "}
                          <ReportLink href={`/van/${e.vanTrip.id}`} perms={["van.view"]} className="text-brand-700 hover:underline">
                            {e.vanTrip.tripNo}
                          </ReportLink>
                        </>
                      )}
                    </p>
                    {e.notes && <p className="max-w-72 truncate text-xs text-slate-500">{e.notes}</p>}
                  </Td>
                  <Td>{e.paidTo || "—"}</Td>
                  <Td className="font-mono text-xs">{e.reference || "—"}</Td>
                  <Td right className="font-medium">
                    {inr(e.amount)}
                  </Td>
                </tr>
              ))
            )}
          </tbody>
          {expenses.length > 0 && (
            <tfoot>
              <TotalRow>
                <Td colSpan={4}>Total · {expenses.length} entries</Td>
                <Td right>{inr(r.expenses)}</Td>
              </TotalRow>
            </tfoot>
          )}
        </Table>
      </Card>
    </div>
  );
}

function Line({ label, value, strong, tone }: { label: string; value: string; strong?: boolean; tone?: number }) {
  return (
    <div className={cx("flex items-baseline justify-between gap-3", strong && "border-t border-slate-100 pt-1.5 font-semibold text-slate-900")}>
      <dt className={strong ? undefined : "text-slate-600"}>{label}</dt>
      <dd className={cx("num whitespace-nowrap", tone !== undefined && tone < 0 && "text-red-600")}>{value}</dd>
    </div>
  );
}
