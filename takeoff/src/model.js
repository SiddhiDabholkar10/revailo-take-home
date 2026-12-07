// The takeoff data model, as prose and as runtime guards.
//
// Nothing in this module computes a quantity; it defines the shapes of the
// records the rest of the engine passes around and the invariants those
// records are supposed to hold. Read this first.
//
// ---------------------------------------------------------------------------
// Condition
// ---------------------------------------------------------------------------
// A *condition* is a finish or scope: "P-1 painted gypsum", "LVT-2 plank".
// It owns the defaults its measurements inherit and the commercial knobs the
// roll-up applies.
//
//   id            string
//   finish_tag    string    what an estimator calls it
//   color/fill/hatch        display only
//   multiplier    number    x N identical units. Absent means x1; a stored
//                           value must be a finite number > 0 (see
//                           multiplier.js -- 0 is NOT "off")
//   waste_pct     number    allowance added on top of SF and LF, never EA
//   height_ft     number    DEFAULT wall height for this condition's walls
//   rise_ft       number    DEFAULT vertical leg up, for linear runs
//   drop_ft       number    DEFAULT vertical leg down, for linear runs
//   thickness_in  number    material thickness; gives a linear run border SF
//   materials     MaterialRow[]
//
// ---------------------------------------------------------------------------
// Shape (a measurement)
// ---------------------------------------------------------------------------
//   id            string
//   sheet_id      string
//   condition_id  string
//   measure_role  "floor_area" | "deduct" | "surface_area" | "linear" | "count"
//   verts_norm    [x, y][]   0..1 of the sheet frame. THE source of truth for
//                            geometry; never rescaled when calibration changes
//   verts_norm_voids [x,y][][]  reconciled interior voids on a floor_area
//   computed      { area_sf?, perimeter_lf?, count?, plan_lf?, vertical_lf? }
//                            the CACHED quantities, priced against the sheet's
//                            scale at the time they were written
//   label         string     room / phase / area this measurement belongs to
//
//   height_ft     number|null   surface_area only -- see below
//   height_source "condition" | "override"  surface_area only -- see below
//   rise_ft       number|null   linear only; overrides the condition, even 0
//   drop_ft       number|null   linear only; overrides the condition, even 0
//
//   cuts_shape_id string     a deduct that was reconciled INTO a parent
//   origin        ShapeOrigin
//
// ---------------------------------------------------------------------------
// Wall height
// ---------------------------------------------------------------------------
// Walls used to be quantified at their condition's height and nothing else.
// Estimators need a height per wall: a stair soffit is not the room, and a
// wall that is measured for its length but not painted is a real thing an
// estimator records.
//
// A wall is in one of two states, always written explicitly:
//
//   height_source: "condition"  follows its condition's height, live.
//                               No `height_ft`.
//   height_source: "override"   its own height in `height_ft`, a finite
//                               number >= 0. 0 means zero wall area; the
//                               length still counts.
//
// `resolveWallHeight` (pricing.js) is the only place a height is decided.
//
// Older records have no `height_source` (no earlier build saved it) and mean
// what the old pricer, `Number(height_ft) || condition`, billed:
//
//   finite and > 0                          its own height
//   0 or NaN (absent, null, "", "0", "abc") follows the condition
//   negative or infinite                    impossible
//
// Load writes the state down and keeps the saved quantities. An impossible
// older height, or an "override" with no usable height, is moved to the
// condition's height at load, re-priced and noted; anywhere else it throws.
// Neither falls back to the condition in silence. New input goes through
// `parseWallHeight`.
//
// ---------------------------------------------------------------------------
// ShapeOrigin
// ---------------------------------------------------------------------------
//   method        "manual" | "agent_v1" | "cutout_v1" | "rule_v1"
//   actor         omitted for a human; "agent" for automation
//   reviewed      true ONLY after a human affirmed it at a review gate
//   derived       a run computed from other shapes rather than traced
//   cuts_shape_id the parent a cutout cut
//   parent_prev   the parent's frozen PRE-CUT snapshot, so deleting the
//                 deduct can restore the parent exactly
//
// ---------------------------------------------------------------------------
// Sheet
// ---------------------------------------------------------------------------
//   sheet_id      string
//   dims          { w, h }  logical image size the vertices normalize against
//   feet_per_px   number|null  null until the sheet has a scale
//   scale_source  "label" | "calibrated" | "detected" | "imported"
//   scale_confirmed boolean

import { MEASURE_ROLES, HEIGHT_SOURCES } from "./constants.js";

export const isRole = (r) => MEASURE_ROLES.includes(r);
export const isHeightSource = (s) => HEIGHT_SOURCES.includes(s);

/** Roles whose quantities depend on the sheet's scale. */
export const DIMENSIONAL_ROLES = Object.freeze([
  "floor_area", "deduct", "surface_area", "linear",
]);

export const isDimensional = (shape) => DIMENSIONAL_ROLES.includes(shape?.measure_role);

/** A plain unsigned decimal, the same form `parseLenInput` accepts. */
const PLAIN_DECIMAL = /^(?:\d+(?:\.\d+)?|\.\d+)$/;

/**
 * Read a new height (a wall's or a condition's), in feet.
 *
 * Accepts a finite number >= 0, or a plain unsigned decimal string once
 * trimmed ("12", " 12.5 ", ".5"). Anything else gives `null`, including
 * null, "", booleans and "1e3" / "0x10" / "Infinity": `Number()` reads null
 * and "" as 0, a zero nobody typed. Text is re-checked after conversion, so
 * hundreds of digits (Infinity) or a positive value that underflows to 0 are
 * refused too.
 *
 * @returns {number | null}
 */
export function parseWallHeight(v) {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? v + 0 : null;
  if (typeof v === "string") {
    const t = v.trim();
    if (!PLAIN_DECIMAL.test(t)) return null;
    const n = Number(t);
    if (!Number.isFinite(n)) return null;
    if (n === 0 && /[1-9]/.test(t)) return null;
    return n;
  }
  return null;
}

/** A shallow structural check used at import and load boundaries. */
export function validateShape(shape) {
  const errs = [];
  if (!shape || typeof shape !== "object") return ["shape is not an object"];
  if (!shape.id) errs.push("shape.id is required");
  if (!shape.sheet_id) errs.push("shape.sheet_id is required");
  if (!shape.condition_id) errs.push("shape.condition_id is required");
  if (!isRole(shape.measure_role)) errs.push(`unknown measure_role ${shape.measure_role}`);
  if (!Array.isArray(shape.verts_norm)) errs.push("shape.verts_norm must be an array");
  if (shape.height_source !== undefined && !isHeightSource(shape.height_source)) {
    errs.push(`unknown height_source ${shape.height_source}`);
  }
  return errs;
}

/** A shallow structural check for a condition record. */
export function validateCondition(cond) {
  const errs = [];
  if (!cond || typeof cond !== "object") return ["condition is not an object"];
  if (!cond.id) errs.push("condition.id is required");
  if (typeof cond.finish_tag !== "string") errs.push("condition.finish_tag must be a string");
  return errs;
}

/** Mint an id with the engine's prefix convention. */
export function mintId(prefix) {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}
