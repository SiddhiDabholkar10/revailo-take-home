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
// A wall is in exactly one of two states, and both are written explicitly:
//
//   height_source: "condition"  the wall follows its condition's height and
//                               re-flows when the condition's height changes.
//                               The record carries NO `height_ft`.
//   height_source: "override"   the wall states its own height in `height_ft`,
//                               a finite number >= 0, and the condition's
//                               height does not reach it. 0 is a stated
//                               height: zero wall area, while the length
//                               still counts (the base still runs along it).
//
// `resolveWallHeight` in pricing.js is the ONE place these become a number.
// Every surface that prices or reports a wall goes through it.
//
// Older records. No build before this one saved `height_source`, so a wall
// read from an existing file carries at most `height_ft`. It means exactly
// what the old pricer, `Number(height_ft) || condition`, billed it at:
//
//   Number(height_ft) finite and > 0        its own height
//   0 or NaN (absent, null, "", "0", "abc") follows the condition
//   negative or infinite                    impossible (see below)
//
// Load (`parseTakeoffDocument`) writes that state down explicitly and keeps
// the wall's saved quantities. Two records have no valid height to keep:
// an older height that is negative or infinite, and an "override" with no
// usable height. Load moves those to their condition's height, re-prices
// them and says so in a note. Anywhere else (`resolveWallHeight`) they are
// refused. Neither ever falls back to the condition's height in silence.
//
// New input goes through `parseWallHeight` below.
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
 * Read a NEW height (a wall's own, or a condition's) from input, in feet.
 *
 * Accepts a finite number >= 0, or text that is a plain unsigned decimal once
 * trimmed ("12", " 12.5 ", ".5"). Everything else is refused with `null`:
 * `null`, "", booleans, negatives, NaN, Infinity, and text that `Number()`
 * would happily read ("1e3", "0x10", "Infinity") but no estimator typed as a
 * height. `Number(null)` and `Number("")` are 0, which is exactly the
 * valid-looking zero this guard exists to stop.
 *
 * Text is checked again AFTER conversion: a well-formed string can still
 * convert to Infinity (hundreds of digits), or underflow to 0 when it states
 * a positive height. A typed positive height must never become a stated 0.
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
