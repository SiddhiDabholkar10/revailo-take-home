// Persistence: the saved takeoff document.
//
// A saved file is the project. It is read back by this engine, by the agent
// API, and by other people's tooling, so the key set is a contract: additive,
// omit-when-empty, and stable. `TAKEOFF_SCHEMA` is its first key.
//
// Two rules that have cost us before:
//   1. Round-tripping must not change a number. Save then load then roll up
//      has to produce exactly what rolling up produced before the save.
//   2. A file written by an older build must load without its quantities
//      moving. Fields gained since are absent, not wrong.

import { TAKEOFF_SCHEMA } from "./constants.js";
import { priceShape, needsMetrics } from "./pricing.js";
import { priceParentSnapshot } from "./recalibrate.js";
import { repairConditionMultipliers } from "./multiplier.js";
import { validateShape, validateCondition, parseWallHeight } from "./model.js";
import { isFiniteNum } from "./num.js";

/** The condition keys a saved document carries. */
const CONDITION_KEYS = [
  "id", "finish_tag", "color", "fill", "hatch", "multiplier", "waste_pct",
  "height_ft", "rise_ft", "drop_ft", "thickness_in", "materials", "created_at",
];

/** The shape keys a saved document carries. */
const SHAPE_KEYS = [
  "id", "sheet_id", "condition_id", "measure_role", "verts_norm",
  "verts_norm_voids", "computed", "label", "height_ft", "height_source",
  "rise_ft", "drop_ft", "cuts_shape_id", "origin",
];

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
};

/** Serialize the in-memory project into the saved document shape. */
export function buildTakeoffDocument({
  projectName = "",
  units,
  sheets = [],
  conditions = [],
  shapes = [],
} = {}) {
  return {
    schema: TAKEOFF_SCHEMA,
    project_name: projectName,
    ...(units === "metric" ? { units: "metric" } : {}),
    sheets: sheets.map((s) => ({
      sheet_id: s.sheet_id,
      dims: { w: s.dims.w, h: s.dims.h },
      feet_per_px: s.feet_per_px ?? null,
      ...(s.scale_source ? { scale_source: s.scale_source } : {}),
      ...(s.scale_confirmed === false ? { scale_confirmed: false } : {}),
    })),
    conditions: conditions.map((c) => pick(c, CONDITION_KEYS)),
    shapes: shapes.map((s) => pick(s, SHAPE_KEYS)),
  };
}

/**
 * Read a saved document back.
 *
 * @returns {{ doc: object, notes: string[] }} `notes` carries anything the
 *   operator has to be told about -- a repaired value, a dropped record.
 */
export function parseTakeoffDocument(raw) {
  const notes = [];
  if (!raw || typeof raw !== "object") {
    return { doc: emptyDocument(), notes: ["File is not a takeoff document."] };
  }
  if (raw.schema !== TAKEOFF_SCHEMA) {
    notes.push(`Unexpected schema "${raw.schema}" - loading anyway.`);
  }

  const sheets = (raw.sheets || []).map((s) => ({
    sheet_id: s.sheet_id,
    dims: { w: Number(s.dims?.w) || 0, h: Number(s.dims?.h) || 0 },
    feet_per_px: s.feet_per_px ?? null,
    scale_source: s.scale_source,
    scale_confirmed: s.scale_confirmed !== false,
  }));

  const { conditions, repaired } = repairConditionMultipliers(
    (raw.conditions || []).map((c) => pick(c, CONDITION_KEYS)),
  );
  if (repaired.length) {
    notes.push(`Repaired ${repaired.length} condition multiplier(s).`);
  }
  for (const c of conditions) {
    const errs = validateCondition(c);
    if (errs.length) notes.push(`Condition ${c?.id}: ${errs.join("; ")}`);
  }

  const shapes = [];
  for (const s of raw.shapes || []) {
    const kept = pick(s, SHAPE_KEYS);
    const errs = validateShape(kept);
    if (errs.length) {
      notes.push(`Dropped a measurement: ${errs.join("; ")}`);
      continue;
    }
    shapes.push(kept);
  }

  const condById = new Map(conditions.map((c) => [c?.id, c]));
  const sheetById = new Map(sheets.map((s) => [s.sheet_id, s]));
  const settled = shapes.map((s) =>
    s.measure_role === "surface_area"
      ? settleWallHeight(s, sheetById.get(s.sheet_id), condById.get(s.condition_id), notes)
      : s,
  );

  return {
    doc: {
      schema: TAKEOFF_SCHEMA,
      project_name: raw.project_name || "",
      units: raw.units === "metric" ? "metric" : undefined,
      sheets,
      conditions,
      shapes: settled,
    },
    notes,
  };
}

/**
 * Give a loaded wall an explicit height state ("Wall height" in model.js),
 * keeping its saved numbers. An older wall (no `height_source`) is read as
 * the old pricer billed it; a stored value that was not a plain number
 * ("12", "abc", true) adds a note, an absent one does not.
 *
 * Repaired, each with a note:
 *   - an impossible older height, or an "override" with no usable height:
 *     follows its condition, re-priced from its vertices;
 *   - a follower with a stray height and an area that does not match its
 *     condition's height: re-priced.
 * On a sheet with no scale these load unpriced (no `computed`), so the
 * doubtful area stays out of every total until a scale is set.
 */
function settleWallHeight(shape, sheet, cond, notes) {
  const { height_ft: stored, height_source: src, ...rest } = shape;
  const where = `Wall ${shape.id} on ${shape.sheet_id} (${cond?.finish_tag || shape.condition_id})`;
  const follows = { ...rest, height_source: "condition" };

  if (src === "condition") {
    if (stored === undefined) return follows;
    return checkStrayHeight(follows, stored, sheet, cond, where, notes);
  }

  if (src === "override") {
    const own = parseWallHeight(stored);
    if (own !== null) return { ...rest, height_source: "override", height_ft: own };
    return repairToCondition(follows, stored, sheet, cond, where, notes);
  }

  // An older record (validateShape refused any other source).
  const v = Number(stored);
  const plain = stored === undefined || stored === null || stored === "" || typeof stored === "number";
  if (!v) {
    if (!plain) {
      notes.push(`${where}: saved height ${JSON.stringify(stored)} is not a number; it follows ` +
        `its condition's height, as it always has. Its quantities are unchanged.`);
    }
    return follows;
  }
  if (Number.isFinite(v) && v > 0) {
    if (!plain) {
      notes.push(`${where}: saved height ${JSON.stringify(stored)} read as its own height of ` +
        `${v} ft, as it always has. Its quantities are unchanged.`);
    }
    return { ...rest, height_source: "override", height_ft: v };
  }
  return repairToCondition(follows, stored, sheet, cond, where, notes);
}

/** A wall with no `computed`: not yet priced, so it adds nothing to a total. */
const unpriced = ({ computed: _computed, ...rest }) => rest;

/**
 * Price a shape during load, or `null` if `priceShape` refuses it: a load
 * cannot refuse a file, so the caller leaves the shape unpriced.
 */
function priceAtLoad(shape, sheet, cond, notes) {
  try {
    return priceShape(shape, sheet.dims, sheet.feet_per_px, cond);
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    notes.push(`${e.message} It is left unpriced (out of every total).`);
    return null;
  }
}

const NO_SCALE = "its sheet has no scale yet, so the wall is left unpriced (out of every " +
  "total) until one is set";

/** Move a wall with no valid height onto its condition's, with a note. */
function repairToCondition(follows, stored, sheet, cond, where, notes) {
  const oldArea = JSON.stringify(follows.computed?.area_sf ?? null);
  const what = `${where}: saved height ${JSON.stringify(stored)} is not a usable wall height. ` +
    `It now follows its condition's height (${Number(cond?.height_ft) || 0} ft)`;
  if (!sheet || !sheet.feet_per_px) {
    notes.push(`${what}; its saved area ${oldArea} SF is not used, and ${NO_SCALE}. ` +
      `Confirm or set this wall's height.`);
    return unpriced(follows);
  }
  const computed = priceAtLoad(follows, sheet, cond, notes);
  if (computed === null) return unpriced(follows);
  notes.push(`${what}: wall area ${oldArea} SF -> ${computed.area_sf} SF. ` +
    `Confirm or set this wall's height.`);
  return { ...follows, computed };
}

/**
 * A follower that also carries a height of its own. The height is dropped;
 * the saved quantities are kept only if they are what the wall measures now
 * (its condition-height price, or 0 LF / 0 SF on an unscaled sheet).
 */
function checkStrayHeight(follows, stored, sheet, cond, where, notes) {
  const saved = follows.computed;
  if (!saved || saved.area_sf == null || saved.perimeter_lf == null) return follows; // healed later
  const scaled = Boolean(sheet && sheet.feet_per_px);
  const fresh = scaled
    ? priceAtLoad(follows, sheet, cond, notes)
    : { area_sf: 0, perimeter_lf: 0 }; // what any wall measures without a scale
  if (fresh === null) return unpriced(follows);
  if (fresh.area_sf === saved.area_sf && fresh.perimeter_lf === saved.perimeter_lf) return follows;
  const what = `${where} was saved as following its condition but also carried a height of ` +
    `its own (${JSON.stringify(stored)})`;
  if (!scaled) {
    notes.push(`${what}. Its saved ${saved.perimeter_lf} LF, ${saved.area_sf} SF cannot be ` +
      `checked: ${NO_SCALE}.`);
    return unpriced(follows);
  }
  notes.push(`${what}; its saved area ${saved.area_sf} SF does not match its condition's height ` +
    `(${Number(cond?.height_ft) || 0} ft). Re-priced: ${fresh.perimeter_lf} LF, ` +
    `${fresh.area_sf} SF. Confirm this wall.`);
  return { ...follows, computed: fresh };
}

export function emptyDocument() {
  return {
    schema: TAKEOFF_SCHEMA,
    project_name: "",
    units: undefined,
    sheets: [],
    conditions: [],
    shapes: [],
  };
}

/**
 * Load-time heal. A shape that ARRIVES without `computed` -- an import that
 * carried geometry only -- draws fine but reads as 0 in every summer and
 * silently zeroes its condition's totals. Price those, and only those.
 *
 * A wall with only part of its quantities is re-measured in full, not
 * patched (a fresh length beside an old area would contradict itself), with
 * a note.
 *
 * @returns {{ shapes: any[], healed: number, notes: string[] }}
 */
export function healDocument(doc) {
  const sheetById = new Map((doc.sheets || []).map((s) => [s.sheet_id, s]));
  const condById = new Map((doc.conditions || []).map((c) => [c.id, c]));
  const notes = [];
  let healed = 0;
  const shapes = (doc.shapes || []).map((s) => {
    const sheet = sheetById.get(s.sheet_id);
    const cond = condById.get(s.condition_id);
    const was = s.computed || {};
    const partialWall = s.measure_role === "surface_area" &&
      (was.area_sf != null || was.perimeter_lf != null) &&
      !(isFiniteNum(was.area_sf) && isFiniteNum(was.perimeter_lf));
    const tooFewPoints = (s.verts_norm?.length || 0) < 2;
    const scaled = Boolean(sheet && sheet.feet_per_px);

    // Cannot be re-measured (no scale, or too few points): left unpriced so
    // half a record never reaches a total.
    if (partialWall && (tooFewPoints || !scaled)) {
      const why = tooFewPoints
        ? "it has fewer than two points, so it cannot be measured; it is left unpriced " +
          "(out of every total) until it is redrawn"
        : "its sheet has no scale yet, so the wall is left unpriced (out of every total) " +
          "until one is set";
      notes.push(
        `Wall ${s.id} on ${s.sheet_id} (${cond?.finish_tag || s.condition_id}) was saved with ` +
        `only part of its quantities (${JSON.stringify(was.area_sf ?? null)} SF, ` +
        `${JSON.stringify(was.perimeter_lf ?? null)} LF), and ${why}.`,
      );
      const { computed: _computed, ...rest } = s;
      return rest;
    }
    if (!needsMetrics(s) || !scaled) return s;
    const computed = priceAtLoad(s, sheet, cond, notes);
    if (computed === null) {
      const { computed: _computed, ...rest } = s;
      return rest;
    }
    healed += 1;
    if (partialWall) {
      notes.push(
        `Wall ${s.id} on ${s.sheet_id} (${cond?.finish_tag || s.condition_id}) was saved with ` +
        `only part of its quantities (${JSON.stringify(was.area_sf ?? null)} SF, ` +
        `${JSON.stringify(was.perimeter_lf ?? null)} LF). Re-measured from its drawing: ` +
        `${computed.perimeter_lf} LF, ${computed.area_sf} SF. Confirm this wall.`,
      );
    }
    return { ...s, computed };
  });
  return { shapes: settleCutoutSnapshots(shapes, sheetById, condById, notes), healed, notes };
}

/**
 * Re-price any cut-out's parent snapshot that disagrees with its sheet's
 * current scale (older builds left it stale on a rescale), so deleting the
 * cut-out restores the parent correctly. This changes a saved number, though
 * no reported one, so each repair is noted with old and new quantities. A
 * snapshot that cannot be priced is left unpriced.
 */
function settleCutoutSnapshots(shapes, sheetById, condById, notes) {
  const byId = new Map(shapes.map((s) => [s.id, s]));
  return shapes.map((s) => {
    const snap = s.origin?.parent_prev;
    const parent = snap && byId.get(s.cuts_shape_id);
    const sheet = sheetById.get(s.sheet_id);
    if (!snap || !parent || !sheet || !sheet.feet_per_px) return s;
    let fresh;
    try {
      fresh = priceParentSnapshot(snap, parent, sheet.dims, sheet.feet_per_px,
        condById.get(parent.condition_id));
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      // Untrusted and unpriceable: leave it unpriced, never stale.
      notes.push(`Cut-out ${s.id}: its saved copy of parent ${parent.id} cannot be priced ` +
        `(${e.message}) The copy is left unpriced, so deleting the cut-out leaves ${parent.id} ` +
        `unpriced (out of every total) until it is redrawn.`);
      const { computed: _stale, ...unpricedSnap } = snap;
      return { ...s, origin: { ...s.origin, parent_prev: unpricedSnap } };
    }
    const old = snap.computed || {};
    if (old.area_sf === fresh.area_sf && old.perimeter_lf === fresh.perimeter_lf) return s;
    notes.push(
      `Cut-out ${s.id} on ${s.sheet_id}: its saved copy of parent ${parent.id} (kept so deleting ` +
      `the cut-out can restore it) was priced at another scale ` +
      `(${JSON.stringify(old.area_sf ?? null)} SF, ${JSON.stringify(old.perimeter_lf ?? null)} LF). ` +
      `Re-priced at this sheet's scale: ${fresh.area_sf} SF, ${fresh.perimeter_lf} LF. ` +
      `No reported quantity changes.`,
    );
    return { ...s, origin: { ...s.origin, parent_prev: { ...snap, computed: fresh } } };
  });
}

/** Serialize to the JSON text that actually lands on disk. */
export const toJson = (doc) => JSON.stringify(doc, null, 2);

/** Parse JSON text from disk and run it through `parseTakeoffDocument`. */
export function fromJson(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { doc: emptyDocument(), notes: [`Could not parse the file: ${e.message}`] };
  }
  return parseTakeoffDocument(raw);
}
