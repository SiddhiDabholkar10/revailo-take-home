// The editing operations an estimator performs on measurements after they
// exist: copy, duplicate, paste, change a wall's height, change a
// condition's default, convert a measurement from one role to another, and
// undo a cut-out.
//
// Every operation here returns NEW records; nothing mutates in place. The
// caller owns the shape list.

import { priceShape, resolveWallHeight } from "./pricing.js";
import { mintId, parseWallHeight } from "./model.js";

/**
 * A wall's height STATE, written out explicitly: `{ height_source:
 * "condition" }` for a wall that follows its condition, `{ height_source:
 * "override", height_ft }` for one with a height of its own (0 included).
 * An older record is resolved to what it meant first, so whatever this
 * returns carries no ambiguity forward. Empty for any other role.
 */
function wallHeightFields(shape) {
  if (shape?.measure_role !== "surface_area") return {};
  const { height_ft, source } = resolveWallHeight(shape, null);
  return source === "override"
    ? { height_source: "override", height_ft }
    : { height_source: "condition" };
}

/**
 * Lift a shape onto the clipboard. The clipboard entry is deliberately not a
 * whole shape: ids, provenance and cut-out links do not travel with a copy.
 * A wall's height state does travel: the height is not measured off the
 * drawing, so nothing about a paste can change it.
 */
export function copyShape(shape) {
  if (!shape) return null;
  return {
    condition_id: shape.condition_id,
    measure_role: shape.measure_role,
    verts_norm: shape.verts_norm.map((v) => [...v]),
    verts_norm_voids: (shape.verts_norm_voids || []).map((r) => r.map((v) => [...v])),
    label: shape.label,
    from_sheet: shape.sheet_id,
    ...wallHeightFields(shape),
    ...(shape.rise_ft != null ? { rise_ft: shape.rise_ft } : {}),
    ...(shape.drop_ft != null ? { drop_ft: shape.drop_ft } : {}),
  };
}

/**
 * Drop clipboard entries onto a sheet.
 *
 * Pasting onto the SAME sheet nudges the copy so it is visible; pasting onto
 * another sheet keeps the same relative position.
 */
export function pasteShapes(clipboard, target, conditions, offset = 0.03) {
  const conds = new Map((conditions || []).map((c) => [c.id, c]));
  return (clipboard || []).map((entry) => {
    const sameSheet = entry.from_sheet === target.sheet_id;
    const verts = entry.verts_norm.map(([x, y]) =>
      sameSheet
        ? [Math.min(0.999, x + offset), Math.min(0.999, y + offset)]
        : [x, y],
    );
    const voids = (entry.verts_norm_voids || []).map((ring) =>
      ring.map(([x, y]) =>
        sameSheet
          ? [Math.min(0.999, x + offset), Math.min(0.999, y + offset)]
          : [x, y],
      ),
    );
    const shape = {
      id: mintId("shp"),
      sheet_id: target.sheet_id,
      condition_id: entry.condition_id,
      measure_role: entry.measure_role,
      verts_norm: verts,
      ...(voids.length ? { verts_norm_voids: voids } : {}),
      ...(entry.label ? { label: entry.label } : {}),
      ...wallHeightFields(entry),
      ...(entry.rise_ft != null ? { rise_ft: entry.rise_ft } : {}),
      ...(entry.drop_ft != null ? { drop_ft: entry.drop_ft } : {}),
      origin: { method: "manual", copied: true },
    };
    return {
      ...shape,
      computed: priceShape(shape, target.dims, target.feet_per_px, conds.get(shape.condition_id)),
    };
  });
}

/** Copy a shape and immediately paste it back onto its own sheet. */
export function duplicateShape(shape, sheet, conditions, offset = 0.03) {
  const entry = copyShape(shape);
  if (!entry) return [];
  return pasteShapes([entry], sheet, conditions, offset);
}

/**
 * Give one wall its own height. 0 is a height: zero wall area, length kept.
 * Throws a RangeError (from `priceShape`), changing nothing, if the height is
 * too large to give the wall a finite area.
 *
 * @param heightFt the height in internal FEET: a number, or plain numeric
 *   text (see `parseWallHeight`). Stored as a number.
 */
export function setWallHeight(shape, heightFt, sheet, cond) {
  if (shape.measure_role !== "surface_area") {
    throw new Error("Only a wall measurement carries a height.");
  }
  const h = parseWallHeight(heightFt);
  if (h === null) {
    throw new Error("A wall height must be a finite, non-negative number of feet.");
  }
  const next = { ...shape, height_ft: h, height_source: "override" };
  return { ...next, computed: priceShape(next, sheet.dims, sheet.feet_per_px, cond) };
}

/**
 * Put a wall back on its condition's height. The wall keeps no height of its
 * own afterwards: `height_ft` is removed, not zeroed, because 0 is a height.
 */
export function clearWallHeight(shape, sheet, cond) {
  if (shape.measure_role !== "surface_area") return shape;
  const { height_ft: _ownHeight, ...rest } = shape;
  const next = { ...rest, height_source: "condition" };
  return { ...next, computed: priceShape(next, sheet.dims, sheet.feet_per_px, cond) };
}

/**
 * Change a condition's default wall height and re-flow the walls that follow
 * it. Sheets are keyed by id so each wall reprices against its own scale.
 *
 * A wall with a height of its own is returned untouched, the same record:
 * the condition's height does not reach it, so nothing about it may move.
 * Throws a RangeError (from `priceShape`), changing nothing, if the height is
 * too large to give a following wall a finite area.
 */
export function changeConditionHeight(conditions, shapes, conditionId, heightFt, sheets) {
  const h = parseWallHeight(heightFt);
  if (h === null) {
    throw new Error("A condition height must be a finite, non-negative number of feet.");
  }
  const nextConditions = conditions.map((c) =>
    c.id === conditionId ? { ...c, height_ft: h } : c,
  );
  const condById = new Map(nextConditions.map((c) => [c.id, c]));
  const sheetById = new Map((sheets || []).map((s) => [s.sheet_id, s]));

  const nextShapes = shapes.map((s) => {
    if (s.condition_id !== conditionId) return s;
    if (s.measure_role !== "surface_area") return s;
    const cond = condById.get(s.condition_id);
    if (resolveWallHeight(s, cond).source === "override") return s;
    const sheet = sheetById.get(s.sheet_id);
    if (!sheet || !sheet.feet_per_px) return s;
    return { ...s, computed: priceShape(s, sheet.dims, sheet.feet_per_px, cond) };
  });

  return { conditions: nextConditions, shapes: nextShapes };
}

/**
 * Move a measurement to a different condition. The measurement keeps its
 * geometry and its own stated values; what it inherits changes. A wall with
 * its own height keeps it; a wall that follows its condition now follows the
 * new one.
 */
export function reassignCondition(shape, conditionId, sheet, conditions) {
  const conds = new Map((conditions || []).map((c) => [c.id, c]));
  let next = { ...shape, condition_id: conditionId };
  if (shape.measure_role === "surface_area") {
    const { height_ft: _h, height_source: _s, ...rest } = next;
    next = { ...rest, ...wallHeightFields(shape) };
  }
  return {
    ...next,
    computed: priceShape(next, sheet.dims, sheet.feet_per_px, conds.get(conditionId)),
  };
}

/**
 * Delete a deduct that was reconciled into a parent, and put the parent back
 * the way it was before the cut. The parent's pre-cut state was frozen onto
 * the deduct at cut time precisely so this can work after the undo journal
 * is gone.
 *
 * @returns {{ shapes: any[], restored: string | null }}
 */
export function deleteCutout(shapes, deductId) {
  const deduct = shapes.find((s) => s.id === deductId);
  if (!deduct) return { shapes, restored: null };
  const snap = deduct.origin?.parent_prev;
  const parentId = deduct.cuts_shape_id;
  const out = shapes.filter((s) => s.id !== deductId);
  if (!snap || !parentId) return { shapes: out, restored: null };
  return {
    shapes: out.map((s) =>
      s.id === parentId
        ? {
            ...s,
            verts_norm: snap.verts_norm,
            verts_norm_voids: snap.verts_norm_voids,
            computed: snap.computed,
          }
        : s,
    ),
    restored: parentId,
  };
}
