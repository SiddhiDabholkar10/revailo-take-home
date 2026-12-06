// Recalibration contract (task brief: "Changing a sheet's scale changes what
// its measurements are worth, and nothing else. No vertex moves."; "Geometry
// is the source of truth, not the quantities.")
//
// After any change of scale, every measurement on the sheet must be worth
// exactly what its unchanged vertices are worth at the new scale: the same
// numbers a fresh `priceShape` gives. That has to hold whichever way the
// reprice is reached, including when the previous scale is known.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { repriceSheet } from "../src/recalibrate.js";
import { priceShape } from "../src/pricing.js";
import { Session } from "../src/api.js";

const here = dirname(fileURLToPath(import.meta.url));
const demo = () => JSON.parse(readFileSync(join(here, "../fixtures/demo-project.json"), "utf8"));

const dims = { w: 1000, h: 1000 };
const conditions = [
  { id: "c-floor", finish_tag: "LVT-1" },
  { id: "c-wall", finish_tag: "P-2", height_ft: 9 },
  { id: "c-base", finish_tag: "RB-1", thickness_in: 4 },
  { id: "c-run", finish_tag: "HR-1", rise_ft: 2, drop_ft: 8 },
];
const condOf = (s) => conditions.find((c) => c.id === s.condition_id);
const priced = (s, fpp) => ({ ...s, computed: priceShape(s, dims, fpp, condOf(s)) });

/** One of every dimensional kind, plus a count, priced at `fpp`. */
const sheetShapes = (fpp) => [
  { id: "floor", condition_id: "c-floor", measure_role: "floor_area",
    verts_norm: [[0.1, 0.1], [0.3, 0.1], [0.3, 0.2], [0.1, 0.2]] },
  { id: "voided", condition_id: "c-floor", measure_role: "floor_area",
    verts_norm: [[0.4, 0.4], [0.6, 0.4], [0.6, 0.6], [0.4, 0.6]],
    verts_norm_voids: [[[0.45, 0.45], [0.5, 0.45], [0.5, 0.5], [0.45, 0.5]]] },
  { id: "deduct", condition_id: "c-floor", measure_role: "deduct",
    verts_norm: [[0.12, 0.12], [0.15, 0.12], [0.15, 0.17], [0.12, 0.17]] },
  { id: "follower", condition_id: "c-wall", measure_role: "surface_area",
    height_source: "condition", verts_norm: [[0.1, 0.3], [0.4, 0.3]] },
  { id: "own12", condition_id: "c-wall", measure_role: "surface_area",
    height_source: "override", height_ft: 12, verts_norm: [[0.1, 0.35], [0.37, 0.35]] },
  { id: "own0", condition_id: "c-wall", measure_role: "surface_area",
    height_source: "override", height_ft: 0, verts_norm: [[0.1, 0.4], [0.33, 0.4]] },
  { id: "base", condition_id: "c-base", measure_role: "linear",
    verts_norm: [[0.1, 0.5], [0.4, 0.5], [0.4, 0.7]] },
  { id: "homerun", condition_id: "c-run", measure_role: "linear",
    verts_norm: [[0.1, 0.8], [0.5, 0.8]] },
  { id: "count", condition_id: "c-base", measure_role: "count", verts_norm: [[0.5, 0.5]] },
].map((s) => priced({ sheet_id: "S1", ...s }, fpp));

const assertWorthFreshPrice = (after, fpp, how) => {
  for (const s of after) {
    assert.deepEqual(s.computed, priceShape(s, dims, fpp, condOf(s)),
      `${s.id} (${how}) is worth what its vertices are worth at the new scale`);
  }
};

test("after a rescale every measurement is worth a fresh price, with or without the old scale", () => {
  for (const [from, to] of [[0.1, 0.2], [0.1, 0.05], [0.1, 0.0731], [0.0347, 0.1]]) {
    const before = sheetShapes(from);
    assertWorthFreshPrice(repriceSheet(before, dims, to, conditions), to, `${from}->${to}, old scale unknown`);
    assertWorthFreshPrice(repriceSheet(before, dims, to, conditions, from), to, `${from}->${to}, old scale known`);
  }
});

test("doubling the scale quadruples a floor area even when the old scale is known", () => {
  const [floor] = sheetShapes(0.1);
  assert.equal(floor.computed.area_sf, 200); // 200 px x 100 px at 0.1 = 20 ft x 10 ft
  const [after] = repriceSheet([floor], dims, 0.2, conditions, 0.1);
  assert.equal(after.computed.area_sf, 800);
  assert.equal(after.computed.perimeter_lf, 120);
});

test("a run's vertical legs are not measured off the drawing and do not rescale", () => {
  const run = sheetShapes(0.1).find((s) => s.id === "homerun");
  assert.deepEqual(run.computed, { perimeter_lf: 50, area_sf: 0, plan_lf: 40, vertical_lf: 10 });
  const [after] = repriceSheet([run], dims, 0.2, conditions, 0.1);
  // the plan length doubles, the 2 ft rise and 8 ft drop do not
  assert.deepEqual(after.computed, { perimeter_lf: 90, area_sf: 0, plan_lf: 80, vertical_lf: 10 });
});

test("a rescale re-measures a short wall from its vertices, not from its rounded cache", () => {
  // 12.34 px at 0.1 ft/px = 1.234 LF, cached as 1.23 LF and 11.11 SF at 9 ft.
  const w = priced({ id: "short", sheet_id: "S1", condition_id: "c-wall", measure_role: "surface_area",
    height_source: "condition", verts_norm: [[0, 0], [0.01234, 0]] }, 0.1);
  assert.deepEqual(w.computed, { area_sf: 11.11, perimeter_lf: 1.23 });
  const [after] = repriceSheet([w], dims, 0.2, conditions, 0.1);
  // 2.468 LF -> 2.47; 2.468 x 9 = 22.212 -> 22.21
  assert.deepEqual(after.computed, { area_sf: 22.21, perimeter_lf: 2.47 });
});

test("a rescale changes lengths but never a stated height or its source", () => {
  const after = repriceSheet(sheetShapes(0.1), dims, 0.2, conditions, 0.1);
  const own12 = after.find((s) => s.id === "own12");
  const own0 = after.find((s) => s.id === "own0");
  const follower = after.find((s) => s.id === "follower");
  assert.deepEqual([own12.height_source, own12.height_ft], ["override", 12]);
  assert.deepEqual([own0.height_source, own0.height_ft], ["override", 0]);
  assert.equal(follower.height_source, "condition");
  assert.equal("height_ft" in follower, false);
  assert.equal(own0.computed.area_sf, 0, "a stated 0 stays zero area at any scale");
  assert.equal(own0.computed.perimeter_lf, 46); // 230 px at 0.2
  assert.equal(own12.computed.area_sf, 54 * 12); // 270 px at 0.2 = 54 LF
});

test("no vertex moves and a count is untouched by a rescale", () => {
  const before = sheetShapes(0.1);
  const after = repriceSheet(before, dims, 0.2, conditions, 0.1);
  after.forEach((s, i) => assert.deepEqual(s.verts_norm, before[i].verts_norm));
  assert.equal(after.find((s) => s.id === "count"), before.find((s) => s.id === "count"));
});

// -- through the agent API, which always knows the old scale ----------------

test("set_sheet_scale leaves every measurement worth its fresh price", () => {
  const { session } = Session.load(demo());
  session.set_sheet_scale({ sheet_id: "A101", label: '1/4" = 1\'-0"' });
  const sheet = session.sheet("A101");
  const condById = new Map(session.conditions.map((c) => [c.id, c]));
  for (const s of session.shapes.filter((x) => x.sheet_id === "A101")) {
    assert.deepEqual(s.computed, priceShape(s, sheet.dims, sheet.feet_per_px, condById.get(s.condition_id)),
      `${s.id} after set_sheet_scale`);
  }
  // Worked by hand: the Lobby is 0.30 x 0.35 of a 2448 x 1584 px sheet,
  // 734.4 x 554.4 px. At 1/4" = 1'-0" (36 px per foot) that is 20.4 ft x
  // 15.4 ft = 314.16 SF. The broken shortcut gave 628.32.
  assert.equal(session.shape("shp-floor-a").computed.area_sf, 314.16);
});

test("rescaling a sheet there and back through the API restores every number exactly", () => {
  const { session } = Session.load(demo());
  const before = session.shapes.map((s) => ({ id: s.id, computed: s.computed }));
  session.set_sheet_scale({ sheet_id: "A101", label: '1/4" = 1\'-0"' });
  session.set_sheet_scale({ sheet_id: "A101", label: '3/32" = 1\'-0"' });
  session.set_sheet_scale({ sheet_id: "A101", label: '1/8" = 1\'-0"' });
  assert.deepEqual(session.shapes.map((s) => ({ id: s.id, computed: s.computed })), before);
});
