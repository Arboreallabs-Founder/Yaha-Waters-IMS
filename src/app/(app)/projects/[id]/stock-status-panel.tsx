"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Lock, CheckCircle2, AlertTriangle, XCircle, ArrowRight, Clock, Truck, FileClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { formatDate, formatNumber } from "@/lib/utils";
import type { ActionResult } from "./actions";

/** One line of "Where it came from". */
export type StockSource =
  | {
      /** used = already consumed (In WIP); blocked = reserved for this project now. */
      kind: "used" | "blocked";
      qty: number;
      /** Where the stock first came in: a GRN for this project, general stock, another project's GRN, or opening stock with no GRN. */
      origin: "this_project" | "stock" | "other_project" | "no_grn";
      grnId: string | null;
      grnNo: string | null;
      receivedAt: string | null;
      poId: string | null;
      poNo: string | null;
      fromProjectNo: string | null;
    }
  | { kind: "grn_unsigned"; qty: number; grnId: string; grnNo: string; receivedAt: string | null }
  | {
      kind: "ordered";
      /** Still to come on this PO line. */
      qty: number;
      ordered: number;
      poId: string;
      poNo: string;
      expectedDate: string | null;
      /** The line is on a revision that is waiting to be signed; the vendor has the earlier version. */
      revisionPending: boolean;
    }
  | { kind: "po_unsigned"; qty: number; poId: string; poNo: string; poStatus: string };

export type StockStatusRow = {
  component_id: string;
  component_label: string;
  required: number;
  /** Already consumed on this project — netted off `required`, so it can't read as still-needed. */
  consumed_mine: number;
  blocked_mine: number;
  open_available: number;
  elsewhere: { project_no: string; qty: number }[];
  status: "in_wip" | "blocked" | "available" | "grn_unsigned" | "ordered" | "po_unsigned" | "issued_elsewhere" | "not_ordered";
  /** What's still needed after everything in stock, received, ordered and raised is counted. */
  still_missing: number;
  sources: StockSource[];
  /** Consumables are never blocked — consumed straight from stock. */
  consumable?: boolean;
};

const STATUS_META: Record<StockStatusRow["status"], { label: string; icon: React.ElementType; className: string }> = {
  in_wip:           { label: "In WIP — already used",    icon: CheckCircle2,  className: "text-emerald-700" },
  blocked:          { label: "Blocked for this project", icon: Lock,          className: "text-blue-700" },
  available:        { label: "Available — not yet blocked", icon: CheckCircle2, className: "text-green-700" },
  grn_unsigned:     { label: "Received — GRN awaiting signature", icon: Clock, className: "text-amber-700" },
  ordered:          { label: "Ordered — not delivered yet", icon: Truck,         className: "text-sky-700" },
  po_unsigned:      { label: "PO raised — not signed yet",  icon: FileClock,     className: "text-amber-700" },
  issued_elsewhere: { label: "Issued to another project",  icon: AlertTriangle, className: "text-amber-700" },
  not_ordered:      { label: "Not ordered",                 icon: XCircle,       className: "text-red-700" },
};

export function StockStatusPanel({
  projectId,
  bomId,
  bomApproved,
  rows,
  allJobWork = false,
  canWrite,
  blockAction,
}: {
  projectId: string;
  bomId: string | null;
  bomApproved: boolean;
  rows: StockStatusRow[];
  /** True when every planned component is job-work — see the Job work section above instead. */
  allJobWork?: boolean;
  canWrite: boolean;
  blockAction: (fd: FormData) => Promise<ActionResult>;
}) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<{ message?: string; id?: string } | null>(null);

  async function onBlock() {
    if (!bomId) return;
    setBusy(true);
    setError(null);
    setResult(null);
    const fd = new FormData();
    fd.set("project_id", projectId);
    fd.set("bom_id", bomId);
    const res = await blockAction(fd);
    setBusy(false);
    if (res?.error) { setError(res.error); return; }
    setResult({ message: res.message, id: res.id });
    router.refresh();
  }

  if (rows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {allJobWork
          ? "Every component in this BOM is job-work — see the Job work section above instead."
          : "Generate the BOM to see stock status."}
      </p>
    );
  }

  const availableRows = rows.filter((r) => r.status === "available" && !r.consumable);

  return (
    <div className="space-y-4">
      {availableRows.length > 0 && (
        <div className="flex items-start gap-2.5 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600" />
          <div>
            <p className="font-medium">
              Stock received — {availableRows.length} component{availableRows.length === 1 ? "" : "s"} available but not yet blocked for this project.
            </p>
            <p className="mt-0.5 text-amber-800">
              {availableRows.map((r) => r.component_label).join(", ")}
              {canWrite && bomApproved ? " — use “Block stock for BOM” below to reserve it." : ""}
            </p>
          </div>
        </div>
      )}

      {canWrite && (
        <div className="flex flex-wrap items-center gap-2">
          <Button loading={busy} disabled={!bomApproved} onClick={onBlock}>
            <Lock className="size-4" /> Block stock for BOM
          </Button>
          {!bomApproved && <span className="text-xs text-muted-foreground">Approve the BOM first.</span>}
        </div>
      )}

      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {result && (
        <div className="rounded-md border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
          <p>{result.message}</p>
          {result.id && (
            <Link href={`/requisitions/${result.id}`} className="mt-1 inline-flex items-center gap-1 underline">
              Open requisition <ArrowRight className="size-3.5" />
            </Link>
          )}
        </div>
      )}

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Component</TableHead>
            <TableHead>Required</TableHead>
            <TableHead>In WIP</TableHead>
            <TableHead>Blocked (mine)</TableHead>
            <TableHead>Available</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Where it came from</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            const meta = STATUS_META[r.status];
            const Icon = meta.icon;
            return (
              <TableRow key={r.component_id}>
                <TableCell className="font-medium">
                  {r.component_label}
                  {r.consumable && (
                    <span className="block text-xs font-normal text-muted-foreground">Consumable — consumed directly, not blocked.</span>
                  )}
                </TableCell>
                <TableCell>{formatNumber(r.required)}</TableCell>
                <TableCell className={r.consumed_mine > 0 ? "text-emerald-700" : "text-muted-foreground"}>
                  {r.consumed_mine > 0 ? formatNumber(r.consumed_mine) : "—"}
                </TableCell>
                <TableCell>{formatNumber(r.blocked_mine)}</TableCell>
                <TableCell>{formatNumber(r.open_available)}</TableCell>
                <TableCell>
                  <span className={`inline-flex items-center gap-1 text-xs ${meta.className}`}>
                    <Icon className="size-3.5" /> {meta.label}
                  </span>
                  {r.still_missing > 0 && r.status !== "not_ordered" && (
                    <span className="block text-[11px] text-red-700">
                      {formatNumber(r.still_missing)} still not ordered
                    </span>
                  )}
                  {/* Another project holding the same part is only a problem when
                      this one is actually short of it. When this project's own
                      demand is already covered, an unlabelled amber chip naming
                      someone else reads as a conflict that isn't there — so it is
                      labelled, and styled as plain context rather than a warning. */}
                  {r.elsewhere.length > 0 && (
                    <div className="mt-1">
                      <span className="text-[11px] text-muted-foreground">
                        {r.status === "issued_elsewhere" ? "Held by:" : "Also held by (not needed here):"}
                      </span>
                      <div className="mt-0.5 flex flex-wrap gap-1">
                        {r.elsewhere.map((e) => (
                          <Badge
                            key={e.project_no}
                            variant={r.status === "issued_elsewhere" ? "warning" : "secondary"}
                          >
                            {e.project_no} · {formatNumber(e.qty)}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  )}
                </TableCell>
                <TableCell className="min-w-64 text-xs">
                  {r.sources.length === 0 ? (
                    <span className="text-muted-foreground">
                      {r.status === "not_ordered" ? "No PO raised for this project" : "—"}
                    </span>
                  ) : (
                    <ul className="space-y-0.5">
                      {r.sources.map((src, i) => <SourceLine key={i} s={src} />)}
                    </ul>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <p className="text-xs text-muted-foreground">
        Stock "issued to another project" can be freed from that component's Inventory page (admin/team lead → Unissue).
      </p>
    </div>
  );
}

const linkCls = "text-primary hover:underline";

function PoLink({ id, no }: { id: string | null; no: string | null }) {
  if (!no) return null;
  return id ? <Link href={`/purchase-orders/${id}`} className={linkCls}>{no}</Link> : <>{no}</>;
}

function GrnLink({ id, no }: { id: string | null; no: string | null }) {
  if (!no) return null;
  return id ? <Link href={`/grn/${id}`} className={linkCls}>{no}</Link> : <>{no}</>;
}

function SourceLine({ s }: { s: StockSource }) {
  const qty = <span className="font-medium tabular-nums">{formatNumber(s.qty)}</span>;

  if (s.kind === "grn_unsigned") {
    return (
      <li>
        {qty} on <GrnLink id={s.grnId} no={s.grnNo} />
        {s.receivedAt && <> ({formatDate(s.receivedAt)})</>}
        <span className="text-amber-700"> — GRN awaiting signature</span>
      </li>
    );
  }

  if (s.kind === "ordered") {
    const overdue = !!s.expectedDate && s.expectedDate < new Date().toISOString().slice(0, 10);
    return (
      <li>
        {qty}
        {s.qty < s.ordered && <> of {formatNumber(s.ordered)}</>} still to come on <PoLink id={s.poId} no={s.poNo} />
        {s.expectedDate && (
          <span className={overdue ? "text-red-700" : "text-muted-foreground"}>
            {overdue ? ` — overdue since ${formatDate(s.expectedDate)}` : ` — due ${formatDate(s.expectedDate)}`}
          </span>
        )}
        {s.revisionPending && <span className="text-amber-700"> (revision waiting for signature)</span>}
      </li>
    );
  }

  if (s.kind === "po_unsigned") {
    return (
      <li>
        {qty} on <PoLink id={s.poId} no={s.poNo} />
        <span className="text-amber-700">
          {s.poStatus === "draft" ? " — draft, not signed yet" : " — waiting for signature"}
        </span>
      </li>
    );
  }

  const verb = s.kind === "used" ? "used" : "blocked";
  const grn = s.grnNo ? (
    <>
      {s.poNo ? <><PoLink id={s.poId} no={s.poNo} /> → </> : null}
      <GrnLink id={s.grnId} no={s.grnNo} />
      {s.receivedAt && <> ({formatDate(s.receivedAt)})</>}
    </>
  ) : null;

  return (
    <li>
      {qty} {verb} ·{" "}
      {s.origin === "this_project" && grn}
      {s.origin === "stock" && <>from stock{grn && <>, {grn}</>}</>}
      {s.origin === "other_project" && <>borrowed from {s.fromProjectNo ?? "another project"}{grn && <>, {grn}</>}</>}
      {s.origin === "no_grn" && <span className="text-muted-foreground">opening stock (no GRN)</span>}
    </li>
  );
}
