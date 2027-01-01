"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, ListChecks } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn, formatDate, formatINR, formatNumber } from "@/lib/utils";
import type { PoFieldChange, PoLineChange, PoRevisionReview } from "@/lib/po-diff";

export const CHANGE_KIND_ORDER = { new: 0, changed: 1, removed: 2 } as const;
export const CHANGE_KIND_LABEL = { new: "New line", changed: "Changed", removed: "Removed" } as const;
export const CHANGE_KIND_BADGE = { new: "success", changed: "warning", removed: "destructive" } as const;

const FIELD_LABEL: Record<PoFieldChange["field"], string> = {
  component: "Component",
  project: "Project",
  qty: "Qty",
  rate: "Rate",
  amount: "Amount",
  expected: "Expected",
};

function fmt(c: PoFieldChange, v: number | string | null): string {
  if (v == null || v === "") return "—";
  if (c.field === "rate" || c.field === "amount") return formatINR(Number(v));
  if (c.field === "qty") return formatNumber(Number(v));
  if (c.field === "expected") return formatDate(String(v));
  return String(v);
}

/** Old value struck through in red, the new one next to it, and for numbers the difference. */
export function FieldChangeValue({ change, inline = true }: { change: PoFieldChange; inline?: boolean }) {
  const numeric = change.field === "qty" || change.field === "rate" || change.field === "amount";
  const oldN = numeric ? Number(change.old ?? 0) : 0;
  const newN = numeric ? Number(change.new ?? 0) : 0;
  const up = newN > oldN;
  const Arrow = up ? ArrowUp : ArrowDown;
  const diff = Math.abs(newN - oldN);
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-x-2", inline ? "whitespace-nowrap" : "")}>
      <span className="text-red-600 line-through">{fmt(change, change.old)}</span>
      <span className="font-semibold">{fmt(change, change.new)}</span>
      {numeric && change.old != null && change.new != null && diff > 0 && (
        <span className="inline-flex items-center text-xs text-muted-foreground" title={up ? "Increased" : "Decreased"}>
          <Arrow className="size-3" aria-label={up ? "up" : "down"} />
          {change.field === "qty" ? formatNumber(diff) : formatINR(diff)}
        </span>
      )}
    </span>
  );
}

function LineChangeSummary({ c }: { c: PoLineChange }) {
  if (c.kind !== "changed") return null;
  return (
    <ul className="mt-0.5 space-y-0.5 text-xs">
      {c.fields.map((f) => (
        <li key={f.field}>
          <span className="text-muted-foreground">{FIELD_LABEL[f.field]}: </span>
          <FieldChangeValue change={f} inline={false} />
        </li>
      ))}
    </ul>
  );
}

/**
 * The box above a revision's lines while it waits to be signed: what changed
 * from the version it replaces, the PO details that changed, a "changes only"
 * toggle for the line table, and an optional three-column summary.
 */
export function PoRevisionChanges({
  review,
  basePath,
  changesOnly,
  onChangesOnly,
}: {
  review: PoRevisionReview;
  basePath: string;
  changesOnly: boolean;
  onChangesOnly: (v: boolean) => void;
}) {
  const [showSummary, setShowSummary] = React.useState(false);
  const count = (kind: PoLineChange["kind"]) => review.lineChanges.filter((c) => c.kind === kind).length;
  const nothing = review.lineChanges.length === 0 && review.headerChanges.length === 0;
  const short = review.headerChanges.filter((h) => !h.long);
  const long = review.headerChanges.filter((h) => h.long);

  return (
    <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="min-w-[220px] flex-1 text-sm">
          Compared with{" "}
          <Link href={`${basePath}/${review.previous_id}`} className="font-medium text-primary hover:underline">{review.previous_po_no}</Link>
          {review.approved_by_name ? `, approved by ${review.approved_by_name}` : ""}
          {review.approved_at ? ` on ${formatDate(review.approved_at)}` : ""}:{" "}
          <span className="font-medium">
            {nothing
              ? "nothing changed"
              : `${count("new")} new · ${count("removed")} removed · ${count("changed")} changed · ${review.unchanged} unchanged line${review.unchanged === 1 ? "" : "s"}` +
                (review.headerChanges.length ? ` · ${review.headerChanges.length} PO detail${review.headerChanges.length === 1 ? "" : "s"} changed` : "")}
          </span>
        </p>
        {review.lineChanges.length > 0 && (
          <>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 rounded border-input"
                checked={changesOnly}
                onChange={(e) => onChangesOnly(e.target.checked)}
              />
              Show changes only
            </label>
            <Button variant="outline" size="sm" aria-expanded={showSummary} onClick={() => setShowSummary((v) => !v)}>
              <ListChecks className="size-4" /> {showSummary ? "Hide summary" : "Show summary"}
            </Button>
          </>
        )}
      </div>

      {review.headerChanges.length > 0 && (
        <div className="space-y-2 rounded-md border border-border bg-background p-3 text-sm">
          <p className="font-medium">PO details changed</p>
          {short.length > 0 && (
            <ul className="space-y-1">
              {short.map((h) => (
                <li key={h.label} className="flex flex-wrap gap-x-2">
                  <span className="text-muted-foreground">{h.label}:</span>
                  <span className="text-red-600 line-through">{h.old}</span>
                  <span aria-hidden>→</span>
                  <span className="font-semibold">{h.new}</span>
                </li>
              ))}
            </ul>
          )}
          {long.map((h) => (
            <div key={h.label} className="space-y-1">
              <p className="text-muted-foreground">{h.label}:</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="rounded border border-red-200 bg-red-50 p-2">
                  <p className="mb-1 text-xs font-medium text-red-700">Before</p>
                  <p className="whitespace-pre-wrap break-words text-red-800">{h.old}</p>
                </div>
                <div className="rounded border border-green-200 bg-green-50 p-2">
                  <p className="mb-1 text-xs font-medium text-green-700">Now</p>
                  <p className="whitespace-pre-wrap break-words text-green-900">{h.new}</p>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {showSummary && (
        <div className="grid gap-3 lg:grid-cols-3">
          {(["new", "changed", "removed"] as const).map((kind) => (
            <div key={kind} className="rounded-md border border-border bg-background p-3">
              <Badge variant={CHANGE_KIND_BADGE[kind]}>{CHANGE_KIND_LABEL[kind]} ({count(kind)})</Badge>
              <ul className="mt-2 divide-y divide-border text-sm">
                {review.lineChanges.filter((c) => c.kind === kind).map((c) => (
                  <li key={c.line_id} className="py-1.5">
                    <span className={cn("break-words", kind === "removed" && "text-red-700 line-through")}>{c.component_label}</span>
                    <LineChangeSummary c={c} />
                  </li>
                ))}
                {count(kind) === 0 && <li className="py-1.5 text-muted-foreground">None</li>}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
