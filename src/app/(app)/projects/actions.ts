"use server";

import { upsertRaw, deleteRecord, type ActionResult } from "@/lib/server/crud";
import { createClient } from "@/lib/supabase/server";
import { getProfile, canManageUsers } from "@/lib/auth";
import { projectDetailsError } from "@/lib/project-rules";

export async function upsert(fd: FormData): Promise<ActionResult> {
  const text = (name: string) => String(fd.get(name) ?? "").trim() || null;
  const id = text("id");
  const supabase = await createClient();
  const profile = await getProfile();

  let company = text("company");
  let is_internal = false;
  if (id) {
    const { data: existing } = await supabase.from("projects").select("company, is_internal").eq("id", id).maybeSingle();
    if (!existing) return { error: "Project not found." };
    company = existing.company;
    is_internal = existing.is_internal;
  }
  // Only a full Admin sees the tick box; for anyone else the project stays as it was.
  if (canManageUsers(profile)) is_internal = fd.get("is_internal") === "on";

  const details = {
    project_name: text("project_name"),
    customer_po_number: text("customer_po_number"),
    order_date: text("order_date"),
    delivery_date: text("delivery_date"),
    is_internal,
  };
  const problem = projectDetailsError({ isNew: !id, company, ...details, budgeted_cost: text("customer_po_value") });
  if (problem) return { error: problem };

  const payload: Record<string, unknown> = { ...details, customer_id: text("customer_id") };
  // Only sent when the form shows it (roles that may see costs).
  if (fd.has("customer_po_value")) payload.customer_po_value = text("customer_po_value") === null ? null : Number(text("customer_po_value"));
  if (id) {
    if (text("status")) payload.status = text("status");
  } else {
    payload.company = company;
    payload.project_no = ""; // the database gives the number
  }
  return upsertRaw("projects", payload, id);
}
export async function remove(fd: FormData): Promise<ActionResult> {
  const id = String(fd.get("id") ?? "");
  if (!id) return { error: "Missing id." };
  const sections = await projectDataSections(id);
  if (sections.length) {
    return { error: `Can't delete — this project still has data in: ${sections.join(", ")}.` };
  }
  return deleteRecord("projects", fd);
}

/** Sections (app-facing names) holding data that blocks a project delete via FK restrict. */
async function projectDataSections(projectId: string): Promise<string[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = (await createClient()) as any;
  const checks: [string, Promise<{ count: number | null }>][] = [
    ["Requisitions", supabase.from("requisitions").select("id", { count: "exact", head: true }).eq("project_id", projectId)],
    ["Purchase Orders", supabase.from("po_lines").select("id", { count: "exact", head: true }).eq("project_id", projectId)],
    ["Goods Receipt", supabase.from("grn_lines").select("id", { count: "exact", head: true }).eq("project_id", projectId)],
    ["Inventory", supabase.from("inventory_lots").select("id", { count: "exact", head: true }).eq("project_id", projectId)],
    ["Inventory", supabase.from("stock_movements").select("id", { count: "exact", head: true }).eq("project_id", projectId)],
    [
      "Finished Goods",
      supabase
        .from("finished_goods")
        .select("id, project_line_items!inner(project_id)", { count: "exact", head: true })
        .eq("project_line_items.project_id", projectId),
    ],
  ];
  const results = await Promise.all(checks.map(([, q]) => q));
  const sections = new Set<string>();
  results.forEach((r, i) => {
    if ((r.count ?? 0) > 0) sections.add(checks[i][0]);
  });
  return [...sections];
}
