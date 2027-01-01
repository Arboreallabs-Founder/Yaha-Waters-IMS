import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { getProfile, canSeeFinancials, canWriteMasters, canManageUsers } from "@/lib/auth";
import { canDeletePurchaseOrders } from "@/lib/roles";
import { getVendors, getComponents, getCustomers } from "@/lib/masters-data";
import { getSigningState } from "@/lib/signatures";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { DocumentSignButton } from "@/components/document-sign-button";
import { PoEditor, type LineReceipt } from "./po-editor";
import { DeletePoButton } from "./delete-po-button";
import { RejectPoButton } from "./reject-po-button";
import { signPo, backfillPoSignature } from "../actions";
import { PrintPoButton } from "./print-po-button";
import { projectLabel, formatDate } from "@/lib/utils";
import { readAll } from "@/lib/server/read-all";
import { getPoPreviousRates, priceIncreasesByPo } from "@/lib/server/po-previous-rates";
import { rateUnit } from "@/lib/price-increase";
import { getPoRevisionReviews } from "@/lib/server/po-revision-review";
import { PriceIncreaseNotice, type PriceIncreaseItem } from "@/components/price-increase-notice";

/**
 * One PO, shared by Purchase Orders (/purchase-orders/[id]) and Consumables
 * (/consumables/[id]). Each route redirects a PO that belongs to the other, so
 * links from anywhere land in the right module. A Consumables PO only offers
 * consumable components from consumables vendors, always for stock.
 */
export async function PoDetail({ id, scope }: { id: string; scope: "normal" | "consumables" }) {
  const profile = await getProfile();
  const finance = canSeeFinancials(profile?.role);
  const supabase = await createClient();

  const [{ data: po }, { data: kind }] = await Promise.all([
    supabase.from("purchase_orders").select("*").eq("id", id).single(),
    supabase.from("v_po_kind").select("is_consumables").eq("po_id", id).maybeSingle(),
  ]);
  if (!po) notFound();
  const isConsumables = !!kind?.is_consumables;
  if (isConsumables !== (scope === "consumables")) redirect(`${isConsumables ? "/consumables" : "/purchase-orders"}/${id}`);
  const basePath = isConsumables ? "/consumables" : "/purchase-orders";

  // Editable while draft (in place), while waiting for approval by its
  // creator only (in place; the approvers then sign again), or
  // sent/partial/completed (line edits fork a revision, gated by the same
  // price-approval mechanism) — only cancelled/superseded is permanently
  // read-only.
  const canWrite =
    canWriteMasters(profile?.role) &&
    (["draft", "sent", "partial", "completed"].includes(po.status) ||
      (po.status === "pending_signature" && !!profile?.id && profile.id === po.created_by));
  const canDelete = canDeletePurchaseOrders(profile?.role, po);

  // A rejected revision is kept as a cancelled record. It and the live
  // version both have no superseded_by, so "current" skips rejected ones.
  const isRejected = po.status === "cancelled" && !!po.rejected_at;
  let currentRevisionId: string | null = null;
  if (po.superseded_by || isRejected) {
    const rootId = po.root_po_id ?? po.id;
    const { data: lineage } = await supabase
      .from("purchase_orders")
      .select("id, superseded_by, rejected_at")
      .or(`id.eq.${rootId},root_po_id.eq.${rootId}`);
    currentRevisionId = (lineage ?? []).find((r) => r.superseded_by === null && r.rejected_at === null && r.id !== po.id)?.id ?? null;
  }

  // The version this revision replaced — what a rejection brings back.
  const { data: previousVersion } =
    po.revision_no > 0 && ["draft", "pending_signature"].includes(po.status)
      ? await supabase.from("purchase_orders").select("id, po_no").eq("superseded_by", id).maybeSingle()
      : { data: null };

  const { data: rejectedByProfile } = po.rejected_by
    ? await supabase.from("profiles").select("full_name").eq("id", po.rejected_by).maybeSingle()
    : { data: null };

  const [{ data: lines }, components, vendorsAll, { data: projects }, vcs, customers, lastRates, { data: mySignatures }, previousRates] =
    await Promise.all([
      supabase.from("po_lines").select("*").eq("po_id", id).order("created_at"),
      getComponents(finance),
      getVendors(),
      supabase.from("projects").select("id, project_no:project_label, customer_id").order("project_no"),
      readAll((f, t) => supabase.from("vendor_components").select(finance ? "component_id, price, vendor_id" : "component_id, vendor_id").order("vendor_id").order("component_id").range(f, t).returns<{ component_id: string; vendor_id: string; price?: number | null }[]>()),
      getCustomers(),
      finance ? readAll((f, t) => supabase.from("v_last_component_rate").select("component_id, rate").order("component_id").range(f, t)) : Promise.resolve([] as { component_id: string | null; rate: number | null }[]),
      profile ? supabase.from("signatures").select("id, label, method, image_data_url, is_default").eq("user_id", profile.id).order("is_default", { ascending: false }) : Promise.resolve({ data: [] }),
      // What each line's component last went out at — prices, so finance roles only.
      finance ? getPoPreviousRates(supabase, [id]) : Promise.resolve([]),
    ]);
  const signingState = await getSigningState("po", id, po.created_by, profile?.id ?? null);
  const inProgress = ["draft", "pending_signature"].includes(po.status);
  // Approvers who'd have to sign again if the creator edits this pending PO.
  const signedApproverNames =
    po.status === "pending_signature"
      ? signingState.signed.filter((s) => s.slot > 1).map((s) => s.signer_name ?? "an approver")
      : [];
  const isBackfill = !signingState.fullySigned && !inProgress && !isRejected;

  // Reject: an approver whose turn it is, or an Admin / Founder, rejects; the
  // creator of a revision discards it. reject_po makes the same checks.
  const isCreator = !!profile?.id && profile.id === po.created_by;
  const isAdminOrFounder = profile?.role === "admin" || profile?.role === "founder";
  const approverTurn = po.status === "pending_signature" && signingState.canSignNow && (signingState.nextSlot ?? 0) > 1;
  const rejectMode: "reject" | "discard" | "sendBack" | null = previousVersion
    ? isCreator
      ? "discard"
      : approverTurn || isAdminOrFounder
        ? "reject"
        : null
    : po.status === "pending_signature" && (approverTurn || (isAdminOrFounder && !isCreator))
      ? "sendBack"
      : null;
  // Consumables POs: consumables vendors and consumable components only. Normal
  // POs: any vendor, never a consumable (the database refuses new ones too).
  const vendors = vendorsAll.filter((v) => v.is_active && (!isConsumables || v.is_consumables_vendor));
  const isConsumable = (c: { is_consumable?: boolean | null }) => !!c.is_consumable;
  const pickerComponents = (components ?? []).filter((c) => isConsumable(c) === isConsumables);
  const lastRateByComponent: Record<string, number> = {};
  for (const r of lastRates ?? []) {
    if (r.component_id && r.rate != null) lastRateByComponent[r.component_id] = Number(r.rate);
  }

  const compLabel = new Map((components ?? []).map((c) => [c.id, `${c.component_no} — ${c.name}${c.is_job_work ? " (raw)" : ""}`]));
  const vName = new Map((vendorsAll ?? []).map((v) => [v.id, v.name]));
  const custName = new Map((customers ?? []).map((c) => [c.id, c.name]));

  // vendor suggestions per component (who supplies it + price)
  const suggestions: Record<string, { vendor: string; price: number | null }[]> = {};
  for (const vc of vcs ?? []) {
    (suggestions[vc.component_id] ??= []).push({ vendor: vName.get(vc.vendor_id) ?? "—", price: finance ? vc.price ?? null : null });
  }

  // components tagged to this PO's vendor — narrows the "Add line" picker by default
  const vendorComponentIds = po.vendor_id
    ? [...new Set((vcs ?? []).filter((vc) => vc.vendor_id === po.vendor_id).map((vc) => vc.component_id))]
    : [];

  // Which GRNs each line came in on — stocked (fully signed) GRN lines only, so
  // drafts and GRNs still waiting for a signature never show. Shown under a
  // fully received line as its invoice (or challan) and GRN number.
  const lineIds = (lines ?? []).map((l) => l.id);
  type StockedRow = {
    po_line_id: string | null;
    qty_received: number | null;
    grns: { id: string; grn_no: string; invoice_no: string | null; challan_no: string | null } | null;
  };
  let stocked: StockedRow[] = [];
  if (lineIds.length) {
    const { data } = await supabase
      .from("grn_lines")
      .select("po_line_id, qty_received, grns!inner(id, grn_no, invoice_no, challan_no)")
      .in("po_line_id", lineIds)
      .not("processed_at", "is", null)
      .order("created_at")
      .returns<StockedRow[]>();
    stocked = data ?? [];
  }
  const receiptsByLine = new Map<string, LineReceipt[]>();
  for (const r of stocked) {
    const g = r.grns;
    if (!r.po_line_id || !g) continue;
    const list = receiptsByLine.get(r.po_line_id) ?? [];
    const same = list.find((x) => x.grnId === g.id);
    if (same) same.qty += Number(r.qty_received ?? 0);
    else list.push({
      grnId: g.id,
      grnNo: g.grn_no,
      invoiceNo: g.invoice_no?.trim() || null,
      challanNo: g.challan_no?.trim() || null,
      qty: Number(r.qty_received ?? 0),
    });
    receiptsByLine.set(r.po_line_id, list);
  }

  const previousByLine = new Map(previousRates.map((r) => [r.line_id, r]));
  const lineRows = (lines ?? []).map((l) => ({
    id: l.id,
    component_id: l.component_id,
    component_label: l.component_id ? compLabel.get(l.component_id) ?? "—" : "—",
    project_id: l.project_id,
    qty_ordered: l.qty_ordered,
    qty_received: l.qty_received,
    rate: finance ? l.rate : null,
    amount: finance ? l.amount : null,
    expected_date: l.expected_date,
    line_status: l.line_status,
    approval_status: l.approval_status,
    rejection_reason: l.rejection_reason,
    receipts: receiptsByLine.get(l.id) ?? [],
    previous: finance && previousByLine.has(l.id)
      ? {
          previousRate: Number(previousByLine.get(l.id)!.previous_rate),
          previousPoNo: previousByLine.get(l.id)!.previous_po_no,
          previousPoDate: previousByLine.get(l.id)!.previous_po_date,
        }
      : null,
  }));

  // Lines priced above what they last cost — shown on the page and in the sign
  // dialog, so whoever signs sees the increase. Admins aren't stopped by the
  // price-approval check, so this is the only place an increase shows up.
  const compById = new Map((components ?? []).map((c) => [c.id, c]));
  const priceIncreases: PriceIncreaseItem[] = finance
    ? (priceIncreasesByPo(previousRates).get(id) ?? []).map((i) => ({
        ...i,
        label: compLabel.get(i.componentId) ?? "—",
        unit: rateUnit(compById.get(i.componentId)?.quantity_type),
      }))
    : [];
  const signWarning = priceIncreases.length > 0 ? <PriceIncreaseNotice items={priceIncreases} /> : undefined;

  // A revision waiting to be signed: what it changed from the version it replaces.
  const projectOptions = isConsumables
    ? []
    : (projects ?? []).map((p) => ({ id: p.id, label: projectLabel({ project_no: p.project_no, customer_name: p.customer_id ? custName.get(p.customer_id) ?? null : null }) }));
  const review = previousVersion
    ? (await getPoRevisionReviews(supabase, [id], {
        finance,
        componentLabel: compLabel,
        projectLabel: new Map(projectOptions.map((p) => [p.id, p.label])),
        vendorName: vName,
      })).get(id) ?? null
    : null;

  const pricesApproved = lineRows.every((l) => l.approval_status === "approved");
  // The print page enforces BOTH gates server-side; mirror them here so the
  // button never offers a print the destination would refuse. A full Admin
  // can print before it is fully signed (the copy is marked unsigned).
  const printable = pricesApproved && (signingState.fullySigned || canManageUsers(profile));

  // What the "not ready to print" dialog shows. Naming the people is the point
  // — a count of missing signatures doesn't tell anyone who to chase.
  const printApprovalBlock = pricesApproved
    ? null
    : {
        lines: lineRows.filter((l) => l.approval_status !== "approved").map((l) => l.component_label),
        // Slot 2's owners are the configured PO approvers: both read
        // approval_rights at approver_order = 2, the same rows canApprovePoLine
        // checks, so these are the same people rather than a coincidence.
        approverName: signingState.slots.find((s) => s.slot === 2)?.signerName ?? null,
      };
  const printSignatureSteps = signingState.slots.map((s) => ({
    slot: s.slot,
    signerName: s.signerName,
    role: s.slot === 1 ? "raised this PO" : `approver ${s.slot - 1}`,
    isSigned: s.isSigned,
  }));

  return (
    <div>
      <Link href={basePath} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> {isConsumables ? "All consumables POs" : "All purchase orders"}
      </Link>
      <PageHeader
        title={po.po_no}
        description={po.vendor_id ? vName.get(po.vendor_id) ?? undefined : "no vendor yet"}
        action={
          <div className="flex items-center gap-3">
            <Badge variant="secondary">{po.status}</Badge>
            <PrintPoButton
              poId={id}
              ready={printable}
              approval={printApprovalBlock}
              steps={printSignatureSteps}
            />
            {signingState.canSignNow && isBackfill && (
              <DocumentSignButton
                documentId={id}
                signatures={mySignatures ?? []}
                signAction={backfillPoSignature}
                label="Sign (for the record)"
                description="This PO was already sent before digital signatures existed — add your signature for the record. It won't change its status."
              />
            )}
            {signingState.canSignNow && !isBackfill && !isRejected && (
              <DocumentSignButton
                documentId={id}
                signatures={mySignatures ?? []}
                signAction={signPo}
                label={signingState.nextSlot === 1 ? "Sign & Send" : "Sign"}
                warning={signWarning}
                description={
                  signingState.nextSlot === 1
                    ? "Signing as the creator sends this PO — unless further approvers are configured, in which case it waits for their signature too."
                    : "Your signature is required to send this PO."
                }
              />
            )}
            {rejectMode && (
              <RejectPoButton poId={id} poNo={po.po_no} mode={rejectMode} previousPoNo={previousVersion?.po_no} basePath={basePath} />
            )}
            {canDelete && <DeletePoButton poId={id} poNo={po.po_no} isRevisioned={po.revision_no > 0 || po.superseded_by !== null} />}
          </div>
        }
      />

      {!signingState.fullySigned && !signingState.canSignNow && !isBackfill && !isRejected && (
        <p className="mb-4 text-sm text-muted-foreground">
          Awaiting signature from {signingState.nextSignerName ?? "the next signer"} before this PO can be sent.
        </p>
      )}

      {isRejected && (
        <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          Rejected by {rejectedByProfile?.full_name ?? "an approver"} on {formatDate(po.rejected_at)}: {po.rejection_reason}
          {currentRevisionId && (
            <>
              {" "}
              <Link href={`${basePath}/${currentRevisionId}`} className="font-medium underline">
                View the PO in force
              </Link>
            </>
          )}
        </div>
      )}

      {po.status === "draft" && po.rejected_at && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Sent back to draft by {rejectedByProfile?.full_name ?? "an approver"} on {formatDate(po.rejected_at)}: {po.rejection_reason}
        </div>
      )}

      {po.superseded_by && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          This PO has been superseded by a newer revision.
          {currentRevisionId && (
            <>
              {" "}
              <Link href={`${basePath}/${currentRevisionId}`} className="font-medium underline">
                View current revision
              </Link>
            </>
          )}
        </div>
      )}

      {inProgress && <PriceIncreaseNotice items={priceIncreases} className="mb-4" />}

      <Card>
        <CardContent className="p-5">
          <PoEditor
            poId={id}
            header={{
              po_no: po.po_no,
              vendor_id: po.vendor_id,
              po_date: po.po_date,
              status: po.status,
              delivery_terms: po.delivery_terms,
              payment_terms: po.payment_terms,
              freight_terms: po.freight_terms,
              gst_percent: Number(po.gst_percent ?? 18),
              delivery_address: po.delivery_address,
              terms_conditions: po.terms_conditions,
            }}
            lines={lineRows}
            components={pickerComponents}
            vendors={vendors ?? []}
            projects={projectOptions}
            stockOnly={isConsumables}
            suggestions={suggestions}
            lastRateByComponent={lastRateByComponent}
            vendorComponentIds={vendorComponentIds}
            vendorName={po.vendor_id ? vName.get(po.vendor_id) ?? null : null}
            canWrite={canWrite}
            canSeeFinancials={finance}
            signedApproverNames={signedApproverNames}
            review={review}
            basePath={basePath}
          />
        </CardContent>
      </Card>
    </div>
  );
}
