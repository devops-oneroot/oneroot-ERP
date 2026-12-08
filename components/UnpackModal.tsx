"use client";

import { AlertTriangle, CheckCircle2, PackageOpen, Plus, Scale, Trash2, Undo2 } from "lucide-react";
import { useState } from "react";
import { ProductForm } from "@/components/ProductForm";
import { ProductPicker } from "@/components/pickers";
import { Badge, Button, Card, DateInput, ErrorBox, Input, Modal, Select, Spinner, Table, Td, Textarea, Th, cx, errMsg, useConfirm, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { date, dateTime, inr, n, qty, round2, today } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import { approvalLevel } from "@/lib/permissions";
import type { Product, Unpack } from "@/lib/types";

const DEFAULT_BATCH = "DEFAULT";

interface Source {
  batch: {
    id: string;
    batchNo: string;
    quantity: string | number;
    costPrice: string | number;
    expiryDate?: string | null;
    product: { id: string; name: string; sku: string; unit: string; mrp: string | number; purchasePrice: string | number; trackSerial: boolean };
  };
  vendor: { id: string; name: string } | null;
  grn: { id: string; grnNo: string } | null;
  recipe: {
    from: string;
    lines: { product: { id: string; name: string; sku: string; unit: string; mrp: string | number; trackBatch: boolean }; qtyPerPack: number; share: number | null }[];
  } | null;
}

interface Line {
  productId: string;
  name: string;
  sku: string;
  unit: string;
  mrp: number;
  trackBatch: boolean;
  qtyPerPack: string;
  /** Cost of one unit (excl. GST) */
  unitCost: string;
  /** Cost of this line in one pack = qty per pack x cost each; typing either fills the other */
  lineTotal: string;
  /** Share of the pack's cost last time (from the saved contents) */
  share: number | null;
  /** Batch-tracked product out of a pack without a batch: its own batch no. and dates */
  batchNo: string;
  mfgDate: string;
  expiryDate: string;
}

type Split = "manual" | "last" | "mrp";

const totalOf = (q: unknown, each: unknown) => (n(q) > 0 && each !== "" ? String(round2(n(q) * n(each))) : "");
const eachOf = (q: unknown, total: unknown) => (n(q) > 0 && total !== "" ? String(round2(n(total) / n(q))) : "");

/** Spread one pack's cost over its contents: as last time, or by MRP x quantity (equally per unit when MRPs are missing) */
function splitCost(lines: Line[], packCost: number, mode: Split): Line[] {
  if (mode === "manual" || !lines.length) return lines;
  const units = lines.reduce((s, l) => s + n(l.qtyPerPack), 0);
  const mrpWeight = lines.reduce((s, l) => s + l.mrp * n(l.qtyPerPack), 0);
  const useLast = mode === "last" && lines.every((l) => l.share !== null);
  return lines.map((l) => {
    const q = n(l.qtyPerPack);
    if (!q) return { ...l, unitCost: "", lineTotal: "" };
    const share = useLast ? l.share! : mrpWeight > 0 && lines.every((x) => x.mrp > 0) ? (l.mrp * q) / mrpWeight : units ? q / units : 0;
    const each = round2((packCost * share) / q);
    return { ...l, unitCost: String(each), lineTotal: totalOf(q, each) };
  });
}

const blankLine = (p: { id: string; name: string; sku: string; unit: string; mrp?: unknown; trackBatch?: boolean }, qtyPerPack = "1", share: number | null = null): Line => ({
  productId: p.id,
  name: p.name,
  sku: p.sku,
  unit: p.unit,
  mrp: n(p.mrp),
  trackBatch: !!p.trackBatch,
  qtyPerPack,
  unitCost: "",
  lineTotal: "",
  share,
  batchNo: "",
  mfgDate: "",
  expiryDate: "",
});

/**
 * Unpack (L2 and above, from Stock & Batches): a product bought as one item is opened into the products inside it.
 * The pack leaves stock and only the products inside stay in stock, each with its share of the pack's cost. The costs
 * should add up to the pack's cost; if they don't, a reason is required (the difference goes to the books as a stock
 * gain / loss). The purchase amount, PO, bill and payable don't change.
 */
export function UnpackModal({ batchId, onClose, onDone }: { batchId: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { data: src, error, loading, reload } = useApi<Source>("/unpacks/source", { batchId });
  return (
    <Modal open size="xl" onClose={onClose} title="Unpack into Products" scrollBody>
      {error ? (
        <ErrorBox message={error} onRetry={reload} />
      ) : loading || !src ? (
        <Spinner />
      ) : (
        <UnpackForm
          src={src}
          onClose={onClose}
          onDone={() => {
            toast.success("Unpacked");
            onDone();
          }}
        />
      )}
    </Modal>
  );
}

function UnpackForm({ src, onClose, onDone }: { src: Source; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const pack = src.batch.product;
  const available = n(src.batch.quantity);
  // The cost of this lot (what it was received at, excl. GST): what the contents' costs should add up to
  const packCost = round2(n(src.batch.costPrice));
  const listPrice = round2(n(pack.purchasePrice));
  const packHasBatch = src.batch.batchNo !== DEFAULT_BATCH;
  const lastTime = !!src.recipe?.lines.length && src.recipe.lines.every((l) => l.share !== null);
  const [packQty, setPackQty] = useState(String(available));
  const [mode, setMode] = useState<Split>(lastTime ? "last" : "manual");
  const [lines, setLines] = useState<Line[]>(() =>
    splitCost(
      (src.recipe?.lines ?? []).map((l) => blankLine(l.product, String(l.qtyPerPack), l.share)),
      packCost,
      lastTime ? "last" : "manual",
    ),
  );
  const [note, setNote] = useState("");
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);

  // Worked-out costs follow every change of quantity or split (typed costs are left as typed)
  const update = (next: Line[], m: Split = mode) => setLines(splitCost(next, packCost, m));
  const changeMode = (m: Split) => {
    setMode(m);
    update(lines, m);
  };
  const edit = (i: number, patch: Partial<Line>) => update(lines.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  // Typing a cost switches to "enter by hand" so it isn't overwritten
  const editCost = (i: number, patch: Partial<Line>) => {
    setMode("manual");
    setLines(lines.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  };

  function add(p: { id: string; name: string; sku: string; unit: string; mrp?: unknown; trackBatch?: boolean }) {
    if (p.id === pack.id) return toast.error(`${pack.name} can't be inside itself`);
    if (lines.some((l) => l.productId === p.id)) return toast.error(`${p.name} is already listed — change its quantity`);
    // A product added by hand has no "last time" share: that split falls back to MRP
    const m = mode === "last" ? "mrp" : mode;
    if (m !== mode) setMode(m);
    update([...lines, blankLine(p)], m);
  }

  const packs = n(packQty);
  const perPack = round2(lines.reduce((s, l) => s + n(l.qtyPerPack) * n(l.unitCost), 0));
  const left = round2(packCost - perPack);
  // Per-unit rates rounded to the paisa can leave a few paise: that much still counts as equal (as the server allows)
  const slack = Math.max(0.01, round2(0.005 * lines.reduce((s, l) => s + n(l.qtyPerPack), 0) + 0.005));
  const balanced = Math.abs(left) <= slack;

  /** Put whatever is left (or over) on this line, so the total comes to the pack's cost */
  function takeBalance(i: number) {
    const l = lines[i];
    const total = round2(n(l.lineTotal) + left);
    if (total < 0) return toast.error(`${l.name} can't take ₹${-left} off — it is only ${inr(n(l.lineTotal))}`);
    editCost(i, { lineTotal: String(total), unitCost: eachOf(l.qtyPerPack, total) });
  }

  const needsBatch = (l: Line) => l.trackBatch && !packHasBatch;
  const problem = !(packs > 0)
    ? "Enter how many to open"
    : packs > available + 0.0005
      ? `Only ${qty(available)} ${pack.unit} in this batch`
      : !lines.length
        ? "Add the products that were inside"
        : lines.find((l) => !(n(l.qtyPerPack) > 0))
          ? `${lines.find((l) => !(n(l.qtyPerPack) > 0))!.name}: enter how many are in one`
          : lines.find((l) => l.unitCost === "")
            ? `${lines.find((l) => l.unitCost === "")!.name}: enter its cost`
            : lines.find((l) => needsBatch(l) && (!l.batchNo.trim() || !l.expiryDate || l.expiryDate <= today()))
              ? `${lines.find((l) => needsBatch(l) && (!l.batchNo.trim() || !l.expiryDate || l.expiryDate <= today()))!.name}: enter its batch no. and a future expiry date`
              : !balanced && note.trim().length < 5
                ? "The costs don't add up to the pack's cost — write the reason below to go ahead"
                : null;

  async function save() {
    if (problem) return toast.error(problem);
    setSaving(true);
    try {
      await api.post("/unpacks", {
        batchId: src.batch.id,
        packQty: packs,
        note: note.trim() || undefined,
        lines: lines.map((l) => ({
          productId: l.productId,
          qtyPerPack: n(l.qtyPerPack),
          unitCost: n(l.unitCost),
          ...(needsBatch(l) ? { batchNo: l.batchNo.trim(), expiryDate: l.expiryDate, mfgDate: l.mfgDate || undefined } : {}),
        })),
      });
      onDone();
    } catch (e) {
      toast.error(errMsg(e));
      setSaving(false);
    }
  }

  return (
    <>
      <div className="mb-3 grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-sm sm:grid-cols-4">
        <div className="col-span-2 min-w-0">
          <p className="text-xs text-slate-500">Product to unpack</p>
          <p className="font-medium text-slate-900">{pack.name}</p>
          <p className="text-xs text-slate-500">
            {pack.sku} · {packHasBatch ? `batch ${src.batch.batchNo}` : "no batch"}
            {src.batch.expiryDate && ` · exp ${date(src.batch.expiryDate)}`}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Vendor</p>
          <p className="font-medium text-slate-900">{src.vendor?.name ?? "—"}</p>
          <p className="text-xs text-slate-500">{src.grn ? `from ${src.grn.grnNo}` : "not from a goods inward"}</p>
        </div>
        <div>
          <p className="text-xs text-slate-500">In stock · cost of one</p>
          <p className="font-medium text-slate-900">
            {qty(available)} {pack.unit} · {inr(packCost)}
          </p>
          {listPrice > 0 && Math.abs(listPrice - packCost) >= 0.01 && (
            <p className="text-xs text-amber-700" title="The batch cost is what this stock was actually received at; the product's purchase price is the rate saved on the product">
              Product purchase price {inr(listPrice)}
            </p>
          )}
        </div>
      </div>

      {pack.trackSerial ? (
        <p className="text-sm text-red-600">{pack.name} has serial numbers and can&apos;t be unpacked.</p>
      ) : available <= 0 ? (
        <p className="text-sm text-slate-600">Nothing of this batch is left in stock to unpack.</p>
      ) : (
        <>
          <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">How many to open ({pack.unit})</span>
              <Input type="number" min={0} max={available} step="any" value={packQty} onChange={(e) => setPackQty(e.target.value)} />
            </label>
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs font-medium text-slate-600">Cost of each product inside</span>
              <Select value={mode} onChange={(e) => changeMode(e.target.value as Split)}>
                <option value="manual">I&apos;ll enter each product&apos;s cost</option>
                {lastTime && <option value="last">Split as last time ({src.recipe!.from})</option>}
                <option value="mrp">Split by MRP × quantity</option>
              </Select>
            </label>
          </div>
          {src.recipe && <p className="mb-2 text-xs text-slate-500">Products filled in from the last time this was unpacked ({src.recipe.from}) — check and change if needed.</p>}

          <Table>
            <thead>
              <tr>
                <Th>Product inside</Th>
                <Th right>Qty in one</Th>
                <Th right>Cost each</Th>
                <Th right>Line total</Th>
                <Th right>Goes to stock</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.productId} className="align-top">
                  <Td className="min-w-44">
                    <p className="font-medium text-slate-900">{l.name}</p>
                    <p className="text-xs text-slate-500">
                      {l.sku}
                      {l.mrp ? ` · MRP ${inr(l.mrp)}` : ""}
                    </p>
                    {needsBatch(l) && (
                      <div className="mt-1.5 grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                        <Input placeholder="Batch no." value={l.batchNo} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, batchNo: e.target.value } : x)))} />
                        <DateInput placeholder="Mfg date" value={l.mfgDate} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, mfgDate: e.target.value } : x)))} />
                        <DateInput placeholder="Expiry date" value={l.expiryDate} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, expiryDate: e.target.value } : x)))} />
                      </div>
                    )}
                    {!l.trackBatch && <p className="mt-0.5 text-[11px] text-slate-400">No batch tracking — goes into its plain stock</p>}
                  </Td>
                  <Td right>
                    <Input
                      type="number"
                      min={0}
                      step="any"
                      className="w-20 text-right"
                      value={l.qtyPerPack}
                      onChange={(e) =>
                        mode === "manual"
                          ? edit(i, { qtyPerPack: e.target.value, lineTotal: totalOf(e.target.value, l.unitCost) })
                          : edit(i, { qtyPerPack: e.target.value })
                      }
                    />
                  </Td>
                  <Td right>
                    <Input
                      type="number"
                      min={0}
                      step="any"
                      className="w-24 text-right"
                      placeholder="₹"
                      value={l.unitCost}
                      onChange={(e) => editCost(i, { unitCost: e.target.value, lineTotal: totalOf(l.qtyPerPack, e.target.value) })}
                    />
                  </Td>
                  <Td right>
                    <Input
                      type="number"
                      min={0}
                      step="any"
                      className="w-28 text-right"
                      placeholder="₹"
                      value={l.lineTotal}
                      onChange={(e) => editCost(i, { lineTotal: e.target.value, unitCost: eachOf(l.qtyPerPack, e.target.value) })}
                    />
                    {!balanced && n(l.qtyPerPack) > 0 && (
                      <button type="button" onClick={() => takeBalance(i)} className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-brand-700 hover:underline">
                        <Scale className="size-3" /> {left > 0 ? `Add ₹${left} here` : `Take ₹${-left} off here`}
                      </button>
                    )}
                  </Td>
                  <Td right className="whitespace-nowrap font-medium text-slate-900">
                    {qty(round2(n(l.qtyPerPack) * packs))} <span className="text-xs font-normal text-slate-500">{l.unit}</span>
                  </Td>
                  <Td right>
                    <Button size="sm" variant="secondary" icon={<Trash2 className="size-3.5" />} onClick={() => update(lines.filter((_, j) => j !== i))} aria-label="Remove" />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>

          {lines.length > 0 && (
            <div
              className={cx(
                "mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm",
                balanced ? "bg-brand-50 text-brand-800" : "bg-amber-50 text-amber-800",
              )}
            >
              <span className="inline-flex items-center gap-1.5 font-medium">
                {balanced ? <CheckCircle2 className="size-4" /> : <AlertTriangle className="size-4" />}
                Allocated {inr(perPack)} of {inr(packCost)}
              </span>
              <span className="num font-semibold">{balanced ? "Matches" : left > 0 ? `${inr(left)} left` : `${inr(-left)} over`}</span>
            </div>
          )}

          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-start">
            <div className="flex-1">
              <ProductPicker onPick={(p: Product) => add(p)} placeholder="Add a product that was inside…" />
            </div>
            <Button variant="secondary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
              New Product
            </Button>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-600">
                {balanced ? (
                  "Note (optional)"
                ) : (
                  <>
                    Reason the costs don&apos;t add up <span className="text-red-600">* required</span>
                  </>
                )}
              </span>
              <Textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className={cx(!balanced && note.trim().length < 5 && "border-amber-400")}
                placeholder={balanced ? "e.g. Combo kit opened for loose sale" : "e.g. One item missing from the kit; MRP-based split agreed with the owner"}
              />
            </label>
            <div className="rounded-lg bg-slate-50 p-3 text-sm">
              <div className="flex justify-between">
                <span className="text-slate-500">
                  {pack.name} out of stock
                </span>
                <span className="num">
                  −{qty(packs)} {pack.unit} · {inr(round2(packs * packCost))}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Products into stock</span>
                <span className="num">{inr(round2(packs * perPack))}</span>
              </div>
              {!balanced && (
                <div className="mt-1 flex justify-between border-t border-slate-200 pt-1 text-amber-800">
                  <span>{left > 0 ? "Stock value goes down by" : "Stock value goes up by"}</span>
                  <span className="num font-semibold">{inr(Math.abs(round2(packs * left)))}</span>
                </div>
              )}
              <p className={cx("mt-2 text-xs", problem ? "text-red-600" : "text-slate-500")}>
                {problem ??
                  (balanced
                    ? "Only the products inside stay in stock. The purchase amount, PO, vendor bill and payable stay the same."
                    : "The difference is booked in the accounts as a stock gain / loss with your reason. The purchase amount, PO, bill and payable stay the same.")}
              </p>
            </div>
          </div>

          <div className="mt-4 flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button icon={<PackageOpen className="size-4" />} onClick={save} loading={saving} disabled={!!problem}>
              Unpack
            </Button>
          </div>
        </>
      )}

      <ProductForm
        open={creating}
        onClose={() => setCreating(false)}
        preset={{ brand: src.vendor?.name, manufacturer: src.vendor?.name }}
        noOpening
        onSaved={(p) => {
          setCreating(false);
          add(p);
        }}
      />
    </>
  );
}

/** Packs opened for a product (as the pack, or as something that came out of one); L2 and above may pack one back while its products are all still in stock */
export function UnpackList({ productId, refreshKey, onChanged }: { productId: string; refreshKey?: number; onChanged?: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const { user } = useAuth();
  const mayUndo = approvalLevel(user) >= 2;
  const { data, reload } = useApi<Unpack[]>("/unpacks", { productId, v: String(refreshKey ?? 0) });
  const [busy, setBusy] = useState<string | null>(null);
  if (!data?.length) return null;

  async function packBack(u: Unpack) {
    const ok = await confirm(`Pack ${u.unpackNo} back into ${qty(u.packQty)} ${u.product.unit} of ${u.product.name}? The products that came out of it leave stock again.`, {
      confirmLabel: "Pack Back",
    });
    if (!ok) return;
    setBusy(u.id);
    try {
      await api.post(`/unpacks/${u.id}/reverse`);
      toast.success(`${u.unpackNo} packed back`);
      void reload();
      onChanged?.();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card title={`Unpacked (${data.length})`} className="no-print mb-4" bodyClassName="p-0">
      <ul className="divide-y divide-slate-100">
        {data.map((u) => (
          <li key={u.id} className="px-3 py-2.5 text-sm sm:px-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p>
                  <span className="font-medium text-slate-900">{u.unpackNo}</span>
                  <span className="text-slate-500">
                    {" "}
                    · {qty(u.packQty)} {u.product.unit} of {u.product.name} (batch {u.batch.batchNo}){u.vendor ? ` · ${u.vendor.name}` : ""} · {inr(u.totalValue)} · {u.userName} · {dateTime(u.createdAt)}
                  </span>
                </p>
                {(() => {
                  // Costs that didn't add up to the pack's cost (allowed with a reason)
                  const diff = round2(u.items.reduce((s, i) => s + n(i.quantity) * n(i.unitCost), 0) - n(u.totalValue));
                  return Math.abs(diff) > Math.max(0.01, 0.005 * u.items.reduce((s, i) => s + n(i.quantity), 0) + 0.005) ? (
                    <p className="text-xs font-medium text-amber-700">
                      Cost difference {diff > 0 ? "+" : "−"}
                      {inr(Math.abs(diff))} (booked as stock {diff > 0 ? "gain" : "loss"})
                    </p>
                  ) : null;
                })()}
                {u.note && <p className="text-xs text-slate-500">{u.note}</p>}
              </div>
              {u.reversedAt ? (
                <Badge tone="slate">
                  Packed back by {u.reversedBy ?? "—"} · {dateTime(u.reversedAt)}
                </Badge>
              ) : (
                mayUndo && (
                  <Button size="sm" variant="secondary" icon={<Undo2 className="size-3.5" />} loading={busy === u.id} onClick={() => packBack(u)}>
                    Pack Back
                  </Button>
                )
              )}
            </div>
            <ul className={cx("mt-1 space-y-0.5 text-xs", u.reversedAt ? "text-slate-400 line-through" : "text-slate-600")}>
              {u.items.map((i) => (
                <li key={i.id}>
                  {i.product.name} — {qty(i.quantity)} {i.product.unit} ({qty(i.qtyPerPack)} per pack) at {inr(i.unitCost)}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </Card>
  );
}
