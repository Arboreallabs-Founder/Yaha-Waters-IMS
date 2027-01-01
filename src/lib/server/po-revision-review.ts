import "server-only";
import type { createClient } from "@/lib/supabase/server";
import { diffPoHeader, diffPoLines, type PoDiffLine, type PoRevisionReview } from "@/lib/po-diff";

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

const HEADER_COLS = "id, po_no, status, superseded_by, vendor_id, delivery_terms, payment_terms, freight_terms, gst_percent, delivery_address, terms_conditions";

type HeaderRow = {
  id: string; po_no: string; status: string; superseded_by: string | null; vendor_id: string | null;
  delivery_terms: string | null; payment_terms: string | null; freight_terms: string | null;
  gst_percent: number | null; delivery_address: string | null; terms_conditions: string | null;
};
type LineRow = {
  id: string; po_id: string; revised_from_line_id: string | null; component_id: string | null; project_id: string | null;
  qty_ordered: number; expected_date: string | null; created_at: string; rate?: number | null; amount?: number | null;
};

/**
 * What each of these POs changed from the version it replaces — only for a
 * revision still waiting to be signed (draft / pending signature); any other
 * PO gets no entry. Prices are read and compared only when `finance` is true.
 * Labels are optional: without them the review still counts changes correctly.
 */
export async function getPoRevisionReviews(
  supabase: SupabaseClient,
  poIds: string[],
  opts: {
    finance: boolean;
    componentLabel?: Map<string, string>;
    projectLabel?: Map<string, string>;
    vendorName?: Map<string, string>;
  },
): Promise<Map<string, PoRevisionReview>> {
  const out = new Map<string, PoRevisionReview>();
  const ids = [...new Set(poIds)];
  if (ids.length === 0) return out;

  const { data: prevRows } = await supabase.from("purchase_orders").select(HEADER_COLS).in("superseded_by", ids).returns<HeaderRow[]>();
  const prevByRevision = new Map((prevRows ?? []).filter((p) => p.superseded_by).map((p) => [p.superseded_by as string, p]));
  const revisionIds = [...prevByRevision.keys()];
  if (revisionIds.length === 0) return out;

  const prevIds = [...prevByRevision.values()].map((p) => p.id);
  const lineCols = `id, po_id, revised_from_line_id, component_id, project_id, qty_ordered, expected_date, created_at${opts.finance ? ", rate, amount" : ""}`;
  const [{ data: curRows }, { data: lineRows }, { data: sigs }] = await Promise.all([
    supabase.from("purchase_orders").select(HEADER_COLS).in("id", revisionIds).returns<HeaderRow[]>(),
    supabase.from("po_lines").select(lineCols).in("po_id", [...revisionIds, ...prevIds]).order("created_at").order("id").returns<LineRow[]>(),
    supabase.from("document_signatures").select("document_id, user_id, signed_at").eq("document_type", "po").in("document_id", prevIds),
  ]);

  // The previous version's last signature: who approved it, and when.
  const lastSig = new Map<string, { user_id: string; signed_at: string }>();
  for (const s of sigs ?? []) {
    const cur = lastSig.get(s.document_id);
    if (!cur || s.signed_at > cur.signed_at) lastSig.set(s.document_id, { user_id: s.user_id, signed_at: s.signed_at });
  }
  const signerIds = [...new Set([...lastSig.values()].map((s) => s.user_id))];

  let vendorName = opts.vendorName;
  const needVendors = !vendorName;
  const vendorIds = [...new Set([...(curRows ?? []), ...prevByRevision.values()].map((p) => p.vendor_id).filter((v): v is string => !!v))];
  const [{ data: signers }, { data: vendors }] = await Promise.all([
    signerIds.length ? supabase.from("profiles").select("id, full_name").in("id", signerIds) : Promise.resolve({ data: [] as { id: string; full_name: string | null }[] }),
    needVendors && vendorIds.length ? supabase.from("vendors").select("id, name").in("id", vendorIds) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
  ]);
  const signerName = new Map((signers ?? []).map((p) => [p.id, p.full_name]));
  if (needVendors) vendorName = new Map((vendors ?? []).map((v) => [v.id, v.name]));

  const toDiffLine = (l: LineRow): PoDiffLine => ({
    id: l.id,
    revised_from_line_id: l.revised_from_line_id,
    component_id: l.component_id,
    component_label: (l.component_id && opts.componentLabel?.get(l.component_id)) || l.component_id || "—",
    project_id: l.project_id,
    project_label: l.project_id ? opts.projectLabel?.get(l.project_id) ?? "a project" : "Stock",
    qty_ordered: Number(l.qty_ordered),
    rate: opts.finance && l.rate != null ? Number(l.rate) : null,
    amount: opts.finance && l.amount != null ? Number(l.amount) : null,
    expected_date: l.expected_date,
  });
  const linesByPo = new Map<string, PoDiffLine[]>();
  for (const l of lineRows ?? []) linesByPo.set(l.po_id, [...(linesByPo.get(l.po_id) ?? []), toDiffLine(l)]);

  const header = (p: HeaderRow) => ({
    vendor_name: p.vendor_id ? vendorName?.get(p.vendor_id) ?? null : null,
    delivery_terms: p.delivery_terms,
    payment_terms: p.payment_terms,
    freight_terms: p.freight_terms,
    gst_percent: p.gst_percent,
    delivery_address: p.delivery_address,
    terms_conditions: p.terms_conditions,
  });

  for (const cur of curRows ?? []) {
    if (cur.status !== "draft" && cur.status !== "pending_signature") continue;
    const prev = prevByRevision.get(cur.id)!;
    const { lineChanges, unchanged } = diffPoLines(linesByPo.get(prev.id) ?? [], linesByPo.get(cur.id) ?? [], opts.finance);
    const sig = lastSig.get(prev.id);
    out.set(cur.id, {
      previous_id: prev.id,
      previous_po_no: prev.po_no,
      approved_at: sig?.signed_at ?? null,
      approved_by_name: sig ? signerName.get(sig.user_id) ?? null : null,
      headerChanges: diffPoHeader(header(prev), header(cur), opts.finance),
      lineChanges,
      unchanged,
    });
  }
  return out;
}
