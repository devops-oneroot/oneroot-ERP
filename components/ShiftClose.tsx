"use client";

import { useState } from "react";
import { Button, Field, Input, Modal, Textarea, cx, errMsg, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { isPosOnly, useAuth } from "@/lib/auth";
import { inr, n, round2 } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import type { CashBreakdown, Shift } from "@/lib/types";

/** Notes counted at close (coins as one amount) */
const NOTES = [500, 200, 100, 50, 20, 10] as const;

// ───────────────────────── Close shift ─────────────────────────

/** Count the drawer and close a shift. `saveLabel` renames the button (e.g. "Close Shift & Sign Out") */
export function CloseShiftModal({ shift, onClose, onSaved, saveLabel }: { shift: Shift | null; onClose: () => void; onSaved: (s: Shift) => void; saveLabel?: string }) {
  if (!shift) return null;
  // A shift on a POS counter: blind count, then a manager signs off
  return shift.terminalId ? (
    <CounterCloseBody shift={shift} onClose={onClose} onSaved={onSaved} saveLabel={saveLabel} />
  ) : (
    <CloseShiftBody shift={shift} onClose={onClose} onSaved={onSaved} saveLabel={saveLabel} />
  );
}

interface CountResult {
  countedCash: number;
  breakdown: CashBreakdown;
  difference: number;
}

/** The note-by-note count (and coins), totalled */
function NoteCounter({ counts, setCounts, coins, setCoins }: { counts: Record<string, string>; setCounts: (f: (c: Record<string, string>) => Record<string, string>) => void; coins: string; setCoins: (v: string) => void }) {
  return (
    <div className="space-y-1.5">
      {NOTES.map((d) => (
        <div key={d} className="flex items-center gap-2 text-sm">
          <span className="w-14 text-slate-600">₹{d} ×</span>
          <Input
            type="number"
            min="0"
            step="1"
            value={counts[d] ?? ""}
            onChange={(e) => setCounts((c) => ({ ...c, [d]: e.target.value }))}
            className="num h-9 w-24 text-right"
            aria-label={`Number of ₹${d} notes`}
          />
          <span className="num ml-auto text-slate-700">{inr(d * (Number(counts[d]) || 0))}</span>
        </div>
      ))}
      <div className="flex items-center gap-2 text-sm">
        <span className="w-14 text-slate-600">Coins ₹</span>
        <Input type="number" min="0" step="1" value={coins} onChange={(e) => setCoins(e.target.value)} className="num h-9 w-24 text-right" aria-label="Coins amount" />
      </div>
    </div>
  );
}

/**
 * Counter close, in two steps. 1) Blind count: the cashier counts the drawer without seeing what it should hold; the
 * count is saved and can't be changed afterwards without a manager. 2) The expected amount and the difference are
 * shown; the cashier keeps tomorrow's float and a manager approves with their PIN (or the close waits for one).
 */
function CounterCloseBody({ shift, onClose, onSaved, saveLabel }: { shift: Shift; onClose: () => void; onSaved: (s: Shift) => void; saveLabel?: string }) {
  const toast = useToast();
  const { user, can } = useAuth();
  const { data: live } = useApi<Shift>(`/shifts/${shift.id}`);
  // Managers (not counter staff) approve their own close; everyone else needs a manager's PIN
  const needPin = !(can("cash.manage") && !isPosOnly(user));
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [coins, setCoins] = useState("");
  const [result, setResult] = useState<CountResult | null>(null);
  const [recount, setRecount] = useState(false);
  const [recountPin, setRecountPin] = useState("");
  const [floatKept, setFloatKept] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [pin, setPin] = useState("");
  const [saving, setSaving] = useState(false);

  // Counted earlier (e.g. the window was closed after counting): straight to step 2
  const saved: CountResult | null =
    !recount && live?.countedAt && live.countedCash != null && live.breakdown
      ? { countedCash: n(live.countedCash), breakdown: live.breakdown, difference: round2(n(live.countedCash) - live.breakdown.expected) }
      : null;
  const counted = result ?? saved;
  const noteTotal = round2(NOTES.reduce((s, d) => s + d * (Number(counts[d]) || 0), 0) + n(coins));

  async function submitCount(e: React.FormEvent) {
    e.preventDefault();
    if (recount && !recountPin.trim()) return toast.error("A recount needs a manager's PIN");
    setSaving(true);
    try {
      const noteCounts: Record<string, number> = {};
      for (const d of NOTES) if (Number(counts[d])) noteCounts[d] = Number(counts[d]);
      if (n(coins)) noteCounts.coins = n(coins);
      const r = await api.post<CountResult>(`/shifts/${shift.id}/count`, { noteCounts, countedCash: noteTotal, managerPin: recount ? recountPin.trim() : undefined });
      setResult(r);
      setRecount(false);
      setRecountPin("");
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  }

  const b = counted?.breakdown;
  const diff = counted?.difference ?? 0;
  const kept = floatKept ?? String(Math.min(counted?.countedCash ?? 0, n(shift.openingFloat)));
  const toBank = round2(Math.max(0, (counted?.countedCash ?? 0) - n(kept)));

  async function close(pending: boolean) {
    if (!counted) return;
    if (Math.abs(diff) >= 0.5 && !reason.trim()) return toast.error(`Counted cash differs by ${inr(diff)} — enter the reason`);
    if (n(kept) > counted.countedCash) return toast.error("The float kept can't be more than the cash counted");
    if (needPin && !pending && !pin.trim()) return toast.error("Enter the manager's PIN, or close without a manager");
    setSaving(true);
    try {
      const s = await api.post<Shift>(`/shifts/${shift.id}/close`, {
        countedCash: counted.countedCash,
        floatKept: n(kept),
        differenceReason: reason.trim() || undefined,
        managerPin: pending ? undefined : pin.trim() || undefined,
        pendingApproval: pending || undefined,
      });
      if (pending) toast.success("Shift closed — a manager must approve it before this counter opens again");
      onSaved(s);
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  }

  if (!counted) {
    return (
      <Modal
        open
        onClose={onClose}
        title={`Close Shift · ${shift.shiftNo} — Count the Drawer`}
        size="md"
        footer={
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" form="blind-count" loading={saving} disabled={!live}>
              Submit Count
            </Button>
          </>
        }
      >
        <form id="blind-count" onSubmit={submitCount} className="space-y-4">
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Count every note and coin in the drawer. What the drawer should hold is shown only after you submit — the count can&apos;t be changed after that without a manager.
          </p>
          <NoteCounter counts={counts} setCounts={setCounts} coins={coins} setCoins={setCoins} />
          <div className="flex items-center justify-between border-t border-slate-200 pt-3 text-base font-semibold">
            <span>Total Counted</span>
            <span className="num">{inr(noteTotal)}</span>
          </div>
          {recount && (
            <Field label="Manager PIN (for a recount)" required>
              <Input type="password" inputMode="numeric" autoComplete="off" value={recountPin} onChange={(e) => setRecountPin(e.target.value)} className="num" />
            </Field>
          )}
        </form>
      </Modal>
    );
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Close Shift · ${shift.shiftNo}`}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          {needPin && (
            <Button variant="secondary" onClick={() => void close(true)} loading={saving} title="Closes now; the counter can't open again until a manager approves this close">
              No Manager — Approve Later
            </Button>
          )}
          <Button onClick={() => void close(false)} loading={saving}>
            {saveLabel ?? "Close Shift"}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-3">
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Drawer Should Hold</p>
          {b && (
            <dl className="space-y-1 text-sm">
              <Row l="Opening Float" v={inr(b.openingFloat)} />
              <Row l="Cash Sales & Receipts" v={`+ ${inr(b.cashSales)}`} />
              {!!b.cashIn && <Row l="Cash In (Manager)" v={`+ ${inr(b.cashIn)}`} />}
              <Row l="Paid to Vendors (Cash)" v={`− ${inr(b.vendorCashPayments)}`} />
              <Row l="Cash Out (Expenses)" v={`− ${inr(b.cashExpenses)}`} />
              <Row l="Cash Refunds" v={`− ${inr(b.cashRefunds)}`} />
              {!!b.cashCancellations && <Row l="Cancelled Bills (Cash Back)" v={`− ${inr(b.cashCancellations)}`} />}
              {!!b.cashDrops && <Row l="Cash Drops to Safe" v={`− ${inr(b.cashDrops)}`} />}
              <div className="flex justify-between border-t border-slate-200 pt-1 font-semibold">
                <dt>Expected</dt>
                <dd className="num">{inr(b.expected)}</dd>
              </div>
            </dl>
          )}
        </div>
        <div className="space-y-2">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Your Count</p>
          <p className="num text-2xl font-bold text-slate-900">{inr(counted.countedCash)}</p>
          <p className={cx("rounded-lg px-3 py-2 text-sm font-semibold", Math.abs(diff) < 0.5 ? "bg-brand-50 text-brand-800" : "bg-red-50 text-red-700")}>
            {Math.abs(diff) < 0.5 ? "Matches what the drawer should hold" : `${diff > 0 ? "Excess" : "Short"} ${inr(Math.abs(diff))}`}
          </p>
          <button
            type="button"
            className="text-xs font-medium text-brand-700 hover:underline"
            onClick={() => {
              setResult(null);
              setRecount(true);
              setCounts({});
              setCoins("");
            }}
          >
            Recount (needs a manager&apos;s PIN)
          </button>
        </div>
        <div className="space-y-3">
          <Field label="Keep in Drawer for Next Shift (₹)" hint="The next cashier on this counter will find this">
            <Input type="number" min="0" step="1" value={kept} onChange={(e) => setFloatKept(e.target.value)} className="num" />
          </Field>
          <div className="rounded-lg bg-brand-50 px-3 py-2 text-sm">
            <span className="text-slate-600">Take out to deposit</span>
            <span className="num float-right font-semibold text-brand-800">{inr(toBank)}</span>
          </div>
          {Math.abs(diff) >= 0.5 && (
            <Field label="Reason for the Difference" required>
              <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. ₹200 paid to auto driver, voucher attached" />
            </Field>
          )}
          {needPin && (
            <Field label="Manager PIN" hint="The manager checks the count and approves">
              <Input type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} className="num" />
            </Field>
          )}
        </div>
      </div>
    </Modal>
  );
}

function CloseShiftBody({ shift, onClose, onSaved, saveLabel }: { shift: Shift; onClose: () => void; onSaved: (s: Shift) => void; saveLabel?: string }) {
  const toast = useToast();
  const { data: live } = useApi<Shift>(`/shifts/${shift.id}`);
  const b = live?.breakdown ?? shift.breakdown;
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [coins, setCoins] = useState("");
  const [override, setOverride] = useState<string | null>(null);
  const [floatKept, setFloatKept] = useState(String(n(shift.openingFloat)));
  // const [handedTo, setHandedTo] = useState(""); // the Cash Handed To field is commented out below
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const noteTotal = round2(NOTES.reduce((s, d) => s + d * (Number(counts[d]) || 0), 0) + n(coins));
  const counted = override !== null ? n(override) : noteTotal;
  const expected = b?.expected ?? 0;
  const diff = round2(counted - expected);
  const toBank = round2(Math.max(0, counted - n(floatKept)));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (Math.abs(diff) >= 0.5 && !reason.trim()) return toast.error(`Counted cash differs by ${inr(diff)} — enter the reason`);
    setSaving(true);
    try {
      const noteCounts: Record<string, number> = {};
      for (const d of NOTES) if (Number(counts[d])) noteCounts[d] = Number(counts[d]);
      if (n(coins)) noteCounts.coins = n(coins);
      const s = await api.post<Shift>(`/shifts/${shift.id}/close`, {
        noteCounts,
        countedCash: counted,
        floatKept: n(floatKept),
        // handedTo: handedTo.trim() || undefined,
        differenceReason: reason.trim() || undefined,
      });
      onSaved(s);
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Close Shift · ${shift.shiftNo}`}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="close-shift" loading={saving} disabled={!b}>
            {saveLabel ?? "Close Shift"}
          </Button>
        </>
      }
    >
      <form id="close-shift" onSubmit={save} className="grid gap-4 md:grid-cols-3">
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Expected in Drawer</p>
          {b ? (
            <dl className="space-y-1 text-sm">
              <Row l="Opening Float" v={inr(b.openingFloat)} />
              <Row l="Cash Sales & Receipts" v={`+ ${inr(b.cashSales)}`} />
              <Row l="Paid to Vendors (Cash)" v={`− ${inr(b.vendorCashPayments)}`} />
              <Row l="Cash Expenses" v={`− ${inr(b.cashExpenses)}`} />
              <Row l="Cash Refunds" v={`− ${inr(b.cashRefunds)}`} />
              {!!b.cashCancellations && <Row l="Cancelled Bills (Cash Back)" v={`− ${inr(b.cashCancellations)}`} />}
              <div className="flex justify-between border-t border-slate-200 pt-1 font-semibold">
                <dt>Expected</dt>
                <dd className="num">{inr(b.expected)}</dd>
              </div>
            </dl>
          ) : (
            <p className="text-sm text-slate-400">Loading…</p>
          )}
          <p className="mt-2 text-[11px] text-slate-400">Worked out from the bills, receipts and expenses on this shift — never typed.</p>
        </div>
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Count by Note</p>
          <div className="space-y-1.5">
            {NOTES.map((d) => (
              <div key={d} className="flex items-center gap-2 text-sm">
                <span className="w-14 text-slate-600">₹{d} ×</span>
                <Input
                  type="number"
                  min="0"
                  step="1"
                  value={counts[d] ?? ""}
                  onChange={(e) => {
                    setCounts((c) => ({ ...c, [d]: e.target.value }));
                    setOverride(null);
                  }}
                  className="num h-8 w-20 text-right"
                  aria-label={`Number of ₹${d} notes`}
                />
                <span className="num ml-auto text-slate-700">{inr(d * (Number(counts[d]) || 0))}</span>
              </div>
            ))}
            <div className="flex items-center gap-2 text-sm">
              <span className="w-14 text-slate-600">Coins ₹</span>
              <Input type="number" min="0" step="1" value={coins} onChange={(e) => (setCoins(e.target.value), setOverride(null))} className="num h-8 w-20 text-right" aria-label="Coins amount" />
            </div>
            <div className="flex items-center justify-between border-t border-slate-200 pt-2 text-sm font-semibold">
              <span>Counted</span>
              <Input type="number" min="0" step="1" value={override ?? String(noteTotal)} onChange={(e) => setOverride(e.target.value)} className="num h-8 w-28 text-right font-semibold" aria-label="Counted cash" />
            </div>
            <p className={cx("text-right text-xs font-medium", Math.abs(diff) < 0.5 ? "text-brand-700" : "text-red-600")}>
              {Math.abs(diff) < 0.5 ? "Matches expected" : `${diff > 0 ? "Excess" : "Short"} ${inr(Math.abs(diff))}`}
            </p>
          </div>
        </div>
        <div className="space-y-3">
          <Field label="Keep as Tomorrow's Float (₹)">
            <Input type="number" min="0" step="1" value={floatKept} onChange={(e) => setFloatKept(e.target.value)} className="num" />
          </Field>
          <div className="rounded-lg bg-brand-50 px-3 py-2 text-sm">
            <span className="text-slate-600">To deposit</span>
            <span className="num float-right font-semibold text-brand-800">{inr(toBank)}</span>
          </div>
          {/* Saved with the shift but never shown anywhere afterwards
          <Field label="Cash Handed To">
            <Input value={handedTo} onChange={(e) => setHandedTo(e.target.value)} placeholder="e.g. Store manager · Prakash" />
          </Field>
          */}
          {Math.abs(diff) >= 0.5 && (
            <Field label="Reason for the Difference" required>
              <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. ₹200 paid to auto driver, voucher attached" />
            </Field>
          )}
        </div>
      </form>
    </Modal>
  );
}

function Row({ l, v }: { l: string; v: string }) {
  return (
    <div className="flex justify-between">
      <dt className="text-slate-600">{l}</dt>
      <dd className="num">{v}</dd>
    </div>
  );
}

