// A reconciled cut-out keeps its parent's frozen pre-cut copy
// (`origin.parent_prev`) so deleting it can put the parent back "exactly"
// (editing.js). That copy carries quantities, and they are priced against the
// sheet's scale like any other: after a rescale, deleting the cut-out must
// restore the parent at the CURRENT scale.
//
// Worked by hand: demo parent shp-floor-b before its cut is 0.10 x 0.50 of a
// 2448 x 1584 px sheet = 244.8 x 792 px.
//   at 1/8" = 1'-0" (18 px/ft): 13.6 ft x 44 ft = 598.4 SF, 115.2 LF
//   at 1/4" = 1'-0" (36 px/ft):  6.8 ft x 22 ft = 149.6 SF,  57.6 LF

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Session } from "../src/api.js";
import { repriceSheet } from "../src/recalibrate.js";
import { deleteCutout } from "../src/editing.js";
import { scaleFromLabel } from "../src/scale.js";

const here = dirname(fileURLToPath(import.meta.url));
const demo = () => JSON.parse(readFileSync(join(here, "../fixtures/demo-project.json"), "utf8"));

const AT_EIGHTH = { area_sf: 598.4, perimeter_lf: 115.2 };
const AT_QUARTER = { area_sf: 149.6, perimeter_lf: 57.6 };
const QUARTER = '1/4" = 1\'-0"';

const restoredParent = (shapes) =>
  deleteCutout(shapes, "shp-cut-b").shapes.find((s) => s.id === "shp-floor-b").computed;

test("the demo cut-out's saved copy is priced at the sheet's own scale to begin with", () => {
  const { session } = Session.load(demo());
  assert.deepEqual(session.shape("shp-cut-b").origin.parent_prev.computed, AT_EIGHTH);
  assert.deepEqual(restoredParent(session.shapes), AT_EIGHTH);
});

test("after a rescale, deleting a cut-out restores its parent at the new scale", () => {
  const { session } = Session.load(demo());
  const sheet = session.sheet("A101");
  const onSheet = session.shapes.filter((s) => s.sheet_id === "A101");
  const to = scaleFromLabel(QUARTER).feet_per_px;
  for (const prev of [null, sheet.feet_per_px]) {
    const after = repriceSheet(onSheet, sheet.dims, to, session.conditions, prev);
    assert.deepEqual(restoredParent(after), AT_QUARTER, `old scale ${prev === null ? "unknown" : "known"}`);
  }
});

test("set_sheet_scale keeps the cut-out's saved copy at the sheet's scale", () => {
  const { session } = Session.load(demo());
  session.set_sheet_scale({ sheet_id: "A101", label: QUARTER });
  assert.deepEqual(session.shape("shp-cut-b").origin.parent_prev.computed, AT_QUARTER);
  assert.deepEqual(restoredParent(session.shapes), AT_QUARTER);
});

test("rescaling there and back restores the saved copy's original numbers, and its vertices never move", () => {
  const { session } = Session.load(demo());
  const before = structuredClone(session.shape("shp-cut-b").origin.parent_prev);
  session.set_sheet_scale({ sheet_id: "A101", label: QUARTER });
  session.set_sheet_scale({ sheet_id: "A101", label: '1/8" = 1\'-0"' });
  const after = session.shape("shp-cut-b").origin.parent_prev;
  assert.deepEqual(after.verts_norm, before.verts_norm);
  assert.deepEqual(after.computed, AT_EIGHTH);
  assert.deepEqual(restoredParent(session.shapes), AT_EIGHTH);
});

// -- a file saved by the old build after a rescale ---------------------------
// The old build re-priced every shape on a rescale but left the saved copy at
// the old scale. Re-pricing that copy at load changes a SAVED number (it is
// written on the next save), though no reported number moves: a stated
// exception, so load says so.

/** The demo, rescaled to 1/4" and saved, with the copy left at 1/8" as the old build did. */
const staleFile = () => {
  const { session } = Session.load(demo());
  session.set_sheet_scale({ sheet_id: "A101", label: QUARTER });
  const raw = JSON.parse(JSON.stringify(session.save()));
  raw.shapes.find((s) => s.id === "shp-cut-b").origin.parent_prev.computed = { ...AT_EIGHTH };
  return raw;
};

test("loading a file with a stale saved copy leaves the current report unchanged", () => {
  const raw = staleFile();
  const asSaved = new Session({
    projectName: raw.project_name, sheets: raw.sheets, conditions: raw.conditions, shapes: raw.shapes,
  }).report();
  const { session } = Session.load(raw);
  assert.deepEqual(session.report(), asSaved);
});

test("loading a file with a stale saved copy re-prices it and says so", () => {
  const { session, notes } = Session.load(staleFile());
  assert.deepEqual(session.shape("shp-cut-b").origin.parent_prev.computed, AT_QUARTER);
  const note = notes.find((n) => n.includes("shp-cut-b"));
  assert.ok(note, "the operator is told");
  assert.match(note, /shp-floor-b/);
  assert.match(note, /598\.4/);
  assert.match(note, /149\.6/);
  // the repaired copy is what the next save writes
  const saved = session.save().shapes.find((s) => s.id === "shp-cut-b");
  assert.deepEqual(saved.origin.parent_prev.computed, AT_QUARTER);
});

test("after loading a stale file, deleting the cut-out restores the parent at the current scale", () => {
  const { session } = Session.load(staleFile());
  assert.deepEqual(restoredParent(session.shapes), AT_QUARTER);
});

test("a file whose saved copy is already current loads with no note", () => {
  const { session } = Session.load(demo());
  session.set_sheet_scale({ sheet_id: "A101", label: QUARTER });
  const { notes } = Session.load(JSON.parse(JSON.stringify(session.save())));
  assert.deepEqual(notes, []);
});

test("a saved copy that cannot be priced loads unpriced, so deleting the cut-out restores no stale area", () => {
  // A copy whose outline is absurd (a coordinate of 1e300) cannot be priced
  // to a finite area. Its saved 598.4 SF must not come back on delete.
  const raw = demo();
  const snap = raw.shapes.find((s) => s.id === "shp-cut-b").origin.parent_prev;
  snap.verts_norm = [[0, 0], [1e300, 0], [1e300, 1e300], [0, 1e300]];
  const { session, notes } = Session.load(raw);

  assert.equal(session.shape("shp-cut-b").origin.parent_prev.computed, undefined, "the copy is unpriced");
  const note = notes.find((n) => n.includes("shp-cut-b"));
  assert.ok(note, "the operator is told");
  assert.match(note, /shp-floor-b/);
  assert.match(note, /unpriced/);

  const { shapes } = deleteCutout(session.shapes, "shp-cut-b");
  assert.equal(shapes.find((s) => s.id === "shp-floor-b").computed, undefined, "the parent comes back unpriced");
  const after = new Session({ sheets: session.sheets, conditions: session.conditions, shapes }).report();
  const lvt = after.conditions.find((c) => c.finish_tag === "LVT-1");
  // only the Lobby floor (1256.64) less its deduct (28.72) remain priced
  assert.equal(lvt.floor_sf, 1227.92);
  for (const [k, v] of Object.entries(after.totals)) assert.ok(Number.isFinite(v), `total ${k} is finite`);
});
