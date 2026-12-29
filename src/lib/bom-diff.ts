// What changed in a project BOM since the version last approved.
// Pure logic: compares per component, adding up the quantity when a component
// is on several lines (regenerating a BOM replaces its lines, so line ids can't
// be matched).

export type SavedBomLine = {
  component_id: string | null;
  component_no: string | null;
  name: string | null;
  required_qty: number;
  source: string;
  note: string | null;
};

export type BomChange = {
  component_id: string;
  component_label: string;
  kind: "new" | "changed" | "deleted";
  oldQty: number;
  newQty: number;
};

export type BomReview = {
  approved_at: string;
  approved_by_name: string | null;
  changes: BomChange[];
  /** Components with the same total quantity as before. */
  unchanged: number;
};

const EPSILON = 1e-9;

function totals(lines: { component_id: string | null; required_qty: number }[]) {
  const m = new Map<string, number>();
  for (const l of lines) {
    if (!l.component_id) continue;
    m.set(l.component_id, (m.get(l.component_id) ?? 0) + Number(l.required_qty ?? 0));
  }
  return m;
}

export function diffBom(
  saved: SavedBomLine[],
  current: { component_id: string | null; component_label: string; required_qty: number }[],
  componentLabel: Map<string, string>,
): { changes: BomChange[]; unchanged: number } {
  const before = totals(saved);
  const after = totals(current);
  const savedById = new Map(saved.map((l) => [l.component_id, l]));
  const currentById = new Map(current.map((l) => [l.component_id, l]));
  const changes: BomChange[] = [];
  let unchanged = 0;

  for (const [id, newQty] of after) {
    const oldQty = before.get(id);
    if (oldQty !== undefined && Math.abs(newQty - oldQty) < EPSILON) {
      unchanged++;
      continue;
    }
    changes.push({
      component_id: id,
      component_label: currentById.get(id)!.component_label,
      kind: oldQty === undefined ? "new" : "changed",
      oldQty: oldQty ?? 0,
      newQty,
    });
  }
  for (const [id, oldQty] of before) {
    if (after.has(id)) continue;
    const s = savedById.get(id)!;
    changes.push({
      component_id: id,
      // The name saved with the approval, in case the component is gone from Master Data.
      component_label: componentLabel.get(id) ?? (s.component_no ? `${s.component_no} — ${s.name ?? ""}` : "—"),
      kind: "deleted",
      oldQty,
      newQty: 0,
    });
  }
  changes.sort((a, b) => a.component_label.localeCompare(b.component_label));
  return { changes, unchanged };
}
