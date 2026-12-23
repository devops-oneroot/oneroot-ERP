"use client";

import { AlertTriangle, CheckCircle2, CreditCard, Loader2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, cx, errMsg, useToast } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { inr } from "@/lib/format";

/**
 * Payment methods the Pine Labs terminal takes: Credit card, Debit card (both Pine Labs code 1 — the terminal reports which
 * card was used and the bill follows it), UPI, KCC (a RuPay card); CARD is the older unsplit card — backend: TERMINAL_MODES
 */
export type TerminalMode = "CREDIT_CARD" | "DEBIT_CARD" | "CARD" | "UPI" | "KCC";
const NAMES: Record<TerminalMode, string> = { CREDIT_CARD: "Credit card", DEBIT_CARD: "Debit card", CARD: "Card", UPI: "UPI", KCC: "KCC" };
export const isTerminalMode = (m: string | null | undefined): m is TerminalMode => !!m && m in NAMES;
/** A card mode (credit, debit, older card or KCC) */
export const isCardMode = (m: string | null | undefined) => m === "CREDIT_CARD" || m === "DEBIT_CARD" || m === "CARD" || m === "KCC";

/** A card / UPI charge pushed to the Pine Labs terminal (backend: pos/pinelabs.ts) */
export interface CardCharge {
  id: string;
  mode: TerminalMode;
  amount: number;
  /** REVIEW: paid on the terminal but it didn't match the bill — a manager checks it; it can't pay a bill */
  status: "PENDING" | "APPROVED" | "BILLED" | "FAILED" | "CANCELLED" | "REVIEW" | "VOIDED";
  message: string | null;
  approvalCode: string | null;
  /** Card type / last digits, approval code, RRN — what the bill's payment line shows */
  summary: string | null;
  /** When the terminal drops the request if nobody pays */
  expiresAt?: string;
}

export interface TerminalConfig {
  enabled: boolean;
  ready: boolean;
  terminal: string;
  missing: string[];
  /** Pine Labs postbacks (webhook) are on: a result reaches the bill the moment the terminal finishes */
  postback?: boolean;
}

/** Waiting on the terminal, or already paid there: the payment line can't change */
export const chargeLocked = (c: CardCharge | null | undefined) => c?.status === "PENDING" || c?.status === "APPROVED";

/** Dropped live connections in a row before the cashier is told the server isn't answering */
const WARN_AFTER = 4;
/** How long past the terminal's own timeout the screen keeps asking */
const GRACE_MS = 3 * 60_000;

/**
 * "Charge on terminal" for a Card / UPI payment: sends the amount to the counter's Pine Labs terminal, then waits for the
 * customer to tap / swipe / scan. The server pushes the result over a live connection (GET /pos/card/:id/events) the
 * moment it knows — straight from Pine Labs' postback when that is on — so the bill doesn't keep asking.
 */
export function TerminalCharge({
  mode,
  amount,
  billRef,
  charge,
  onCharge,
  disabled,
  compact,
  check,
  billTotal,
}: {
  mode: TerminalMode;
  amount: number;
  /** The bill's total: the server refuses a charge that would take more than it across all terminal payments */
  billTotal?: number;
  /** The bill's reference (created on the first charge, sent with the sale) */
  billRef: () => string;
  charge: CardCharge | null | undefined;
  onCharge: (c: CardCharge | null) => void;
  disabled?: boolean;
  compact?: boolean;
  /** Anything wrong with the bill, checked before money is taken (else null) */
  check?: () => string | null;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  /** Why the live updates are in trouble (Pine Labs or the server not answering, or the wait ran out); null while all is well */
  const [troubleOf, setTroubleOf] = useState<{ id: string; text: string } | null>(null);
  /** Cancel was refused because the terminal has the payment open: what the cashier should do (kept while it waits) */
  const [cancelNoteOf, setCancelNoteOf] = useState<{ id: string; text: string } | null>(null);
  /** Blocks a second click before React re-renders the busy button */
  const sending = useRef(false);
  const latest = useRef(onCharge);
  const toastRef = useRef(toast);
  useEffect(() => {
    latest.current = onCharge;
    toastRef.current = toast;
  });

  // Live updates while the customer pays on the terminal
  const pendingId = charge?.status === "PENDING" ? charge.id : null;
  const expiresAt = charge?.status === "PENDING" && charge.expiresAt ? new Date(charge.expiresAt).getTime() : null;
  /** The warning for this charge only (a new charge starts clean) */
  const trouble = troubleOf && troubleOf.id === pendingId ? troubleOf.text : null;
  const cancelNote = cancelNoteOf && cancelNoteOf.id === pendingId ? cancelNoteOf.text : null;
  useEffect(() => {
    if (!pendingId) return;
    const conn = new AbortController();
    let stop = false;
    let drops = 0;
    const finish = (c: CardCharge) => {
      latest.current(c);
      if (c.status === "APPROVED") toastRef.current.success(`${NAMES[c.mode] ?? "Card"} payment of ${inr(c.amount)} approved`);
      else if (c.status === "REVIEW") toastRef.current.error(c.message || "Paid on the terminal but it doesn't match the bill — call a manager");
      else if (c.status === "CANCELLED") toastRef.current.info(c.message || "Payment cancelled");
      else toastRef.current.error(c.message || "Payment was not completed on the terminal");
    };
    const giveUp = (text: string) => {
      stop = true;
      conn.abort();
      setTroubleOf({ id: pendingId, text });
    };
    // Well past the terminal's own timeout and still nothing: stop waiting
    const late = expiresAt ? setTimeout(() => giveUp("No answer from the terminal — check it, then press Cancel"), Math.max(0, expiresAt + GRACE_MS - Date.now())) : undefined;
    const listen = async () => {
      while (!stop) {
        try {
          await api.stream(
            `/pos/card/${pendingId}/events`,
            (type, data) => {
              if (stop) return;
              if (type === "charge") {
                const c = data as CardCharge;
                if (drops) {
                  drops = 0;
                  setTroubleOf(null);
                }
                if (c.status !== "PENDING") {
                  stop = true;
                  finish(c);
                } else latest.current(c); // what the terminal is doing now
              } else if (type === "trouble") {
                const text = (data as { message?: string | null } | null)?.message;
                setTroubleOf(text ? { id: pendingId, text } : null);
              } else if (type === "error") {
                // The server refused (not this counter's charge, or gone): asking again won't help
                giveUp("This payment can't be checked from here — check the terminal and ask a manager");
              }
            },
            conn.signal,
          );
        } catch (e) {
          if (stop) return;
          // Not this counter's charge (or gone): asking again won't help
          if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return giveUp("This payment can't be checked from here — check the terminal and ask a manager");
          if (e instanceof ApiError && e.status === 401) return giveUp("Signed out — sign in again, then check the terminal");
        }
        if (stop) return;
        // The connection dropped before the charge settled (network blip, server restart): connect again
        drops++;
        if (drops >= WARN_AFTER) setTroubleOf({ id: pendingId, text: "Can't reach the server — still trying; check the terminal" });
        await new Promise((r) => setTimeout(r, Math.min(1000 * drops, 5000)));
      }
    };
    void listen();
    return () => {
      stop = true;
      conn.abort();
      clearTimeout(late);
    };
  }, [pendingId, expiresAt]);

  async function start() {
    if (sending.current || busy) return;
    if (!Number.isFinite(amount) || amount <= 0) return toast.error("Enter the amount to charge");
    if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) return toast.error("The amount can have at most 2 decimals");
    const problem = check?.();
    if (problem) return toast.error(problem);
    sending.current = true;
    setBusy(true);
    try {
      const c = await api.post<CardCharge>("/pos/card/charge", { billRef: billRef(), mode, amount: Math.round(amount * 100) / 100, billTotal: billTotal && billTotal > 0 ? Math.round(billTotal * 100) / 100 : undefined });
      if (!c?.id || !c.status) throw new Error("The server sent an unexpected reply — check the terminal before trying again");
      onCharge(c);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  async function cancel() {
    if (!charge || sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      const c = await api.post<CardCharge & { cancelRefused?: boolean }>(`/pos/card/${charge.id}/cancel`);
      onCharge(c);
      setTroubleOf(null);
      if (c.status === "PENDING") {
        // The terminal has it open: it is cancelled there, and this screen clears when Pine Labs lets go
        const text = "Press Cancel on the terminal — this clears by itself once the terminal lets go (within 2 minutes)";
        setCancelNoteOf({ id: c.id, text });
        toast.warn(text);
      } else if (c.status === "APPROVED") toast.success("The customer had already paid — payment approved");
      else if (c.status === "REVIEW") toast.error(c.message || "Paid on the terminal but it doesn't match the bill — call a manager");
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const box = compact ? "min-w-0 flex-1 px-2 py-1 text-[11px]" : "px-3 py-2 text-xs";

  if (charge?.status === "APPROVED") {
    return (
      <div className={cx("flex items-center gap-1.5 rounded-lg bg-brand-50 text-brand-800", box)}>
        <CheckCircle2 className="size-4 shrink-0 text-brand-600" />
        <span className="min-w-0 flex-1 truncate" title={charge.summary ?? undefined}>
          <b>Paid {inr(charge.amount)}</b> {charge.summary ?? ""}
        </span>
      </div>
    );
  }

  if (charge?.status === "PENDING") {
    return (
      <div className={cx("space-y-1 rounded-lg", trouble ? "bg-ochre-100 text-ochre-800" : "bg-sky-50 text-sky-800", box)}>
        <div className="flex items-center gap-2">
          {trouble ? <AlertTriangle className="size-4 shrink-0" /> : <Loader2 className="size-4 shrink-0 animate-spin" />}
          <span className="min-w-0 flex-1 truncate">
            {cancelNote
              ? compact
                ? "Cancelling…"
                : `Cancelling on the terminal — ${inr(charge.amount)}`
              : compact
                ? "Waiting on terminal…"
                : `Waiting for the customer to ${mode === "UPI" ? "scan the QR" : "tap / insert the card"} on the terminal — ${inr(charge.amount)}`}
          </span>
          <button type="button" disabled={busy} onClick={() => void cancel()} className="flex shrink-0 items-center gap-0.5 font-semibold text-red-600 hover:underline disabled:opacity-50">
            <X className="size-3.5" /> Cancel
          </button>
        </div>
        {/* What the terminal is doing right now (as Pine Labs reports it) */}
        {!trouble && !cancelNote && charge.message?.startsWith("Terminal:") && <p className="truncate text-[11px] font-medium">{charge.message}</p>}
        {trouble && <p className="text-[11px]">{trouble}</p>}
        {cancelNote && !trouble && <p className="text-[11px]">{cancelNote}</p>}
      </div>
    );
  }

  const ended = charge && (charge.status === "FAILED" || charge.status === "CANCELLED") ? charge : null;

  return (
    <div className={cx(compact ? "min-w-0 flex-1" : "space-y-1")}>
      {charge?.status === "REVIEW" && (
        <p className="mb-1 flex items-start gap-1.5 rounded-lg bg-red-50 px-2 py-1.5 text-[11px] text-red-700">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>
            <b>Don&apos;t hand over the goods yet.</b> {charge.message || `${inr(charge.amount)} was paid on the terminal but doesn't match the bill.`} A manager must check it with Pine Labs.
          </span>
        </p>
      )}
      <Button
        type="button"
        size="sm"
        variant="secondary"
        className={cx(compact ? "h-8 w-full text-xs" : "h-9 w-full")}
        loading={busy}
        loadingText="Sending…"
        disabled={disabled || busy}
        icon={<CreditCard className="size-4" />}
        onClick={() => void start()}
      >
        {`Charge ${inr(amount)} on terminal${mode === "UPI" ? " (UPI QR)" : mode === "KCC" ? " (KCC card)" : mode === "CREDIT_CARD" ? " (credit card)" : mode === "DEBIT_CARD" ? " (debit card)" : ""}`}
      </Button>
      {/* The last try ended unpaid: say so on the bill straight away, with the terminal's reason */}
      {ended && (
        <p role="alert" className={cx("mt-1 flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-[11px]", ended.status === "FAILED" ? "bg-red-50 text-red-700" : "bg-ochre-100 text-ochre-800")}>
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0">
            <b>{ended.status === "FAILED" ? `Payment failed — ${inr(ended.amount)}` : `Payment cancelled — ${inr(ended.amount)}`}.</b> {ended.message || ""}
            {!compact && " Charge again or switch the payment mode."}
          </span>
        </p>
      )}
    </div>
  );
}
