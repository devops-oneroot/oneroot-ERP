"use client";

import { amountInWords, date, inr, n, qty, round2 } from "@/lib/format";
import type { Sale, StoreSettings } from "@/lib/types";
import { modeLabel } from "@/lib/types";
import { letterhead } from "@/lib/letterhead";
import { PrintHeader, cx } from "./ui";

/** 1,23,456.50: table figures print without the ₹ sign, only the Total carries it */
const amtFmt = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amt = (v: number) => amtFmt.format(v);
/** 2.5% / 9% */
const pct = (v: number) => `${round2(v)}%`;

/** Printable GST tax invoice. Render inside a `.print-area` container. */
export function SaleInvoice({ sale, settings }: { sale: Sale; settings: StoreSettings | null }) {
  const items = sale.items ?? [];
  const total = n(sale.totalAmount);
  const paid = n(sale.paidAmount);
  const balance = Math.max(0, total - paid);
  const cancelled = sale.status === "CANCELLED";
  const inter = sale.isInterState;
  const c = sale.customer;
  const licences = [
    settings?.fertilizerLicenseNo && `Fert. Lic: ${settings.fertilizerLicenseNo}`,
    settings?.pesticideLicenseNo && `Pest. Lic: ${settings.pesticideLicenseNo}`,
    settings?.seedLicenseNo && `Seed Lic: ${settings.seedLicenseNo}`,
  ].filter(Boolean);
  const billAddress = c ? [c.village, c.address, c.city, c.state, c.pincode].filter(Boolean).join(", ") : "";
  const showDisc = items.some((i) => n(i.discountPct) > 0);

  // Lines as printed: rate before GST, Amount = taxable value, tax split into CGST / SGST (or IGST)
  const lines = items.map((i) => {
    const g = n(i.gstRate);
    const tax = n(i.taxAmount);
    const cgst = round2(tax / 2);
    return { i, g, rate: round2(n(i.rate) / (1 + g / 100)), taxable: n(i.taxableAmount), tax, cgst, sgst: round2(tax - cgst) };
  });

  // Tax by GST rate for the totals block; any paise left over from rounding goes to the largest rate,
  // so the lines add up to the bill's own CGST / SGST / IGST
  const byRate = new Map<number, { taxable: number; cgst: number; sgst: number; igst: number }>();
  for (const l of lines) {
    const cur = byRate.get(l.g) ?? { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    cur.taxable += l.taxable;
    cur.cgst += l.cgst;
    cur.sgst += l.sgst;
    cur.igst += l.tax;
    byRate.set(l.g, cur);
  }
  const rates = [...byRate.entries()].sort((a, b) => a[0] - b[0]);
  if (rates.length) {
    const big = rates.reduce((a, b) => (b[1].taxable > a[1].taxable ? b : a))[1];
    const sum = (k: "cgst" | "sgst" | "igst") => rates.reduce((s, [, v]) => s + v[k], 0);
    big.cgst += n(sale.cgst) - sum("cgst");
    big.sgst += n(sale.sgst) - sum("sgst");
    big.igst += n(sale.igst) - sum("igst");
  }
  const roundOff = n(sale.roundOff);
  // Head office, warehouse and the mall: every address prints, the billing branch marked
  const addresses = letterhead(settings);
  const notes = [sale.notes, settings?.invoiceFooter].filter(Boolean).join("\n");

  const th = "border border-slate-400 px-1.5 py-1 font-semibold";
  const td = "border-x border-slate-400 px-1.5 py-1.5 align-top";

  return (
    <div className="relative bg-surface text-[13px] leading-snug text-slate-900">
      {cancelled && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden">
          <span className="-rotate-[25deg] select-none border-8 border-red-500/30 px-8 py-2 text-7xl font-black tracking-widest text-red-500/25">
            CANCELLED
          </span>
        </div>
      )}

      {/* Store header */}
      <PrintHeader
        // The addresses print in their own strip below (all branches), not under the name
        store={settings && addresses.length ? { ...settings, address: null, city: null, state: null, pincode: null } : settings}
        title="Tax Invoice"
        number={sale.invoiceNo}
        status={cancelled ? { label: "Cancelled", tone: "red" } : null}
        details={
          <>
            {(settings?.phone || settings?.email) && (
              <p className="text-[10.5px] text-slate-500">{[settings?.phone && `Ph: ${settings.phone}`, settings?.email].filter(Boolean).join(" · ")}</p>
            )}
            {licences.length > 0 && <p className="text-[10.5px] text-slate-500">{licences.join(" · ")}</p>}
          </>
        }
      />

      {addresses.length > 0 && (
        <div className={cx("grid gap-2 border-b border-slate-300 py-2 text-[10.5px] leading-snug", addresses.length >= 3 ? "grid-cols-3" : addresses.length === 2 ? "grid-cols-2" : "grid-cols-1")}>
          {addresses.map((a) => {
            const billed = !!sale.branchId && a.branchId === sale.branchId;
            return (
              <div key={a.branchId ?? a.label} className={cx("rounded border px-2 py-1", billed ? "border-brand-600 bg-brand-50/60" : "border-slate-200")}>
                <p className="flex items-center justify-between gap-1 text-[9.5px] font-bold uppercase tracking-wide text-brand-800">
                  {a.label}
                  {billed && <span className="rounded bg-brand-700 px-1 py-px text-[8.5px] font-semibold normal-case tracking-normal text-white">Billed from</span>}
                </p>
                <p className="text-slate-700">{a.address}</p>
                {a.phone && <p className="text-slate-500">Ph: {a.phone}</p>}
              </div>
            );
          })}
        </div>
      )}

      {/* Bill-to and invoice meta */}
      <div className="grid grid-cols-2 gap-4 py-3">
        <div>
          <p className="text-[11px] font-semibold uppercase text-slate-500">Bill To</p>
          <p className="font-semibold">{c?.name ?? sale.customerName ?? "Cash customer"}</p>
          {(c?.phone ?? sale.customerPhone) && <p className="text-xs">Ph: {c?.phone ?? sale.customerPhone}</p>}
          {billAddress && <p className="text-xs">{billAddress}</p>}
          {c?.gstin && <p className="text-xs font-medium">GSTIN: {c.gstin}</p>}
        </div>
        <div className="text-right">
          <p>
            <span className="text-slate-500">Invoice no: </span>
            <span className="font-semibold">{sale.invoiceNo}</span>
          </p>
          <p>
            <span className="text-slate-500">Date: </span>
            {date(sale.saleDate)}
          </p>
          {sale.dueDate && (
            <p>
              <span className="text-slate-500">Due date: </span>
              {date(sale.dueDate)}
            </p>
          )}
          <p>
            <span className="text-slate-500">Payment: </span>
            {sale.payments && sale.payments.length > 1 ? sale.payments.map((p) => `${modeLabel(p.mode)} ${inr(p.amount)}`).join(" + ") : modeLabel(sale.paymentMode)}
          </p>
          {sale.govtReceiptNo && (
            <p>
              <span className="text-slate-500">Govt POS receipt: </span>
              <span className="font-semibold">{sale.govtReceiptNo}</span>
              {sale.aadhaarVerified ? " · Aadhaar verified" : ""}
            </p>
          )}
        </div>
      </div>

      {/* Items: full grid, tax split per line */}
      <table className="w-full border-collapse border border-slate-400 text-[11.5px]">
        <thead className="bg-slate-100 text-[11px]">
          <tr>
            <th rowSpan={2} className={cx(th, "w-6 text-center")}>#</th>
            <th rowSpan={2} className={cx(th, "text-left")}>Item &amp; Description</th>
            <th rowSpan={2} className={cx(th, "text-center")}>HSN<br />/SAC</th>
            <th rowSpan={2} className={cx(th, "text-right")}>Qty</th>
            <th rowSpan={2} className={cx(th, "text-right")}>Rate</th>
            {showDisc && <th rowSpan={2} className={cx(th, "text-right")}>Disc%</th>}
            {inter ? (
              <th colSpan={2} className={cx(th, "text-center")}>IGST</th>
            ) : (
              <>
                <th colSpan={2} className={cx(th, "text-center")}>CGST</th>
                <th colSpan={2} className={cx(th, "text-center")}>SGST</th>
              </>
            )}
            <th rowSpan={2} className={cx(th, "text-right")}>Amount</th>
          </tr>
          <tr>
            {(inter ? [0] : [0, 1]).map((k) => (
              <TaxHeads key={k} th={th} />
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map(({ i, g, rate, taxable, tax, cgst, sgst }, idx) => (
            <tr key={i.id} className="border-b border-slate-300">
              <td className={cx(td, "text-center")}>{idx + 1}</td>
              <td className={td}>
                <p className="font-medium">{i.productName}</p>
                {(i.product?.technicalName || i.product?.packSize) && (
                  <p className="text-[10.5px] text-slate-500">{[i.product?.technicalName, i.product?.packSize].filter(Boolean).join(" · ")}</p>
                )}
                {i.batchNo && <p className="text-[10.5px] text-slate-500">Batch: {i.batchNo}</p>}
                {i.serials && i.serials.length > 0 && <p className="font-mono text-[10.5px] text-slate-500">S/N {i.serials.map((s) => s.serialNo).join(", ")}</p>}
                {i.isFree ? (
                  <p className="text-[10.5px] text-slate-500">Free under scheme{i.scheme ? ` · ${i.scheme.name}` : ""}</p>
                ) : (
                  i.scheme && <p className="text-[10.5px] text-slate-500">Scheme · {i.scheme.name}</p>
                )}
                {n(i.returnedQty) > 0 && <p className="text-[10.5px] text-amber-700">Returned: {qty(i.returnedQty)}</p>}
              </td>
              <td className={cx(td, "text-center")}>{i.hsnCode || "—"}</td>
              <td className={cx(td, "num text-right")}>
                {n(i.quantity).toFixed(2)}
                <br />
                <span className="text-[10.5px] text-slate-500">{i.unit}</span>
              </td>
              <td className={cx(td, "num text-right")}>{amt(rate)}</td>
              {showDisc && <td className={cx(td, "num text-right")}>{n(i.discountPct) ? n(i.discountPct).toFixed(2) : "—"}</td>}
              {inter ? (
                <>
                  <td className={cx(td, "num text-right")}>{pct(g)}</td>
                  <td className={cx(td, "num text-right")}>{amt(tax)}</td>
                </>
              ) : (
                <>
                  <td className={cx(td, "num text-right")}>{pct(g / 2)}</td>
                  <td className={cx(td, "num text-right")}>{amt(cgst)}</td>
                  <td className={cx(td, "num text-right")}>{pct(g / 2)}</td>
                  <td className={cx(td, "num text-right")}>{amt(sgst)}</td>
                </>
              )}
              <td className={cx(td, "num text-right")}>{amt(taxable)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* Amount in words + notes | totals, then the signature */}
      <div className="grid grid-cols-[1fr_300px] border-x border-b border-slate-400">
        <div className="space-y-3 border-r border-slate-400 p-2 text-[12px]">
          <div>
            <p className="text-slate-600">Total In Words</p>
            <p className="font-semibold italic">{amountInWords(total)}</p>
          </div>
          {notes && (
            <div>
              <p className="text-slate-600">Notes</p>
              <p className="whitespace-pre-line">{notes}</p>
            </div>
          )}
        </div>
        <dl className="text-[12px]">
          <Row label="Sub Total" value={amt(n(sale.subtotal))} />
          {rates.map(([r, v]) =>
            inter ? (
              <Row key={r} label={`IGST${round2(r)} (${pct(r)})`} value={amt(v.igst)} />
            ) : (
              <div key={r}>
                <Row label={`CGST${round2(r / 2)} (${pct(r / 2)})`} value={amt(v.cgst)} />
                <Row label={`SGST${round2(r / 2)} (${pct(r / 2)})`} value={amt(v.sgst)} />
              </div>
            ),
          )}
          {roundOff !== 0 && <Row label="Round Off" value={`${roundOff > 0 ? "+" : "−"} ${amt(Math.abs(roundOff))}`} />}
          <div className="flex justify-between border-t border-slate-400 px-2 py-1.5 text-[13px] font-bold">
            <dt>Total</dt>
            <dd className="num">{inr(total)}</dd>
          </div>
          {!cancelled && balance > 0 && (
            <>
              <Row label="Paid" value={amt(paid)} />
              <Row label="Balance Due" value={inr(balance)} strong />
            </>
          )}
        </dl>
        <div className="border-r border-t border-slate-400 p-2 text-[10.5px] text-slate-600">
          Goods once sold will be taken back only as per store policy. Subject to Bangalore jurisdiction.
        </div>
        <div className="flex h-24 flex-col justify-between border-t border-slate-400 p-2 text-center text-[11px]">
          <p className="font-semibold">For {settings?.storeName ?? "the store"}</p>
          <p className="text-slate-600">Authorized Signature</p>
        </div>
      </div>
    </div>
  );
}

function TaxHeads({ th }: { th: string }) {
  return (
    <>
      <th className={cx(th, "text-right")}>%</th>
      <th className={cx(th, "text-right")}>Amt</th>
    </>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between px-2 py-0.5">
      <dt className="text-slate-600">{label}</dt>
      <dd className={strong ? "num font-semibold text-red-700" : "num"}>{value}</dd>
    </div>
  );
}
