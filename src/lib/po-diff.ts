// What a PO revision changed from the version it replaces.
// Pure logic, the PO counterpart of bom-diff.ts. A revision's lines are copies
// of the previous version's: since 0126 each copy records the line it came
// from (revised_from_line_id); older revisions are paired by component and
// project instead, in the order the lines were created.

export type PoDiffLine = {
  id: string;
  revised_from_line_id?: string | null;
  component_id: string | null;
  component_label: string;
  project_id: string | null;
  project_label: string;
  qty_ordered: number;
  /** Null for roles that can't see prices — they are then never compared. */
  rate?: number | null;
  amount?: number | null;
  expected_date: string | null;
};

export type PoDiffHeader = {
  vendor_name: string | null;
  delivery_terms: string | null;
  payment_terms: string | null;
  freight_terms: string | null;
  gst_percent?: number | null;
  delivery_address: string | null;
  terms_conditions: string | null;
};

export type PoLineField = "component" | "project" | "qty" | "rate" | "amount" | "expected";

export type PoFieldChange =
  | { field: "qty" | "rate" | "amount"; old: number | null; new: number | null }
  | { field: "component" | "project" | "expected"; old: string | null; new: string | null };

export type PoLineChange = {
  /** The revision's line; for a removed line, the previous version's line. */
  line_id: string;
  kind: "new" | "changed" | "removed";
  component_label: string;
  /** Changed lines: only the fields that differ. */
  fields: PoFieldChange[];
  /** Removed lines: what the line was. */
  was?: PoDiffLine;
};

export type PoHeaderChange = {
  label: string;
  old: string;
  new: string;
  /** Multi-line text (address, T&C): shown as blocks rather than inline. */
  long?: boolean;
};

export type PoRevisionReview = {
  previous_id: string;
  previous_po_no: string;
  /** When the previous version got its last signature, and from whom. */
  approved_at: string | null;
  approved_by_name: string | null;
  headerChanges: PoHeaderChange[];
  lineChanges: PoLineChange[];
  unchanged: number;
};

const EPSILON = 1e-9;

const sameNum = (a: number | null | undefined, b: number | null | undefined) =>
  a == null || b == null ? a == b : Math.abs(Number(a) - Number(b)) < EPSILON;
const norm = (s: string | null | undefined) => (s ?? "").replace(/\r\n/g, "\n").trim();

/** Pair each revision line with the previous version's line it came from. */
function pairLines(prev: PoDiffLine[], cur: PoDiffLine[]) {
  const pairs: [PoDiffLine, PoDiffLine][] = [];
  const freePrev = new Map(prev.map((l) => [l.id, l]));
  const unpaired: PoDiffLine[] = [];

  for (const c of cur) {
    const p = c.revised_from_line_id ? freePrev.get(c.revised_from_line_id) : undefined;
    if (p) {
      pairs.push([p, c]);
      freePrev.delete(p.id);
    } else unpaired.push(c);
  }

  // Older revisions carry no link: same component and project first, then the
  // same component alone (a line whose project tag was changed).
  const passes: ((l: PoDiffLine) => string)[] = [
    (l) => `${l.component_id}|${l.project_id}`,
    (l) => `${l.component_id}`,
  ];
  let rest = unpaired;
  for (const key of passes) {
    const pool = new Map<string, PoDiffLine[]>();
    for (const p of freePrev.values()) pool.set(key(p), [...(pool.get(key(p)) ?? []), p]);
    const still: PoDiffLine[] = [];
    for (const c of rest) {
      const p = c.component_id ? pool.get(key(c))?.shift() : undefined;
      if (p) {
        pairs.push([p, c]);
        freePrev.delete(p.id);
      } else still.push(c);
    }
    rest = still;
  }
  return { pairs, added: rest, removed: [...freePrev.values()] };
}

export function diffPoLines(prev: PoDiffLine[], cur: PoDiffLine[], finance: boolean): { lineChanges: PoLineChange[]; unchanged: number } {
  const { pairs, added, removed } = pairLines(prev, cur);
  const lineChanges: PoLineChange[] = [];
  let unchanged = 0;

  for (const [p, c] of pairs) {
    const fields: PoFieldChange[] = [];
    if (p.component_id !== c.component_id) fields.push({ field: "component", old: p.component_label, new: c.component_label });
    if (p.project_id !== c.project_id) fields.push({ field: "project", old: p.project_label, new: c.project_label });
    if (!sameNum(p.qty_ordered, c.qty_ordered)) fields.push({ field: "qty", old: p.qty_ordered, new: c.qty_ordered });
    if (finance && !sameNum(p.rate, c.rate)) fields.push({ field: "rate", old: p.rate ?? null, new: c.rate ?? null });
    if (finance && !sameNum(p.amount, c.amount)) fields.push({ field: "amount", old: p.amount ?? null, new: c.amount ?? null });
    if ((p.expected_date ?? null) !== (c.expected_date ?? null)) fields.push({ field: "expected", old: p.expected_date, new: c.expected_date });
    if (fields.length === 0) unchanged++;
    else lineChanges.push({ line_id: c.id, kind: "changed", component_label: c.component_label, fields });
  }
  for (const c of added) lineChanges.push({ line_id: c.id, kind: "new", component_label: c.component_label, fields: [] });
  for (const p of removed) lineChanges.push({ line_id: p.id, kind: "removed", component_label: p.component_label, fields: [], was: p });

  lineChanges.sort((a, b) => a.component_label.localeCompare(b.component_label));
  return { lineChanges, unchanged };
}

export function diffPoHeader(prev: PoDiffHeader, cur: PoDiffHeader, finance: boolean): PoHeaderChange[] {
  const out: PoHeaderChange[] = [];
  const text = (label: string, a: string | null | undefined, b: string | null | undefined, long = false) => {
    if (norm(a) !== norm(b)) out.push({ label, old: norm(a) || "—", new: norm(b) || "—", long });
  };
  text("Vendor", prev.vendor_name, cur.vendor_name);
  text("Delivery", prev.delivery_terms, cur.delivery_terms);
  text("Payment", prev.payment_terms, cur.payment_terms);
  text("Freight", prev.freight_terms, cur.freight_terms);
  if (finance && !sameNum(prev.gst_percent, cur.gst_percent)) {
    out.push({ label: "GST %", old: prev.gst_percent == null ? "—" : `${prev.gst_percent}%`, new: cur.gst_percent == null ? "—" : `${cur.gst_percent}%` });
  }
  text("Delivery address", prev.delivery_address, cur.delivery_address, true);
  text("Terms & Conditions", prev.terms_conditions, cur.terms_conditions, true);
  return out;
}

/** How many things changed — for the "3 changes" tag on the signature lists. */
export function changeCount(r: PoRevisionReview): number {
  return r.headerChanges.length + r.lineChanges.length;
}
