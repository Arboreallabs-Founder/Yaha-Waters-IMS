"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus, Pencil, Trash2, Search, ArrowRight, PauseCircle, FileSpreadsheet } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Combobox } from "@/components/ui/combobox";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import {
  Table, TableHeader, TableBody, TableRow, TableHead, TableCell,
} from "@/components/ui/table";
import { formatINR, formatDate } from "@/lib/utils";
import { cn } from "@/lib/utils";
import type { ActionResult } from "@/lib/server/crud";
import { downloadSheet } from "@/lib/xlsx-format";
import { MIN_BUDGETED_COST, PROJECT_COMPANIES, isMissingPoNo, projectDetailsError } from "@/lib/project-rules";

const PHASE_NAME: Record<string, string> = {
  planning: "Planning",
  doc_approval: "Doc approval",
  procurement: "Procurement",
  production: "Production",
  dispatched: "Dispatched",
  closed: "Closed",
  on_hold: "On hold",
};

/** Every project (not just the search matches) as an Excel sheet. */
async function downloadProjectsExcel(projects: Project[], finance: boolean) {
  const headers = [
    "Sr. No.", "Project / Order No.", "Project Name", "Customer", "Customer PO No.", "Phase",
    "Order Date", "Delivery Date", ...(finance ? ["Budgeted Cost (₹)"] : []), "Created",
  ];
  const aoa: (string | number | null)[][] = [headers];
  projects.forEach((p, i) => {
    aoa.push([
      i + 1,
      p.project_no,
      p.project_name ?? "—",
      p.customer_name ?? "—",
      p.customer_po_number ?? "—",
      PHASE_NAME[p.status] ?? p.status,
      p.order_date ? formatDate(p.order_date) : "—",
      p.delivery_date ? formatDate(p.delivery_date) : "—",
      ...(finance ? [p.customer_po_value ?? null] : []),
      p.created_at ? formatDate(p.created_at) : "—",
    ]);
  });
  const today = new Date().toISOString().slice(0, 10);
  await downloadSheet({
    aoa,
    filename: `Projects-${today}.xlsx`,
    sheetName: "Projects",
    colWidths: [7, 40, 40, 40, 24, 14, 14, 14, ...(finance ? [18] : []), 14],
    numberFormats: finance ? { 0: "0", 8: "#,##0" } : { 0: "0" },
  });
}

// ---------------------------------------------------------------------------
// Phase configuration
// ---------------------------------------------------------------------------

const PHASES = [
  "planning",
  "doc_approval",
  "procurement",
  "production",
  "dispatched",
  "closed",
] as const;
type Phase = (typeof PHASES)[number];

const PHASE_SHORT: Record<string, string> = {
  planning:    "Plan",
  doc_approval:"Docs",
  procurement: "Procure",
  production:  "Build",
  dispatched:  "Ship",
  closed:      "Done",
};

const PHASE_ACTION: Record<string, { label: string; href: (id: string) => string }> = {
  planning:    { label: "Open Project",    href: (id) => `/projects/${id}` },
  doc_approval:{ label: "Review BOM",      href: (id) => `/projects/${id}` },
  procurement: { label: "View Shortfall",  href: (id) => `/projects/${id}` },
  production:  { label: "Open Project",    href: (id) => `/projects/${id}` },
  dispatched:  { label: "Finished Goods",  href: (_)  => `/finished-goods` },
  closed:      { label: "View Project",    href: (id) => `/projects/${id}` },
  on_hold:     { label: "View Project",    href: (id) => `/projects/${id}` },
};

const ALL_STATUSES = [...PHASES, "on_hold"] as const;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type Project = {
  id: string;
  project_no: string;
  project_name: string | null;
  /** null = created before automatic numbers. */
  company: string | null;
  is_internal: boolean;
  customer_id: string | null;
  customer_name: string | null;
  status: string;
  order_date: string | null;
  delivery_date: string | null;
  customer_po_number: string | null;
  customer_po_value: number | null;
  created_at?: string | null;
};

type Customer = { id: string; name: string };

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function ProjectsList({
  projects,
  customers,
  canWrite,
  canSeeFinancials,
  canDownload = false,
  canMarkInternal,
  upsertAction,
  deleteAction,
}: {
  projects: Project[];
  customers: Customer[];
  canWrite: boolean;
  canSeeFinancials: boolean;
  canDownload?: boolean;
  /** Full Admin: may mark a project as internal (no customer PO no. or dates needed). */
  canMarkInternal: boolean;
  upsertAction: (fd: FormData) => Promise<ActionResult>;
  deleteAction: (fd: FormData) => Promise<ActionResult>;
}) {
  const [exporting, setExporting] = React.useState(false);
  const router = useRouter();
  const [query, setQuery] = React.useState("");
  const [creating, setCreating] = React.useState(false);
  const [editing, setEditing] = React.useState<Project | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);

  const filtered = projects.filter((p) => {
    if (!query) return true;
    const q = query.toLowerCase();
    return (
      p.project_no.toLowerCase().includes(q) ||
      (p.project_name ?? "").toLowerCase().includes(q) ||
      (p.customer_name ?? "").toLowerCase().includes(q) ||
      (p.customer_po_number ?? "").toLowerCase().includes(q)
    );
  });

  function close() { setCreating(false); setEditing(null); setError(null); }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const text = (name: string) => String(fd.get(name) ?? "").trim() || null;
    const problem = projectDetailsError({
      isNew: !editing,
      company: editing ? editing.company : text("company"),
      project_name: text("project_name"),
      customer_po_number: text("customer_po_number"),
      order_date: text("order_date"),
      delivery_date: text("delivery_date"),
      budgeted_cost: text("customer_po_value"),
      is_internal: canMarkInternal ? fd.get("is_internal") === "on" : !!editing?.is_internal,
    });
    if (problem) { setError(problem); return; }
    setPending(true);
    setError(null);
    try {
      const res = await upsertAction(fd);
      if (res?.error) { setError(res.error); return; }
    } catch {
      setError("Couldn't save. Check your internet connection, then look in the list before trying again.");
      return;
    } finally {
      setPending(false);
    }
    close();
    router.refresh();
  }

  async function onDelete(p: Project) {
    if (!confirm(`Delete project ${p.project_no}? This cannot be undone.`)) return;
    const fd = new FormData();
    fd.set("id", p.id);
    const res = await deleteAction(fd);
    if (res?.error) { alert(res.error); return; }
    router.refresh();
  }

  return (
    <div>
      {/* Toolbar */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            placeholder="Search projects, customers or PO no.…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-8"
          />
        </div>
        <p className="text-sm text-muted-foreground">{filtered.length} of {projects.length}</p>
        {canDownload && (
          <Button
            variant="outline"
            loading={exporting}
            disabled={projects.length === 0}
            onClick={async () => {
              setExporting(true);
              try { await downloadProjectsExcel(projects, canSeeFinancials); } finally { setExporting(false); }
            }}
          >
            <FileSpreadsheet className="size-4" /> Download Excel
          </Button>
        )}
        {canWrite && (
          <Button onClick={() => { setError(null); setCreating(true); }}>
            <Plus className="size-4" /> New project
          </Button>
        )}
      </div>

      {/* Table */}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Project</TableHead>
            <TableHead>Customer</TableHead>
            <TableHead>Customer PO No.</TableHead>
            <TableHead>Phase</TableHead>
            <TableHead>Delivery</TableHead>
            {canSeeFinancials && <TableHead>Budgeted Cost</TableHead>}
            <TableHead className="w-36 text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {filtered.length === 0 ? (
            <TableRow>
              <TableCell colSpan={canSeeFinancials ? 7 : 6} className="py-10 text-center text-muted-foreground">
                No projects yet.
              </TableCell>
            </TableRow>
          ) : (
            filtered.map((p) => {
              const action = PHASE_ACTION[p.status] ?? PHASE_ACTION.planning;
              return (
                <TableRow key={p.id}>
                  <TableCell className="font-semibold">
                    {p.project_no}
                    {p.is_internal && <Badge variant="secondary" className="ml-2">Internal</Badge>}
                    {p.project_name && <span className="block text-sm font-normal text-muted-foreground">{p.project_name}</span>}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{p.customer_name ?? "—"}</TableCell>
                  <TableCell className="text-muted-foreground">{p.customer_po_number ?? "—"}</TableCell>
                  <TableCell>
                    <PhaseCell status={p.status} />
                  </TableCell>
                  <TableCell className="text-muted-foreground">{formatDate(p.delivery_date)}</TableCell>
                  {canSeeFinancials && (
                    <TableCell className="text-muted-foreground">{formatINR(p.customer_po_value)}</TableCell>
                  )}
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Link
                        href={action.href(p.id)}
                        className={buttonVariants({ variant: "outline", size: "sm" })}
                      >
                        {action.label} <ArrowRight className="ml-1 size-3" />
                      </Link>
                      {canWrite && (
                        <>
                          <Button
                            variant="ghost" size="icon"
                            onClick={() => { setError(null); setEditing(p); }}
                            aria-label="Edit"
                          >
                            <Pencil className="size-4" />
                          </Button>
                          <Button
                            variant="ghost" size="icon"
                            className="text-destructive hover:text-destructive"
                            onClick={() => onDelete(p)}
                            aria-label="Delete"
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })
          )}
        </TableBody>
      </Table>

      {/* Add / Edit dialog */}
      <Dialog
        open={creating || editing !== null}
        onClose={close}
        title={editing ? `Edit ${editing.project_no}` : "New project"}
      >
        <ProjectForm
          initial={editing}
          customers={customers}
          canSeeFinancials={canSeeFinancials}
          canMarkInternal={canMarkInternal}
          error={error}
          pending={pending}
          onSubmit={onSubmit}
          onCancel={close}
        />
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Phase stepper cell
// ---------------------------------------------------------------------------

function PhaseCell({ status }: { status: string }) {
  if (status === "on_hold") {
    return (
      <div className="flex items-center gap-2">
        <PauseCircle className="size-4 text-amber-500" />
        <span className="text-sm font-medium text-amber-600">On Hold</span>
      </div>
    );
  }

  const currentIdx = PHASES.indexOf(status as Phase);

  return (
    <div className="space-y-1.5">
      {/* Dot + line stepper */}
      <div className="flex items-center">
        {PHASES.map((phase, i) => {
          const done = i < currentIdx;
          const active = i === currentIdx;
          return (
            <React.Fragment key={phase}>
              {i > 0 && (
                <div
                  className={cn(
                    "h-0.5 flex-1",
                    done ? "bg-primary" : "bg-slate-200",
                  )}
                />
              )}
              <div
                title={PHASE_SHORT[phase]}
                className={cn(
                  "size-2.5 shrink-0 rounded-full transition-colors",
                  done  && "bg-primary",
                  active && "bg-primary ring-2 ring-primary/30 ring-offset-1",
                  !done && !active && "bg-slate-200",
                )}
              />
            </React.Fragment>
          );
        })}
      </div>
      {/* Current phase label */}
      <p className="text-xs font-medium text-primary">
        {PHASE_SHORT[status] ?? status}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Add / Edit form
// ---------------------------------------------------------------------------

function ProjectForm({
  initial,
  customers,
  canSeeFinancials,
  canMarkInternal,
  error,
  pending,
  onSubmit,
  onCancel,
}: {
  initial: Project | null;
  customers: Customer[];
  canSeeFinancials: boolean;
  canMarkInternal: boolean;
  error: string | null;
  pending: boolean;
  onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}) {
  const customerItems = React.useMemo(() => customers.map((c) => ({ value: c.id, label: c.name })), [customers]);
  const [company, setCompany] = React.useState("");
  const [internal, setInternal] = React.useState(!!initial?.is_internal);
  const [orderDate, setOrderDate] = React.useState(initial?.order_date ?? "");
  const [deliveryDate, setDeliveryDate] = React.useState(initial?.delivery_date ?? "");
  const [budget, setBudget] = React.useState(String(initial?.customer_po_value ?? ""));
  const datesWrong = !!orderDate && !!deliveryDate && deliveryDate < orderDate;
  const budgetTooSmall = !internal && budget !== "" && Number(budget) < MIN_BUDGETED_COST;
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {initial && <input type="hidden" name="id" value={initial.id} />}

      <div className="grid grid-cols-2 gap-4">
        {!initial && (
          <Field label="Company" required>
            <Select name="company" required value={company} onChange={(e) => setCompany(e.target.value)}>
              <option value="">— choose —</option>
              {PROJECT_COMPANIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Project No." className={initial ? "col-span-2" : undefined}>
          <p className="flex min-h-9 items-center rounded-md bg-muted px-3 py-1 text-sm text-muted-foreground">
            {initial ? initial.project_no : company ? `${company}/${new Date().getFullYear()}/… given on saving` : "Given on saving"}
          </p>
        </Field>

        <Field label="Project Name" required={!initial || !!initial.company} className="col-span-2">
          <Input
            name="project_name"
            required={!initial || !!initial.company}
            defaultValue={initial?.project_name ?? ""}
            placeholder={initial && !initial.company ? "optional" : "e.g. VTL PH2 TAG1 - TRITON 60000"}
          />
        </Field>

        {canMarkInternal ? (
          <label className="col-span-2 flex w-fit cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" name="is_internal" className="size-4 rounded border-input" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
            <span className="font-medium">Internal project</span>
            <span className="text-muted-foreground">— no customer PO no. or dates needed</span>
          </label>
        ) : internal ? (
          <p className="col-span-2 text-sm text-muted-foreground">Internal project — no customer PO no. or dates needed.</p>
        ) : null}

        <Field label="Customer" className="col-span-2">
          <Combobox items={customerItems} defaultValue={initial?.customer_id ?? ""} name="customer_id" placeholder="— none —" />
        </Field>

        {initial && (
          <Field label="Status">
            <Select name="status" defaultValue={initial.status}>
              {ALL_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
        )}

        <Field label="Customer PO No." required={!internal}>
          <Input
            name="customer_po_number"
            required={!internal}
            // An old "NA" or "00" is cleared so the real number gets typed in.
            defaultValue={!internal && isMissingPoNo(initial?.customer_po_number) ? "" : initial?.customer_po_number ?? ""}
          />
        </Field>

        {canSeeFinancials && (
          <Field label="Budgeted Company Cost (₹)">
            <Input name="customer_po_value" type="number" step="any" min={internal ? undefined : MIN_BUDGETED_COST} value={budget} onChange={(e) => setBudget(e.target.value)} />
            {budgetTooSmall && <p className="text-xs text-red-700">Must be at least 4 digits (₹1,000 or more).</p>}
          </Field>
        )}

        <Field label="Order date" required={!internal}>
          <Input name="order_date" type="date" required={!internal} value={orderDate} onChange={(e) => setOrderDate(e.target.value)} />
        </Field>

        <Field label="Delivery date" required={!internal}>
          <Input name="delivery_date" type="date" required={!internal} min={orderDate || undefined} value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} />
          {datesWrong && <p className="text-xs text-red-700">Can&apos;t be before the order date.</p>}
        </Field>
      </div>

      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      <div className="flex justify-end gap-2 pt-2">
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={pending}>Save</Button>
      </div>
    </form>
  );
}

function Field({
  label,
  required,
  className,
  children,
}: {
  label: string;
  required?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`space-y-1.5 ${className ?? ""}`}>
      <Label>
        {label}
        {required && <span className="text-destructive"> *</span>}
      </Label>
      {children}
    </div>
  );
}
