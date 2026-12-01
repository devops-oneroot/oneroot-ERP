"use client";

import { ArrowDownToLine, ArrowUpFromLine, Printer, Vault } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { amountInWords, dateTime, inr } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import type { DrawerEntry, Shift, StoreSettings } from "@/lib/types";
import { Button, Field, Input, Modal, Select, Tabs, Textarea, cx, errMsg, useToast } from "./ui";

/** A cashier pays up to this from the drawer alone (same as the server's CASH_OUT_LIMIT) */
const CASH_OUT_LIMIT = 500;

type Mode = "OUT" | "IN" | "DROP" | "LOG";

const TITLE: Record<DrawerEntry["kind"], string> = { OUT: "CASH OUT VOUCHER", IN: "CASH IN VOUCHER", DROP: "CASH DROP VOUCHER" };

const esc = (s: string | null | undefined) => (s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Prints a voucher on the receipt printer (its own window, so it never mixes with the bill print) */
export function printVoucher(v: DrawerEntry, store: StoreSettings | null | undefined) {
  const w = window.open("", "_blank", "width=380,height=600");
  if (!w) return;
  const row = (l: string, r: string) => `<div class="r"><span>${esc(l)}</span><span>${esc(r)}</span></div>`;
  const sign = v.kind === "OUT" ? "Received by (sign)" : v.kind === "IN" ? "Given by (sign)" : "Taken by (sign)";
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(v.voucherNo)}</title><style>
    @page { size: 80mm auto; margin: 0 }
    body { font: 12px ui-monospace, Consolas, monospace; width: 68mm; margin: 4mm; color: #000 }
    .c { text-align: center } .b { font-weight: 700 } .big { font-size: 16px }
    .r { display: flex; justify-content: space-between; gap: 8px } .d { border-top: 1px dashed #000; margin: 6px 0 }
    .s { margin-top: 28px; border-top: 1px solid #000; padding-top: 2px; font-size: 11px }
  </style></head><body>
    <div class="c b">${esc(store?.storeName ?? "OneRoot Agri Inputs")}</div>
    <div class="c b" style="margin-top:4px">${TITLE[v.kind]}</div>
    <div class="d"></div>
    ${row("Voucher No", v.voucherNo ?? "")}
    ${row("Date", dateTime(v.at))}
    ${v.shiftNo ? row("Shift", v.shiftNo) : ""}
    ${row(v.kind === "OUT" ? "For" : "Type", v.what)}
    ${v.person ? row(v.kind === "OUT" ? "Paid to" : v.kind === "IN" ? "From" : "Handed to", v.person) : ""}
    ${v.note ? `<div>Note: ${esc(v.note)}</div>` : ""}
    <div class="d"></div>
    <div class="r b big"><span>AMOUNT</span><span>${esc(inr(v.amount))}</span></div>
    <div style="font-size:10px">${esc(amountInWords(v.amount))}</div>
    <div class="d"></div>
    ${v.cashier ? row("Cashier", v.cashier) : ""}
    ${v.approvedBy ? row("Approved by", v.approvedBy) : ""}
    <div class="s">${sign}</div>
    <div class="s">Cashier (sign)</div>
    <script>window.onload = () => { window.print(); setTimeout(() => window.close(), 300); };</script>
  </body></html>`);
  w.document.close();
}

/** The drawer window at the counter: pay out a small expense, put cash in, drop excess to the safe, and see today's log */
export function CounterCashModal({ shift, store, onClose, onChanged }: { shift: Shift; store: StoreSettings | null | undefined; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const [mode, setMode] = useState<Mode>("OUT");
  const { data: categories } = useApi<{ id: string; name: string }[]>("/shifts/expense-categories");
  const log = useApi<DrawerEntry[]>(`/shifts/${shift.id}/drawer`);
  const [categoryId, setCategoryId] = useState("");
  const [amount, setAmount] = useState("");
  const [person, setPerson] = useState("");
  const [note, setNote] = useState("");
  const [pin, setPin] = useState("");
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<DrawerEntry | null>(null);

  const amt = Number(amount) || 0;
  const pinNeeded = mode === "IN" || mode === "DROP" || amt > CASH_OUT_LIMIT;

  function reset() {
    setAmount("");
    setPerson("");
    setNote("");
    setPin("");
    setCategoryId("");
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!(amt >= 1)) return toast.error("Enter the amount");
    if (mode === "OUT" && !categoryId) return toast.error("Choose what the cash is for");
    if (mode === "OUT" && !person.trim()) return toast.error("Enter who the cash was paid to");
    if (pinNeeded && !pin.trim()) return toast.error("Enter the manager's PIN");
    setSaving(true);
    try {
      const v =
        mode === "OUT"
          ? await api.post<DrawerEntry>("/shifts/cash-out", { categoryId, amount: amt, paidTo: person.trim(), note: note.trim() || undefined, managerPin: pin.trim() || undefined })
          : await api.post<DrawerEntry>("/shifts/cash-move", { type: mode, amount: amt, person: person.trim() || undefined, note: note.trim() || undefined, managerPin: pin.trim() });
      toast.success(`${v.voucherNo} saved`);
      setDone(v);
      reset();
      void log.reload();
      onChanged();
      printVoucher(v, store);
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  }

  const expected = shift.breakdown?.expected;

  return (
    <Modal
      open
      onClose={onClose}
      title={`Drawer · Shift ${shift.shiftNo}`}
      size="md"
      footer={
        mode === "LOG" ? (
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
            <Button type="submit" form="drawer-form" loading={saving} variant={mode === "IN" ? "primary" : "danger"}>
              {mode === "OUT" ? "Pay Out & Print Voucher" : mode === "IN" ? "Put Cash In & Print" : "Drop to Safe & Print"}
            </Button>
          </>
        )
      }
    >
      <Tabs<Mode>
        value={mode}
        onChange={(m) => {
          setMode(m);
          setDone(null);
          setPin("");
        }}
        tabs={[
          { value: "OUT", label: "Cash Out" },
          { value: "IN", label: "Cash In" },
          { value: "DROP", label: "Cash Drop" },
          { value: "LOG", label: `Today${log.data?.length ? ` · ${log.data.length}` : ""}` },
        ]}
      />
      {done && mode !== "LOG" && (
        <div className="mb-3 flex items-center justify-between gap-2 rounded-lg bg-brand-50 px-3 py-2 text-sm text-brand-900">
          <span>
            <b>{done.voucherNo}</b> · {inr(done.amount)} — get it signed and keep it in the drawer
          </span>
          <Button size="sm" variant="secondary" icon={<Printer className="size-3.5" />} onClick={() => printVoucher(done, store)}>
            Reprint
          </Button>
        </div>
      )}
      {mode === "LOG" ? (
        <div className="divide-y divide-slate-100">
          {!log.data?.length && <p className="py-6 text-center text-sm text-slate-500">No cash in or out on this shift yet.</p>}
          {log.data?.map((v) => (
            <div key={`${v.kind}-${v.id}`} className="flex items-center gap-3 py-2 text-sm">
              <span className={cx("flex size-8 shrink-0 items-center justify-center rounded-full", v.kind === "IN" ? "bg-brand-50 text-brand-700" : "bg-red-50 text-red-600")}>
                {v.kind === "IN" ? <ArrowDownToLine className="size-4" /> : v.kind === "DROP" ? <Vault className="size-4" /> : <ArrowUpFromLine className="size-4" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-slate-800">
                  {v.what}
                  {v.person ? ` · ${v.person}` : ""}
                </p>
                <p className="truncate text-xs text-slate-500">
                  {v.voucherNo} · {dateTime(v.at)}
                  {v.approvedBy ? ` · approved by ${v.approvedBy}` : ""}
                  {v.note ? ` · ${v.note}` : ""}
                </p>
              </div>
              <span className={cx("num font-semibold", v.kind === "IN" ? "text-brand-700" : "text-red-600")}>
                {v.kind === "IN" ? "+" : "−"} {inr(v.amount)}
              </span>
              <button type="button" onClick={() => printVoucher({ ...v, shiftNo: shift.shiftNo }, store)} className="rounded p-1 text-slate-400 hover:text-slate-700" aria-label={`Reprint ${v.voucherNo}`}>
                <Printer className="size-4" />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <form id="drawer-form" onSubmit={save} className="space-y-3">
          <p className="text-xs text-slate-500">
            {mode === "OUT"
              ? `Small expenses paid from the drawer (labour, tea, transport, repairs). Up to ${inr(CASH_OUT_LIMIT)} without a manager; more needs a manager's PIN. A voucher prints for the receiver to sign.`
              : mode === "IN"
                ? "Cash put into the drawer mid-shift — e.g. change from the safe. Needs a manager's PIN."
                : "Excess cash taken from the drawer to the safe mid-shift. Needs a manager's PIN."}
            {expected !== undefined && ` Drawer should hold about ${inr(expected)}.`}
          </p>
          {mode === "OUT" && (
            <Field label="What For" required>
              <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">Choose…</option>
                {categories?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Amount (₹)" required>
              <Input type="number" min="1" step="1" value={amount} onChange={(e) => setAmount(e.target.value)} className="num text-lg" autoFocus />
            </Field>
            <Field label={mode === "OUT" ? "Paid To" : mode === "IN" ? "Cash From" : "Handed To"} required={mode === "OUT"}>
              <Input value={person} onChange={(e) => setPerson(e.target.value)} placeholder={mode === "OUT" ? "Name / mobile" : "e.g. Manager · Prakash"} maxLength={80} />
            </Field>
          </div>
          <Field label="Note">
            <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={mode === "OUT" ? "e.g. 2 labourers unloading urea" : "Optional"} maxLength={300} />
          </Field>
          {pinNeeded && (
            <Field label="Manager PIN" required>
              <Input type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} className="num" />
            </Field>
          )}
        </form>
      )}
    </Modal>
  );
}
