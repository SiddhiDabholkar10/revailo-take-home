// Recalibration: what happens to a sheet's stored quantities when its scale
// changes.
//
// Geometry does NOT move. `verts_norm` is normalized to the sheet frame and
// is the source of truth; changing the scale changes only what those
// vertices are worth. Counts are untouched -- a count is not a dimension.

import { priceShape } from "./pricing.js";

/**
 * Reprice one sheet's shapes for a new scale, as a unit.
 *
 * Every dimensional shape is priced afresh from its unchanged vertices at the
 * new scale. The cached numbers are never scaled: they are rounded, an area
 * goes with the SQUARE of the scale, and a linear run's vertical legs and a
 * wall's height are not measured off the drawing at all, so no single ratio
 * applied to the cache gives the right answer.
 *
 * @param shapes        every shape on the sheet
 * @param dims          the sheet's logical image size
 * @param feetPerPx     the NEW scale
 * @param conditions    all conditions (for the defaults a shape inherits)
 * @param prevFeetPerPx the scale being replaced. Accepted so existing callers
 *                      keep working; no longer used (see above).
 */
export function repriceSheet(shapes, dims, feetPerPx, conditions, prevFeetPerPx = null) {
  const byId = new Map(shapes.map((s) => [s.id, s]));
  const conds = new Map((conditions || []).map((c) => [c.id, c]));

  return shapes.map((shape) => {
    if (shape.measure_role === "count") return shape;

    const computed = priceShape(shape, dims, feetPerPx, conds.get(shape.condition_id));
    const next = { ...shape, computed };

    // A deduct that was reconciled into a parent carries the parent's frozen
    // pre-cut snapshot, so deleting the deduct can put the parent back. That
    // snapshot holds quantities too, priced against this sheet's scale like
    // any other: re-price them from the snapshot's own (unchanged) vertices.
    const prevSnap = shape.origin?.parent_prev;
    const parent = prevSnap && byId.get(shape.cuts_shape_id);
    if (prevSnap && parent) {
      next.origin = {
        ...shape.origin,
        parent_prev: {
          ...prevSnap,
          computed: priceParentSnapshot(prevSnap, parent, dims, feetPerPx,
            conds.get(parent.condition_id)),
        },
      };
    }
    return next;
  });
}

/**
 * The quantities of a cut-out's frozen parent snapshot at a given scale: the
 * parent's role and condition, the snapshot's own outline and voids.
 */
export function priceParentSnapshot(snapshot, parent, dims, feetPerPx, cond) {
  const uncut = {
    ...parent,
    verts_norm: snapshot.verts_norm,
    verts_norm_voids: snapshot.verts_norm_voids,
  };
  return priceShape(uncut, dims, feetPerPx, cond);
}

/**
 * The shapes on a sheet that a recalibration would change. Used to warn
 * before a destructive recalibrate and to decide whether the change is worth
 * a journal entry at all.
 */
export function shapesAffectedByRecalibration(shapes, sheetId) {
  return (shapes || []).filter(
    (s) => s.sheet_id === sheetId && s.measure_role !== "count",
  );
}
