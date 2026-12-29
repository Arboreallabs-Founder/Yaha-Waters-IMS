"use client";

import * as React from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { formatNumber } from "@/lib/utils";

export type BomVarianceRow = {
  project_id: string;
  project_label: string;
  component_label: string;
  required: number;
  ordered: number;
  received: number;
  /** Used in the project plus what is still in stock for it. */
  wip_stock: number;
  still_to_order: number;
  receive_gap: number;
};

export function BomVarianceTable({ rows }: { rows: BomVarianceRow[] }) {
  const [projectId, setProjectId] = React.useState("");

  // Only projects that have something to show, with how many lines each has.
  const items = React.useMemo(() => {
    const byProject = new Map<string, { label: string; n: number }>();
    for (const r of rows) {
      const p = byProject.get(r.project_id) ?? { label: r.project_label, n: 0 };
      p.n++;
      byProject.set(r.project_id, p);
    }
    return [...byProject]
      .map(([value, p]) => ({ value, label: `${p.label} (${p.n})` }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [rows]);

  // A project whose last line got fixed drops off the list — go back to all.
  const active = items.some((i) => i.value === projectId) ? projectId : "";
  const shown = active ? rows.filter((r) => r.project_id === active) : rows;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Combobox
          items={items}
          value={active}
          onChange={setProjectId}
          placeholder="All projects — type to filter"
          className="w-full sm:w-96"
        />
        {active && (
          <Button variant="ghost" size="sm" onClick={() => setProjectId("")}>
            <X className="size-4" /> Show all
          </Button>
        )}
        <p className="text-sm text-muted-foreground">{shown.length} of {rows.length}</p>
      </div>
      <Table>
        <TableHeader><TableRow>
          <TableHead>Project</TableHead><TableHead>Component</TableHead><TableHead>Required</TableHead>
          <TableHead>Ordered</TableHead><TableHead>Received</TableHead><TableHead>WIP / stock</TableHead>
          <TableHead>Still to order</TableHead><TableHead>Receive gap</TableHead>
        </TableRow></TableHeader>
        <TableBody>
          {shown.map((r, i) => (
            <TableRow key={i}>
              <TableCell><Link href={`/projects/${r.project_id}`} className="text-primary hover:underline">{r.project_label}</Link></TableCell>
              <TableCell className="font-medium">{r.component_label}</TableCell>
              <TableCell>{formatNumber(r.required)}</TableCell>
              <TableCell>{formatNumber(r.ordered)}</TableCell>
              <TableCell>{formatNumber(r.received)}</TableCell>
              <TableCell className="text-muted-foreground">{formatNumber(r.wip_stock)}</TableCell>
              <TableCell>{r.still_to_order > 0 ? <Badge variant="warning">{formatNumber(r.still_to_order)}</Badge> : "—"}</TableCell>
              <TableCell>{r.receive_gap > 0 ? <Badge variant="secondary">{formatNumber(r.receive_gap)}</Badge> : "—"}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
