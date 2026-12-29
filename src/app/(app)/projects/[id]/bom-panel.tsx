"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Cog, Check, Lock, Unlock, Plus, Trash2, Send, Undo2, Pencil, Clock, AlertTriangle, ListChecks, ArrowUp, ArrowDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Combobox } from "@/components/ui/combobox";
import { Badge } from "@/components/ui/badge";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { cn, formatNumber } from "@/lib/utils";
import type { BomChange, BomReview } from "@/lib/bom-diff";
import type { ActionResult } from "./actions";

type Bom = {
  id: string;
  status: "draft" | "pending_approval" | "approved";
  approved_at: string | null;
  approved_by_name: string | null;
  submitted_at: string | null;
  submitted_by_name: string | null;
  review_note: string | null;
} | null;
type BomLine = { id: string; component_id: string | null; component_label: string; required_qty: number; source: string; note: string | null };
type Component = { id: string; component_no: string; name: string };
type Act = (fd: FormData) => Promise<ActionResult>;

const KIND_ORDER = { new: 0, changed: 1, deleted: 2 } as const;
const KIND_LABEL = { new: "New component", changed: "Qty changed", deleted: "Deleted component" } as const;
const KIND_BADGE = { new: "success", changed: "warning", deleted: "destructive" } as const;

/** Old quantity struck through in red, the new one next to it, and the difference. */
function QtyChange({ change }: { change: BomChange }) {
  if (change.kind === "new") return <span className="font-semibold text-green-700">{formatNumber(change.newQty)}</span>;
  if (change.kind === "deleted") return <span className="text-red-700 line-through">{formatNumber(change.oldQty)}</span>;
  const up = change.newQty > change.oldQty;
  const Arrow = up ? ArrowUp : ArrowDown;
  return (
    <span className="inline-flex items-center gap-x-2 whitespace-nowrap">
      <span className="text-red-600 line-through">{formatNumber(change.oldQty)}</span>
      <span className="font-semibold">{formatNumber(change.newQty)}</span>
      <span className="inline-flex items-center text-xs text-muted-foreground" title={up ? "Increased" : "Decreased"}>
        <Arrow className="size-3" aria-label={up ? "up" : "down"} />
        {formatNumber(Math.abs(change.newQty - change.oldQty))}
      </span>
    </span>
  );
}

export function BomPanel({
  projectId,
  bom,
  lines,
  review,
  components,
  canWrite,
  canApprove,
  bomPolicy,
  bomNotNeeded,
  everApproved,
  canSetPolicy,
  setNotNeededAction,
  generateAction,
  startCustomAction,
  approveAction,
  unapproveAction,
  submitAction,
  withdrawAction,
  sendBackAction,
  addManualAction,
  removeLineAction,
}: {
  projectId: string;
  bom: Bom;
  lines: BomLine[];
  /** Only for an approver looking at a BOM that was approved before: what changed since then. */
  review: BomReview | null;
  components: Component[];
  canWrite: boolean;
  /** Admin / Team Lead. A Factory Admin edits and submits but can't approve. */
  canApprove: boolean;
  /** 'required' = new project, locked until the BOM is approved once; 'legacy' = created before that rule. */
  bomPolicy: "required" | "legacy";
  /** "No BOM needed" ticked: POs, blocking and consumption work without a BOM. */
  bomNotNeeded: boolean;
  everApproved: boolean;
  /** Full Admin: sees and may tick or untick "No BOM needed" (hidden from everyone else). */
  canSetPolicy: boolean;
  setNotNeededAction: Act;
  generateAction: Act;
  startCustomAction: Act;
  approveAction: Act;
  unapproveAction: Act;
  submitAction: Act;
  withdrawAction: Act;
  sendBackAction: Act;
  addManualAction: Act;
  removeLineAction: Act;
}) {
  const router = useRouter();
  const [msg, setMsg] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const approved = bom?.status === "approved";
  const pending = bom?.status === "pending_approval";
  const draft = bom?.status === "draft";
  const [sendingBack, setSendingBack] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const onDate = (d: string | null) => (d ? ` on ${new Date(d).toLocaleDateString("en-IN")}` : "");
  const componentItems = React.useMemo(() => components.map((c) => ({ value: c.id, label: `${c.component_no} — ${c.name}` })), [components]);

  const [showSummary, setShowSummary] = React.useState(false);
  const [changesOnly, setChangesOnly] = React.useState(false);
  const changeOf = React.useMemo(() => new Map((review?.changes ?? []).map((c) => [c.component_id, c])), [review]);
  const lineCount = React.useMemo(() => {
    const m = new Map<string | null, number>();
    for (const l of lines) m.set(l.component_id, (m.get(l.component_id) ?? 0) + 1);
    return m;
  }, [lines]);
  const count = (kind: BomChange["kind"]) => (review?.changes ?? []).filter((c) => c.kind === kind).length;
  // Changed lines first, so the approver doesn't have to hunt for them.
  const shownLines = React.useMemo(() => {
    if (!review) return lines;
    const change = (l: BomLine) => (l.component_id ? changeOf.get(l.component_id) : undefined);
    const rank = (l: BomLine) => { const c = change(l); return c ? KIND_ORDER[c.kind] : 3; };
    return lines
      .filter((l) => !changesOnly || change(l))
      .sort((a, b) => rank(a) - rank(b) || (rank(a) < 3 ? a.component_label.localeCompare(b.component_label) : 0));
  }, [lines, review, changeOf, changesOnly]);
  const deletedRows = (review?.changes ?? []).filter((c) => c.kind === "deleted");

  const isChanged = (l: BomLine) => !!l.component_id && changeOf.has(l.component_id);
  const deletedRow = (c: BomChange) => (
    <TableRow key={`deleted-${c.component_id}`} className="bg-red-50 text-red-700 hover:bg-red-100/70">
      <TableCell className="font-medium">
        <span className="line-through">{c.component_label}</span>
        <Badge variant="destructive" className="ml-2">{KIND_LABEL.deleted}</Badge>
      </TableCell>
      <TableCell><QtyChange change={c} /></TableCell>
      <TableCell>—</TableCell>
      <TableCell>—</TableCell>
    </TableRow>
  );

  const totalQty = lines.reduce((s, l) => s + Number(l.required_qty || 0), 0);

  async function run(action: Act, extra: Record<string, string>, confirmMsg?: string) {
    if (confirmMsg && !confirm(confirmMsg)) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    const fd = new FormData();
    fd.set("project_id", projectId);
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    const res = await action(fd);
    setBusy(false);
    if (res?.error) setErr(res.error);
    else {
      if (res?.message) setMsg(res.message);
      router.refresh();
    }
  }

  async function onAddManual(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const fd = new FormData(e.currentTarget);
    fd.set("project_id", projectId);
    fd.set("bom_id", bom!.id);
    const res = await addManualAction(fd);
    setBusy(false);
    if (res?.error) setErr(res.error);
    else {
      e.currentTarget.reset();
      router.refresh();
    }
  }

  const locked = bomPolicy === "required" && !everApproved && !bomNotNeeded;

  return (
    <div className="space-y-4">
      {canSetPolicy && (
        <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 rounded border-input"
            checked={bomNotNeeded}
            disabled={busy}
            onChange={(e) =>
              run(
                setNotNeededAction,
                { not_needed: String(e.target.checked) },
                e.target.checked
                  ? "Mark this project as not needing a BOM? POs, blocking and consumption will work without one."
                  : bomPolicy === "required" && !everApproved
                    ? "Untick? This project will need an approved BOM again before any PO, blocking or consumption."
                    : undefined,
              )
            }
          />
          <span className="font-medium">No BOM needed</span>
          <span className="text-muted-foreground">— for consumables, fixed assets and other internal projects</span>
        </label>
      )}

      {bomNotNeeded ? null : locked ? (
        <p className="flex items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <Lock className="size-4 shrink-0" />
          This project needs an approved BOM before any PO can be raised, stock blocked or consumed for it.
        </p>
      ) : bomPolicy === "legacy" && !bom ? (
        <p className="flex items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <AlertTriangle className="size-4 shrink-0" />
          This project has no BOM. Add one so orders, blocking and consumption can be checked against it.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        {bom ? (
          approved ? (
            <Badge variant="success">Approved</Badge>
          ) : pending ? (
            <Badge variant="warning">Waiting for approval</Badge>
          ) : (
            <Badge variant="secondary">Draft</Badge>
          )
        ) : (
          <Badge variant="secondary">Not generated</Badge>
        )}
        <span className="text-sm text-muted-foreground">
          {lines.length} line(s) · {formatNumber(totalQty)} total qty
        </span>

        {canWrite && (
          <div className="ml-auto flex flex-wrap gap-2">
            {!pending && (
              <Button
                variant="outline"
                loading={busy}
                onClick={() =>
                  run(generateAction, {}, bom ? `Regenerate BOM from templates? Template lines are rebuilt (manual lines kept)${approved ? "; the approved BOM goes back to draft and needs approving again" : ""}.` : undefined)
                }
              >
                <Cog className="size-4" /> {bom ? "Regenerate" : "Generate BOM"}
              </Button>
            )}
            {!bom && (
              <Button variant="outline" loading={busy} onClick={() => run(startCustomAction, {})}>
                <Plus className="size-4" /> Build Custom BOM
              </Button>
            )}
            {draft && !canApprove && (
              <Button loading={busy} disabled={lines.length === 0} onClick={() => run(submitAction, { bom_id: bom!.id })}>
                <Send className="size-4" /> Submit for approval
              </Button>
            )}
            {pending && !canApprove && (
              <Button variant="outline" loading={busy} onClick={() => run(withdrawAction, { bom_id: bom!.id }, "Withdraw this BOM from approval so you can change it?")}>
                <Undo2 className="size-4" /> Withdraw
              </Button>
            )}
            {pending && canApprove && (
              <Button variant="outline" loading={busy} onClick={() => { setReason(""); setSendingBack((v) => !v); }}>
                <Undo2 className="size-4" /> Send back
              </Button>
            )}
            {(draft || pending) && canApprove && (
              <Button loading={busy} disabled={lines.length === 0} onClick={() => run(approveAction, { bom_id: bom!.id })}>
                <Check className="size-4" /> Approve
              </Button>
            )}
            {approved && (
              canApprove ? (
                <Button variant="outline" loading={busy} onClick={() => run(unapproveAction, { bom_id: bom!.id })}>
                  <Unlock className="size-4" /> Unapprove
                </Button>
              ) : (
                <Button
                  variant="outline"
                  loading={busy}
                  onClick={() => run(unapproveAction, { bom_id: bom!.id }, "Edit this BOM? It goes back to draft and must be submitted and approved again.")}
                >
                  <Pencil className="size-4" /> Edit BOM
                </Button>
              )
            )}
          </div>
        )}
      </div>

      {sendingBack && pending && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(sendBackAction, { bom_id: bom!.id, reason }).then(() => setSendingBack(false));
          }}
          className="flex flex-wrap items-end gap-2 rounded-lg border border-border bg-muted/30 p-3"
        >
          <div className="min-w-[240px] flex-1">
            <label className="mb-1 block text-xs font-medium text-muted-foreground">What needs changing?</label>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. qty of YAHAMR005 should be 4" required autoFocus />
          </div>
          <Button type="submit" variant="secondary" loading={busy}>Send back</Button>
          <Button type="button" variant="ghost" onClick={() => setSendingBack(false)}>Cancel</Button>
        </form>
      )}

      {pending && (
        <p className="flex items-center gap-1.5 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <Clock className="size-4 shrink-0" />
          Submitted for approval{bom!.submitted_by_name ? ` by ${bom!.submitted_by_name}` : ""}{onDate(bom!.submitted_at)}.
          {canApprove ? " Review the lines below, then approve or send it back." : " An Admin needs to approve it. Withdraw to make changes."}
        </p>
      )}
      {review && (
        <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <p className="min-w-[220px] flex-1 text-sm">
              Compared with the version{review.approved_by_name ? ` ${review.approved_by_name}` : ""} approved{onDate(review.approved_at)}:{" "}
              <span className="font-medium">
                {review.changes.length === 0
                  ? "no components or quantities changed"
                  : `${count("new")} new · ${count("deleted")} deleted · ${count("changed")} changed · ${review.unchanged} unchanged`}
              </span>
            </p>
            {review.changes.length > 0 && (
              <>
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 rounded border-input"
                    checked={changesOnly}
                    onChange={(e) => setChangesOnly(e.target.checked)}
                  />
                  Show changes only
                </label>
                <Button variant="outline" size="sm" aria-expanded={showSummary} onClick={() => setShowSummary((v) => !v)}>
                  <ListChecks className="size-4" /> {showSummary ? "Hide summary" : "Show summary"}
                </Button>
              </>
            )}
          </div>
          {showSummary && (
            <div className="grid gap-3 lg:grid-cols-3">
              {(["new", "changed", "deleted"] as const).map((kind) => (
                <div key={kind} className="rounded-md border border-border bg-background p-3">
                  <Badge variant={KIND_BADGE[kind]}>{KIND_LABEL[kind]} ({count(kind)})</Badge>
                  <ul className="mt-2 divide-y divide-border text-sm">
                    {review.changes.filter((c) => c.kind === kind).map((c) => (
                      <li key={c.component_id} className="flex items-start justify-between gap-3 py-1.5">
                        <span className={cn("min-w-0 break-words", kind === "deleted" && "text-red-700 line-through")}>{c.component_label}</span>
                        <span className="shrink-0"><QtyChange change={c} /></span>
                      </li>
                    ))}
                    {count(kind) === 0 && <li className="py-1.5 text-muted-foreground">None</li>}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {draft && bom!.review_note && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          <span className="font-medium">Sent back:</span> {bom!.review_note}
        </p>
      )}

      {msg && <p className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-800">{msg}</p>}
      {err && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}

      {bom && (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Component</TableHead>
                <TableHead>Required Qty</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Note</TableHead>
                {canWrite && draft && <TableHead className="w-12" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.length === 0 && deletedRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-6 text-center text-muted-foreground">
                    No lines yet — click Generate BOM or add lines manually below.
                  </TableCell>
                </TableRow>
              ) : (
                <>
                {[...shownLines.filter(isChanged), ...deletedRows, ...shownLines.filter((l) => !isChanged(l))].map((row) => {
                  if ("kind" in row) return deletedRow(row);
                  const l = row;
                  const change = l.component_id ? changeOf.get(l.component_id) : undefined;
                  const onLines = lineCount.get(l.component_id) ?? 1;
                  return (
                  <TableRow
                    key={l.id}
                    className={cn(
                      change?.kind === "new" && "bg-green-50 hover:bg-green-100/70",
                      change?.kind === "changed" && "bg-amber-50/60 hover:bg-amber-50",
                    )}
                  >
                    <TableCell className={cn("font-medium", change?.kind === "new" && "text-green-800")}>
                      {l.component_label}
                      {change?.kind === "new" && <Badge variant="success" className="ml-2">{KIND_LABEL.new}</Badge>}
                    </TableCell>
                    <TableCell>
                      {change?.kind === "changed" && onLines === 1 ? (
                        <QtyChange change={change} />
                      ) : (
                        <>
                          <span className={cn(change?.kind === "new" && "font-semibold text-green-700")}>{formatNumber(l.required_qty)}</span>
                          {change?.kind === "changed" && (
                            // On several lines: the change is in the component's total, not in one line.
                            <span className="mt-0.5 block text-xs text-muted-foreground">
                              Total of {onLines} lines: <QtyChange change={change} />
                            </span>
                          )}
                        </>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={l.source === "manual" ? "warning" : "secondary"}>{l.source}</Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{l.note ?? "—"}</TableCell>
                    {canWrite && draft && (
                      <TableCell>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="text-destructive"
                          aria-label="Remove line"
                          onClick={() => run(removeLineAction, { id: l.id })}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                  );
                })}
                </>
              )}
            </TableBody>
          </Table>

          {canWrite && draft && (
            <form onSubmit={onAddManual} className="flex flex-wrap items-end gap-2 rounded-lg border border-border bg-muted/30 p-3">
              <div className="flex-1 min-w-[220px]">
                <label className="mb-1 block text-xs font-medium text-muted-foreground">Add manual line — component</label>
                <Combobox items={componentItems} defaultValue="" name="component_id" placeholder="— component —" required />
              </div>
              <div className="w-24">
                <label className="mb-1 block text-xs font-medium text-muted-foreground">Qty</label>
                <Input name="required_qty" type="number" step="any" defaultValue="1" />
              </div>
              <div className="flex-1 min-w-[140px]">
                <label className="mb-1 block text-xs font-medium text-muted-foreground">Note</label>
                <Input name="note" placeholder="optional" />
              </div>
              <Button type="submit" variant="secondary" loading={busy}>
                <Plus className="size-4" /> Add
              </Button>
            </form>
          )}

          {approved && (
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <Lock className="size-4" /> BOM approved{bom.approved_by_name ? ` by ${bom.approved_by_name}` : ""}{onDate(bom.approved_at)}. {canApprove ? "Unapprove to edit." : "Edit BOM to change it — it will need approving again."}
            </p>
          )}
        </>
      )}
    </div>
  );
}
