// Rules for a project's details. The database enforces the same (migrations 0123 to 0125).

export const PROJECT_COMPANIES = ["YWSPL", "YWS"] as const;

/** At least 4 digits, so a stand-in such as 0 or 1 can't be saved. */
export const MIN_BUDGETED_COST = 1000;

/** Blank, or a stand-in such as "NA", "-" or "00". */
export function isMissingPoNo(value: string | null | undefined) {
  const v = (value ?? "").replace(/[^\p{L}\p{N}]/gu, "").toUpperCase();
  return v === "" || /^0+$/.test(v) || ["NA", "NIL", "NONE", "TBD"].includes(v);
}

export function projectDetailsError(d: {
  isNew: boolean;
  company: string | null;
  project_name: string | null;
  customer_po_number: string | null;
  order_date: string | null;
  delivery_date: string | null;
  /** Leave out when the user can't see costs. */
  budgeted_cost?: string | null;
  is_internal: boolean;
}): string | null {
  if (d.isNew && !(PROJECT_COMPANIES as readonly string[]).includes(d.company ?? "")) return "Choose the company: YWSPL or YWS.";
  // Projects from before automatic numbers have no company; their number is also their name.
  if (d.company && !d.project_name) return "Enter the project name.";
  if (!d.is_internal) {
    if (isMissingPoNo(d.customer_po_number)) return "Enter the customer PO no. It can't be blank, NA or 0.";
    if (!d.order_date || !d.delivery_date) return "Enter the order date and the delivery date.";
    if (d.budgeted_cost && !(Number(d.budgeted_cost) >= MIN_BUDGETED_COST)) return "The budgeted cost must be at least 4 digits (₹1,000 or more).";
  }
  if (d.order_date && d.delivery_date && d.delivery_date < d.order_date) return "The delivery date can't be before the order date.";
  return null;
}
