"use client";

import { MonitorCheck, Pencil, Power, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Field, Input, Modal, PageHeader, Select, Spinner, errMsg, useConfirm, useToast } from "@/components/ui";
import { dateTime } from "@/lib/format";
import { api } from "@/lib/api";

interface Terminal {
  id: string;
  name: string;
  branchId: string;
  deviceId: string;
  pineLabsPosCode: string | null;
  pineLabsImei: string | null;
  isActive: boolean;
  lastSeenAt: string | null;
}
interface Reply {
  terminals: Terminal[];
  branches: { id: string; code: string; name: string }[];
  thisDevice: string | null;
}

/**
 * Admin → POS Counters (inside the ERP). A counter is registered from the PC itself: sign in to the ERP on that PC,
 * open this page and register it. Counter-only cashiers can then sign in on any active counter, and only there;
 * they land on New Sale and bill for the counter's branch.
 */
export function PosCounters() {
  const toast = useToast();
  const confirm = useConfirm();
  const [data, setData] = useState<Reply | null>(null);
  const [edit, setEdit] = useState<Terminal | "new" | null>(null);

  const load = useCallback(() => {
    api
      .get<Reply>("/pos/terminals")
      .then(setData)
      .catch((e) => toast.error(errMsg(e)));
  }, [toast]);
  useEffect(() => {
    // Started after the effect: the list arrives asynchronously
    void Promise.resolve().then(load);
  }, [load]);

  const mine = data?.terminals.find((t) => t.deviceId === data.thisDevice);
  const branchName = (id: string) => data?.branches.find((b) => b.id === id)?.name ?? "Inactive branch";

  return (
    <div className="space-y-4">
      <PageHeader title="POS Counters" subtitle="The PCs that bill at the counter. Counter-only staff can sign in on these PCs only." />
      {!data ? (
        <Spinner />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-surface p-4 shadow-sm ring-1 ring-slate-200">
            <MonitorCheck className="size-8 text-brand-600" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-slate-900">{mine ? `This PC is ${mine.name}` : "This PC is not a counter yet"}</p>
              <p className="truncate font-mono text-xs text-slate-500">Device {data.thisDevice ?? "unknown (private window?)"}</p>
            </div>
            {!mine && data.thisDevice && <Button onClick={() => setEdit("new")}>Register This PC</Button>}
          </div>
          <div className="overflow-hidden rounded-xl bg-surface shadow-sm ring-1 ring-slate-200">
            {data.terminals.length === 0 && <p className="p-6 text-center text-sm text-slate-500">No counters yet. Open this page on each counter PC and register it.</p>}
            {data.terminals.map((t) => (
              <div key={t.id} className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-3 last:border-0">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-slate-900">
                    {t.name} {t.deviceId === data.thisDevice && <Badge tone="blue">This PC</Badge>} {!t.isActive && <Badge tone="red">Off</Badge>}
                  </p>
                  <p className="truncate text-xs text-slate-500">
                    {branchName(t.branchId)} · Pine Labs {t.pineLabsPosCode ? t.pineLabsPosCode : "not linked"} · Last used {t.lastSeenAt ? dateTime(t.lastSeenAt) : "never"}
                  </p>
                </div>
                <Button size="sm" variant="secondary" icon={<Pencil className="size-3.5" />} onClick={() => setEdit(t)}>
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Power className="size-3.5" />}
                  onClick={async () => {
                    try {
                      await api.patch(`/pos/terminals/${t.id}`, { isActive: !t.isActive });
                      load();
                    } catch (e) {
                      toast.error(errMsg(e));
                    }
                  }}
                >
                  {t.isActive ? "Switch Off" : "Switch On"}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  icon={<Trash2 className="size-3.5" />}
                  onClick={async () => {
                    if (!(await confirm(`Remove ${t.name}? Counter staff can no longer sign in on that PC.`, { danger: true, confirmLabel: "Remove" }))) return;
                    try {
                      await api.del(`/pos/terminals/${t.id}`);
                      load();
                    } catch (e) {
                      toast.error(errMsg(e));
                    }
                  }}
                />
              </div>
            ))}
          </div>
          <div className="rounded-xl bg-surface p-4 text-sm text-slate-600 shadow-sm ring-1 ring-slate-200">
            <p className="font-semibold text-slate-900">Giving someone counter-only access</p>
            <ol className="mt-1 list-decimal space-y-0.5 pl-5">
              <li>Admin → Roles: a role on the Cashier base (e.g. “POS Cashier”) with <b>Counter Only</b> and the billing ticks: Bill at the counter, Customers view / add, Own shifts.</li>
              <li>Admin → Users: give the person that role and set their password.</li>
              <li>They sign in at any active counter, land on New Sale, and see nothing else in the menu. What they can do is exactly their role&apos;s ticks.</li>
            </ol>
          </div>
        </>
      )}
      {edit && data && (
        <CounterForm
          value={edit === "new" ? null : edit}
          branches={data.branches}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function CounterForm({ value, branches, onClose, onSaved }: { value: Terminal | null; branches: Reply["branches"]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(value?.name ?? "");
  const [branchId, setBranchId] = useState(value?.branchId ?? branches[0]?.id ?? "");
  const [code, setCode] = useState(value?.pineLabsPosCode ?? "");
  const [imei, setImei] = useState(value?.pineLabsImei ?? "");
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const body = { name: name.trim(), branchId, pineLabsPosCode: code.trim() || null, pineLabsImei: imei.trim() || null };
      if (value) await api.patch(`/pos/terminals/${value.id}`, body);
      else await api.post("/pos/terminals", body);
      toast.success(value ? "Counter saved" : `This PC is now ${body.name}`);
      onSaved();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      onClose={onClose}
      title={value ? `Edit ${value.name}` : "Register This PC as a Counter"}
      size="sm"
      footer={
        <Button type="submit" form="counter-form" loading={busy} disabled={!name.trim() || !branchId}>
          Save
        </Button>
      }
    >
      <form id="counter-form" onSubmit={submit} className="space-y-3">
        <Field label="Counter Name" required>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="POS 1" maxLength={40} autoFocus />
        </Field>
        <Field label="Bills For Branch" required>
          <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} ({b.code})
              </option>
            ))}
          </Select>
        </Field>
        <p className="pt-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Pine Labs terminal (optional — leave blank to use the one in the server .env)</p>
        <Field label="Pine Labs Client ID">
          <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="From Pine Labs" maxLength={40} />
        </Field>
        <Field label="Device Serial No.">
          <Input value={imei} onChange={(e) => setImei(e.target.value)} placeholder="From Pine Labs" maxLength={40} />
        </Field>
      </form>
    </Modal>
  );
}
