"use client";

import { AlertTriangle, CheckCircle2, Clock, Download, RefreshCw, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Badge, Button, Card, DateInput, EmptyRow, ErrorBox, Field, FilterBar, Input, LoadingRow, Modal, PageHeader, Select, StatCard, Table, Td, Textarea, Th, errMsg, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { dateTime, downloadCsv, inr, today } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import { modeLabel } from "@/lib/types";
import type { TerminalConfig } from "./TerminalCharge";

/** A terminal payment as the manager list shows it (backend: PineLabsService.describe) */
interface TerminalPayment {
  id: string;
  mode: string;
  amount: number;
  status: "PENDING" | "APPROVED" | "BILLED" | "FAILED" | "CANCELLED" | "REVIEW" | "VOIDED";
  message: string | null;
  approvalCode: string | null;
  summary: string | null;
  plutusRef: string | null;
  txnNo: string | null;
  billRef: string;
  terminal: string;
  cashier: string | null;
  sale: { id: string; invoiceNo: string } | null;
  review: string | null;
  resolved: { action: string; byName?: string; at: string; note: string; voidRef?: string } | null;
  createdAt: string;
  updatedAt: string;
}

interface Attention {
  unbilled: TerminalPayment[];
  review: TerminalPayment[];
  stuck: TerminalPayment[];
}

interface Report {
  rows: TerminalPayment[];
  totals: Record<string, { count: number; amount: number }>;
  byMode: Record<string, { count: number; amount: number }>;
  capped: boolean;
}

const STATUS_TONE: Record<TerminalPayment["status"], "green" | "amber" | "red" | "blue" | "slate" | "violet"> = {
  BILLED: "green",
  APPROVED: "blue",
  PENDING: "amber",
  REVIEW: "red",
  FAILED: "slate",
  CANCELLED: "slate",
  VOIDED: "violet",
};
const STATUS_LABEL: Record<TerminalPayment["status"], string> = {
  BILLED: "Billed",
  APPROVED: "Paid, not billed",
  PENDING: "Waiting",
  REVIEW: "Held for check",
  FAILED: "Failed",
  CANCELLED: "Cancelled",
  VOIDED: "Voided",
};

type Action = { row: TerminalPayment; action: "CONFIRM" | "VOID" };

/**
 * Finance → Card / UPI Terminal: every Pine Labs payment, what needs a manager (paid but never billed, held for a
 * check, stuck waiting), settling those, and a day's list to match against Pine Labs' settlement report.
 */
export function TerminalPayments() {
  const { can, isAdmin } = useAuth();
  const toast = useToast();
  const canDecide = can("approvals.decide");
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [status, setStatus] = useState("");
  const [mode, setMode] = useState("");
  const report = useApi<Report>("/pos/card/payments", { from, to, status: status || undefined, mode: mode || undefined });
  const attention = useApi<Attention>("/pos/card/attention");
  const config = useApi<TerminalConfig & { warnings?: string[] }>(can("sales.bill") ? "/pos/card/config" : null);
  const [acting, setActing] = useState<Action | null>(null);
  const [checking, setChecking] = useState<string | null>(null);

  const reloadAll = () => {
    report.reload();
    attention.reload();
  };

  async function check(row: TerminalPayment) {
    setChecking(row.id);
    try {
      const r = await api.post<TerminalPayment>(`/pos/card/${row.id}/resolve`, { action: "CHECK" });
      toast.success(r.status === "PENDING" ? "Pine Labs still has it waiting" : `Now: ${STATUS_LABEL[r.status]}`);
      reloadAll();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setChecking(null);
    }
  }

  function exportCsv() {
    const rows = report.data?.rows ?? [];
    downloadCsv(
      `terminal-payments-${from}-to-${to}.csv`,
      ["Time", "Terminal", "Cashier", "Mode", "Amount", "Status", "Invoice", "Card / UPI", "Approval code", "Pine Labs ref", "Our txn no", "Message"],
      rows.map((r) => [dateTime(r.createdAt), r.terminal, r.cashier, modeLabel(r.mode), r.amount.toFixed(2), STATUS_LABEL[r.status], r.sale?.invoiceNo, r.summary, r.approvalCode, r.plutusRef, r.txnNo, r.message]),
    );
  }

  const att = attention.data;
  const needs = att ? att.unbilled.length + att.review.length + att.stuck.length : 0;
  const totals = report.data?.totals ?? {};
  const taken = Object.values(report.data?.byMode ?? {}).reduce((s, m) => s + m.amount, 0);

  return (
    <>
      <PageHeader
        title="Card / UPI Terminal"
        subtitle="Every Pine Labs terminal payment — match the day's list with the Pine Labs settlement report"
        actions={
          <div className="flex gap-2">
            <Button variant="secondary" icon={<RefreshCw className="size-4" />} onClick={reloadAll} loading={report.refreshing || attention.refreshing} loadingText="Refreshing…">
              Refresh
            </Button>
            <Button variant="secondary" icon={<Download className="size-4" />} onClick={exportCsv} disabled={!report.data?.rows.length}>
              Export CSV
            </Button>
          </div>
        }
      />

      {isAdmin && !!config.data?.warnings?.length && (
        <div className="mb-4 space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          <p className="flex items-center gap-1.5 font-semibold">
            <ShieldAlert className="size-4" /> Pine Labs set-up needs attention
          </p>
          {config.data.warnings.map((w) => (
            <p key={w}>• {w}</p>
          ))}
        </div>
      )}

      {/* What a manager must settle */}
      {attention.error ? (
        <ErrorBox message={attention.error} onRetry={attention.reload} />
      ) : (
        needs > 0 && (
          <Card title={`Needs a manager (${needs})`} className="mb-4">
            <div className="space-y-3 p-3">
              <AttentionList
                title="Paid on the terminal, but no bill was saved"
                hint="The customer paid but the bill wasn't completed. Finish the bill on that counter, or void the payment on the terminal and record it here."
                rows={att!.unbilled}
                icon={<AlertTriangle className="size-4 text-red-600" />}
                actions={(r) => canDecide && <Button size="sm" variant="secondary" onClick={() => setActing({ row: r, action: "VOID" })}>Voided on terminal…</Button>}
              />
              <AttentionList
                title="Held for a check — paid, but it didn't match the bill"
                hint="Check the payment in the Pine Labs merchant portal. If it is right, confirm it; if not, void it on the terminal."
                rows={att!.review}
                icon={<ShieldAlert className="size-4 text-red-600" />}
                actions={(r) =>
                  canDecide && (
                    <div className="flex gap-1.5">
                      <Button size="sm" variant="secondary" onClick={() => setActing({ row: r, action: "CONFIRM" })}>Confirm…</Button>
                      <Button size="sm" variant="secondary" onClick={() => setActing({ row: r, action: "VOID" })}>Voided…</Button>
                    </div>
                  )
                }
              />
              <AttentionList
                title="Stuck waiting on Pine Labs"
                hint="Pine Labs hasn't closed these. Check again; the server also re-checks them by itself every 15 seconds."
                rows={att!.stuck}
                icon={<Clock className="size-4 text-amber-600" />}
                actions={(r) => (
                  <Button size="sm" variant="secondary" loading={checking === r.id} loadingText="Checking…" onClick={() => void check(r)}>
                    Check now
                  </Button>
                )}
              />
            </div>
          </Card>
        )
      )}

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Taken on the terminal" value={inr(taken)} sub={`${(totals.BILLED?.count ?? 0) + (totals.APPROVED?.count ?? 0)} payments`} tone="green" icon={<CheckCircle2 />} />
        {Object.entries(report.data?.byMode ?? {})
          .sort((a, b) => b[1].amount - a[1].amount)
          .slice(0, 2)
          .map(([m, v]) => (
            <StatCard key={m} label={modeLabel(m)} value={inr(v.amount)} sub={`${v.count} payments`} tone="blue" />
          ))}
        <StatCard label="Failed / cancelled" value={(totals.FAILED?.count ?? 0) + (totals.CANCELLED?.count ?? 0)} sub="tries that took no money" tone="slate" />
      </div>

      <Card>
        <FilterBar>
          <DateInput value={from} onChange={(e) => setFrom(e.target.value)} className="min-w-0 flex-1 sm:w-38 sm:flex-none" aria-label="From date" />
          <DateInput value={to} onChange={(e) => setTo(e.target.value)} className="min-w-0 flex-1 sm:w-38 sm:flex-none" aria-label="To date" />
          <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status" className="sm:w-44">
            <option value="">All statuses</option>
            {(Object.keys(STATUS_LABEL) as TerminalPayment["status"][]).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </Select>
          <Select value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Mode" className="sm:w-40">
            <option value="">All modes</option>
            {["CREDIT_CARD", "DEBIT_CARD", "UPI", "KCC", "CARD"].map((m) => (
              <option key={m} value={m}>
                {modeLabel(m)}
              </option>
            ))}
          </Select>
        </FilterBar>
        {report.error ? (
          <div className="p-3">
            <ErrorBox message={report.error} onRetry={report.reload} />
          </div>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Time</Th>
                <Th>Terminal / Cashier</Th>
                <Th>Mode</Th>
                <Th right>Amount</Th>
                <Th>Status</Th>
                <Th>Invoice</Th>
                <Th>Card / UPI · Approval</Th>
                <Th>Pine Labs Ref</Th>
              </tr>
            </thead>
            <tbody>
              {report.loading ? (
                <LoadingRow colSpan={8} />
              ) : !report.data?.rows.length ? (
                <EmptyRow colSpan={8}>No terminal payments in these days</EmptyRow>
              ) : (
                report.data.rows.map((r) => (
                  <tr key={r.id} className="border-b border-slate-100 align-top last:border-0">
                    <Td className="whitespace-nowrap">{dateTime(r.createdAt)}</Td>
                    <Td>
                      <div>{r.terminal}</div>
                      <div className="text-xs text-slate-500">{r.cashier ?? "—"}</div>
                    </Td>
                    <Td>{modeLabel(r.mode)}</Td>
                    <Td right className="num font-medium">
                      {inr(r.amount)}
                    </Td>
                    <Td>
                      <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>
                      {r.message && !["BILLED", "APPROVED"].includes(r.status) && <div className="mt-0.5 max-w-64 text-xs text-slate-500">{r.message}</div>}
                    </Td>
                    <Td>{r.sale ? <Link href={`/sales/${r.sale.id}`} className="font-medium text-brand-700 hover:underline">{r.sale.invoiceNo}</Link> : "—"}</Td>
                    <Td className="max-w-72 text-xs">{r.summary ?? "—"}</Td>
                    <Td className="font-mono text-xs">{r.plutusRef ?? "—"}</Td>
                  </tr>
                ))
              )}
            </tbody>
          </Table>
        )}
        {report.data?.capped && <p className="p-3 text-xs text-amber-700">Showing the latest 1,000 — pick fewer days to see all.</p>}
      </Card>

      <ResolveModal acting={acting} onClose={() => setActing(null)} onDone={() => (setActing(null), reloadAll())} />
    </>
  );
}

function AttentionList({ title, hint, rows, icon, actions }: { title: string; hint: string; rows: TerminalPayment[]; icon: React.ReactNode; actions: (r: TerminalPayment) => React.ReactNode }) {
  if (!rows.length) return null;
  return (
    <div className="rounded-lg border border-slate-200">
      <div className="border-b border-slate-100 bg-slate-50 px-3 py-2">
        <p className="flex items-center gap-1.5 text-sm font-semibold">
          {icon} {title} ({rows.length})
        </p>
        <p className="text-xs text-slate-500">{hint}</p>
      </div>
      <ul className="divide-y divide-slate-100">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm">
            <span className="num font-semibold">{inr(r.amount)}</span>
            <span>{modeLabel(r.mode)}</span>
            <span className="text-slate-500">
              {r.terminal} · {r.cashier ?? "—"} · {dateTime(r.createdAt)}
            </span>
            {r.summary && <span className="text-xs text-slate-500">{r.summary}</span>}
            {r.review && <span className="text-xs text-red-600">{r.review}</span>}
            <span className="ml-auto">{actions(r)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ResolveModal({ acting, onClose, onDone }: { acting: Action | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [note, setNote] = useState("");
  const [voidRef, setVoidRef] = useState("");
  const [busy, setBusy] = useState(false);
  const row = acting?.row;
  const isVoid = acting?.action === "VOID";

  async function submit() {
    if (!acting) return;
    if (note.trim().length < 5) return toast.error("Write what was checked (at least 5 characters)");
    if (isVoid && !voidRef.trim()) return toast.error("Enter the void / refund slip reference from the terminal");
    setBusy(true);
    try {
      await api.post(`/pos/card/${acting.row.id}/resolve`, { action: acting.action, note: note.trim(), voidRef: isVoid ? voidRef.trim() : undefined });
      toast.success(isVoid ? "Recorded as voided — it can't be used on a bill" : "Confirmed — it can now be used on its bill");
      setNote("");
      setVoidRef("");
      onDone();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={!!acting}
      onClose={onClose}
      title={isVoid ? "Record a payment voided on the terminal" : "Confirm a payment held for a check"}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Back
          </Button>
          <Button variant={isVoid ? "danger" : "primary"} loading={busy} loadingText="Saving…" onClick={() => void submit()}>
            {isVoid ? "Record as voided" : "Confirm payment"}
          </Button>
        </>
      }
    >
      {row && (
        <div className="space-y-3 text-sm">
          <p className="rounded-lg bg-slate-50 p-2">
            <b>{inr(row.amount)}</b> {modeLabel(row.mode)} · {row.terminal} · {dateTime(row.createdAt)}
            {row.summary && <span className="block text-xs text-slate-500">{row.summary}</span>}
            {row.review && <span className="block text-xs text-red-600">{row.review}</span>}
          </p>
          {isVoid ? (
            <p className="text-xs text-slate-600">First void (or refund) the payment on the Pine Labs terminal itself. Then type the reference printed on its void slip.</p>
          ) : (
            <p className="text-xs text-slate-600">Only confirm after checking this exact payment and amount in the Pine Labs merchant portal.</p>
          )}
          {isVoid && (
            <Field label="Void slip reference" required>
              <Input value={voidRef} onChange={(e) => setVoidRef(e.target.value)} maxLength={40} placeholder="e.g. invoice no. on the void slip" />
            </Field>
          )}
          <Field label="What was checked" required>
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder={isVoid ? "e.g. Customer left before billing; voided on POS 1" : "e.g. Verified ₹1,150 in Pine Labs portal"} />
          </Field>
        </div>
      )}
    </Modal>
  );
}
