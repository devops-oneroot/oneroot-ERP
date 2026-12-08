"use client";

import { FilePenLine, Mail, RotateCcw, Trash2 } from "lucide-react";
import { useState } from "react";
import { ProductPicker } from "@/components/pickers";
import { Badge, Button, Card, Input, Modal, Table, Td, Textarea, Th, cx, errMsg, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { CHARGES_GST_RATE } from "@/lib/gst";
import { dateTime, inr, n, qty, round2 } from "@/lib/format";
import type { PoChange, PoRevision, Product, PurchaseOrder } from "@/lib/types";

interface Line {
  key: string;
  /** Existing PO line; empty for a line added here */
  poItemId?: string;
  productId: string;
  name: string;
  sku: string;
  unit: string;
  gstRate: number;
  quantity: string;
  rate: string;
  discountPct: string;
  /** Already received (passed + rejected + damaged + expired) */
  received: number;
  orig?: { quantity: number; rate: number; discountPct: number };
  removed?: boolean;
}

const lineValue = (l: Line) => {
  const taxable = round2(n(l.quantity) * n(l.rate) * (1 - n(l.discountPct) / 100));
  return { taxable, amount: round2(taxable * (1 + l.gstRate / 100)) };
};

/** Same sums as the backend (poTotals): items at their own GST, charges at theirs, rounded to the rupee */
function totalOf(lines: Line[], po: PurchaseOrder) {
  const live = lines.filter((l) => !l.removed).map(lineValue);
  const subtotal = round2(live.reduce((s, l) => s + l.taxable, 0));
  const items = round2(live.reduce((s, l) => s + l.amount, 0));
  const charge = (amt: unknown, rate: unknown) => (n(amt) > 0 ? round2((n(amt) * n(rate ?? CHARGES_GST_RATE)) / 100) : 0);
  const tax = round2(items - subtotal + charge(po.transportCharges, po.transportGstRate) + charge(po.otherCharges, po.otherChargesGstRate));
  return Math.round(round2(subtotal + n(po.transportCharges) + n(po.otherCharges) + tax));
}

const changed = (l: Line) =>
  !l.orig || l.removed || n(l.quantity) !== l.orig.quantity || n(l.rate) !== l.orig.rate || n(l.discountPct) !== l.orig.discountPct;

/**
 * Amend an approved PO (L2 and above): change quantities or rates, remove lines, add products the vendor supplies.
 * Lines with goods already received keep their rate and can't go below what was received. The PO keeps its number
 * and gets the next revision; the changes alone can then be emailed to the vendor.
 */
export function PoAmendModal({ po, onClose, onDone }: { po: PurchaseOrder; onClose: () => void; onDone: (revision: number) => void }) {
  const toast = useToast();
  const [lines, setLines] = useState<Line[]>(() =>
    (po.items ?? []).map((i) => ({
      key: i.id,
      poItemId: i.id,
      productId: i.productId,
      name: i.product.name,
      sku: i.product.sku,
      unit: i.product.unit,
      gstRate: n(i.gstRate),
      quantity: String(n(i.quantity)),
      rate: String(n(i.rate)),
      discountPct: String(n(i.discountPct)),
      received: round2(n(i.passedQty) + n(i.rejectedQty) + n(i.damagedQty) + n(i.expiredQty)),
      orig: { quantity: n(i.quantity), rate: n(i.rate), discountPct: n(i.discountPct) },
    })),
  );
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const set = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  function addProduct(p: Product) {
    if (lines.some((l) => l.productId === p.id && !l.removed)) return toast.error(`${p.name} is already on this PO — change its quantity instead`);
    // A line removed here and picked again comes back as it was
    const gone = lines.find((l) => l.productId === p.id && l.removed);
    if (gone) return set(gone.key, { removed: false });
    setLines((ls) => [
      ...ls,
      {
        key: `new-${p.id}`,
        productId: p.id,
        name: p.name,
        sku: p.sku,
        unit: p.unit,
        gstRate: n(p.gstRate),
        quantity: "1",
        rate: n(p.purchasePrice) ? String(n(p.purchasePrice)) : "",
        discountPct: "0",
        received: 0,
      },
    ]);
  }

  const before = n(po.totalAmount);
  const after = totalOf(lines, po);
  const edits = lines.filter(changed);
  const problems = lines
    .filter((l) => !l.removed)
    .flatMap((l) => {
      const out: string[] = [];
      if (!(n(l.quantity) > 0)) out.push(`${l.name}: enter the quantity`);
      else if (n(l.quantity) < l.received) out.push(`${l.name}: ${qty(l.received)} already received — quantity can't go below that`);
      if (!(n(l.rate) > 0)) out.push(`${l.name}: enter the rate`);
      return out;
    });
  if (!lines.some((l) => !l.removed)) problems.push("A PO needs at least one item");

  async function save() {
    if (!edits.length) return toast.error("Nothing has been changed");
    if (problems.length) return toast.error(problems[0]);
    if (reason.trim().length < 5) return toast.error("Say why the PO is being amended");
    setSaving(true);
    try {
      const r = await api.post<{ revision: number }>(`/purchase-orders/${po.id}/amend`, {
        reason: reason.trim(),
        items: lines
          .filter((l) => !l.removed)
          .map((l) => ({ poItemId: l.poItemId, productId: l.productId, quantity: n(l.quantity), rate: n(l.rate), discountPct: n(l.discountPct) })),
      });
      toast.success(`${po.poNo} amended — Rev ${r.revision}`);
      onDone(r.revision);
    } catch (e) {
      toast.error(errMsg(e));
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="xl"
      onClose={onClose}
      title={`Amend ${po.poNo} (Rev ${(po.revision ?? 0) + 1})`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={<FilePenLine className="size-4" />} onClick={save} loading={saving} disabled={!edits.length}>
            Save Amendment
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-slate-600">
        Change what was agreed with the vendor over a call or mail. The PO keeps its number, no re-approval is needed, and goods inward then goes by the
        amended lines. Lines with goods already received keep their rate and can&apos;t go below what was received.
      </p>
      <Table>
        <thead>
          <tr>
            <Th>Product</Th>
            <Th right>Received</Th>
            <Th right>Quantity</Th>
            <Th right>Rate</Th>
            <Th right>Disc. %</Th>
            <Th right>Amount</Th>
            <Th />
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => {
            const locked = l.received > 0;
            const v = lineValue(l);
            return (
              <tr key={l.key} className={cx(l.removed && "opacity-60", !l.removed && changed(l) && "bg-amber-50/60")}>
                <Td className="min-w-44">
                  <p className={cx("font-medium text-slate-900", l.removed && "line-through")}>{l.name}</p>
                  <p className="text-xs text-slate-500">
                    {l.sku} · GST {l.gstRate}%
                    {!l.orig && <span className="ml-1.5"><Badge tone="green">New</Badge></span>}
                    {l.removed && <span className="ml-1.5"><Badge tone="red">Removed</Badge></span>}
                  </p>
                </Td>
                <Td right className={l.received ? "text-brand-700" : "text-slate-300"}>
                  {l.received ? `${qty(l.received)} ${l.unit}` : "—"}
                </Td>
                <Td right>
                  <Input
                    type="number"
                    min={l.received || 0}
                    step="any"
                    className="w-24 text-right"
                    value={l.quantity}
                    disabled={l.removed}
                    onChange={(e) => set(l.key, { quantity: e.target.value })}
                  />
                  {l.orig && n(l.quantity) !== l.orig.quantity && !l.removed && <p className="mt-0.5 text-xs text-slate-500">was {qty(l.orig.quantity)}</p>}
                </Td>
                <Td right>
                  <Input
                    type="number"
                    min={0}
                    step="any"
                    className="w-24 text-right"
                    value={l.rate}
                    disabled={l.removed || locked}
                    title={locked ? "Goods already received at this rate" : undefined}
                    onChange={(e) => set(l.key, { rate: e.target.value })}
                  />
                  {l.orig && n(l.rate) !== l.orig.rate && !l.removed && <p className="mt-0.5 text-xs text-slate-500">was {inr(l.orig.rate)}</p>}
                </Td>
                <Td right>
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    step="any"
                    className="w-20 text-right"
                    value={l.discountPct}
                    disabled={l.removed || locked}
                    onChange={(e) => set(l.key, { discountPct: e.target.value })}
                  />
                </Td>
                <Td right className="num font-medium text-slate-900">
                  {l.removed ? <span className="text-slate-400 line-through">{inr(v.amount)}</span> : inr(v.amount)}
                </Td>
                <Td right>
                  {l.removed ? (
                    <Button size="sm" variant="secondary" icon={<RotateCcw className="size-3.5" />} onClick={() => set(l.key, { removed: false })}>
                      Undo
                    </Button>
                  ) : !l.orig ? (
                    <Button size="sm" variant="secondary" icon={<Trash2 className="size-3.5" />} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>
                      Remove
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Trash2 className="size-3.5" />}
                      disabled={locked}
                      title={locked ? `${qty(l.received)} already received — set the quantity to ${qty(l.received)} to close the rest` : undefined}
                      onClick={() => set(l.key, { removed: true })}
                    >
                      Remove
                    </Button>
                  )}
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>

      <div className="mt-3">
        <ProductPicker vendorId={po.vendorId} onPick={addProduct} placeholder={`Add a product ${po.vendor?.name ?? "the vendor"} supplies…`} />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">
            Reason for the amendment <span className="text-red-600">*</span>
          </span>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Vendor called on 08-Dec: item X out of stock, Y added instead" />
          <span className="mt-1 block text-xs text-slate-500">Kept on the PO&apos;s history. Not sent to the vendor.</span>
        </label>
        <div className="rounded-lg bg-slate-50 p-3 text-sm">
          <div className="flex justify-between">
            <span className="text-slate-500">PO total now</span>
            <span className="num">{inr(before)}</span>
          </div>
          <div className="mt-1 flex justify-between font-semibold text-slate-900">
            <span>After amendment</span>
            <span className="num">{inr(after)}</span>
          </div>
          <div className={cx("mt-1 flex justify-between text-xs", after > before ? "text-amber-700" : after < before ? "text-brand-700" : "text-slate-400")}>
            <span>Difference</span>
            <span className="num">
              {after > before ? "+" : after < before ? "−" : ""}
              {inr(Math.abs(after - before))}
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {edits.length ? `${edits.length} line${edits.length === 1 ? "" : "s"} changed` : "Nothing changed yet"}
            {problems.length > 0 && <span className="block text-red-600">{problems[0]}</span>}
          </p>
        </div>
      </div>
    </Modal>
  );
}

function ChangeRow({ c, i }: { c: PoChange; i: number }) {
  const tone = c.type === "ADDED" ? "green" : c.type === "REMOVED" ? "red" : "amber";
  const fromTo = (a: string | undefined, b: string | undefined) =>
    a !== undefined && b !== undefined && a !== b ? (
      <>
        <span className="text-slate-400 line-through">{a}</span> → <span className="font-medium text-slate-900">{b}</span>
      </>
    ) : (
      (b ?? a ?? "—")
    );
  const q = (v?: number) => (v === undefined ? undefined : `${qty(v)} ${c.unit}`);
  const r = (v?: number, d?: number) => (v === undefined ? undefined : `${inr(v)}${d ? ` −${d}%` : ""}`);
  return (
    <tr>
      <Td className="text-slate-400">{i + 1}</Td>
      <Td className="min-w-40">
        <p className="font-medium text-slate-900">{c.name}</p>
        <p className="text-xs text-slate-500">{c.sku}</p>
      </Td>
      <Td>
        <Badge tone={tone}>{c.type === "ADDED" ? "Added" : c.type === "REMOVED" ? "Removed" : "Changed"}</Badge>
      </Td>
      <Td right className="whitespace-nowrap">
        {c.type === "REMOVED" ? <span className="text-slate-400 line-through">{q(c.oldQty)}</span> : fromTo(q(c.oldQty), q(c.newQty))}
        {c.received ? <p className="text-xs text-slate-500">{qty(c.received)} received</p> : null}
      </Td>
      <Td right className="whitespace-nowrap">
        {c.type === "REMOVED" ? "—" : fromTo(r(c.oldRate, c.oldDiscountPct), r(c.newRate, c.newDiscountPct))}
      </Td>
      <Td right className="num whitespace-nowrap">
        {c.type === "REMOVED" ? <span className="text-slate-400 line-through">{inr(c.oldAmount)}</span> : fromTo(c.oldAmount !== undefined ? inr(c.oldAmount) : undefined, inr(c.newAmount))}
      </Td>
    </tr>
  );
}

/** The PO's amendments, newest first: what changed, who and why, and whether the changes were emailed to the vendor */
export function PoRevisions({ revisions, canEmail, onEmail }: { revisions: PoRevision[]; canEmail: boolean; onEmail: (revision: number) => void }) {
  if (!revisions.length) return null;
  return (
    <Card title={`Amendments (${revisions.length})`} className="no-print mb-4" bodyClassName="p-0">
      <div className="divide-y divide-slate-100">
        {revisions.map((r) => (
          <section key={r.id} className="py-3">
            <div className="flex flex-wrap items-start justify-between gap-2 px-3 sm:px-4">
              <div className="min-w-0">
                <p className="text-sm">
                  <span className="font-semibold text-slate-900">Rev {r.revision}</span>
                  <span className="text-slate-500">
                    {" "}
                    · {r.userName} · {dateTime(r.createdAt)}
                  </span>
                </p>
                <p className="mt-0.5 whitespace-pre-line text-sm text-slate-600">{r.reason}</p>
                <p className="mt-0.5 text-xs text-slate-500">
                  Total {inr(r.totalBefore)} → <span className="font-medium text-slate-800">{inr(r.totalAfter)}</span>
                </p>
              </div>
              {r.emailedAt ? (
                <Badge tone="green">
                  Emailed by {r.emailedBy ?? "—"} · {dateTime(r.emailedAt)}
                </Badge>
              ) : (
                canEmail && (
                  <Button size="sm" icon={<Mail className="size-3.5" />} onClick={() => onEmail(r.revision)}>
                    Email Changes to Vendor
                  </Button>
                )
              )}
            </div>
            <div className="mt-2">
              <Table>
                <thead>
                  <tr>
                    <Th>#</Th>
                    <Th>Product</Th>
                    <Th>Change</Th>
                    <Th right>Quantity</Th>
                    <Th right>Rate</Th>
                    <Th right>Amount</Th>
                  </tr>
                </thead>
                <tbody>
                  {r.changes.map((c, i) => (
                    <ChangeRow key={`${c.productId}-${i}`} c={c} i={i} />
                  ))}
                </tbody>
              </Table>
            </div>
          </section>
        ))}
      </div>
    </Card>
  );
}
