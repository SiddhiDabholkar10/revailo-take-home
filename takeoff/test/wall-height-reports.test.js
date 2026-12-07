// Every report (readout, CSV, API, breakdown) quotes the height a wall was
// priced at and its source; plus the API's height inputs.
//
// By hand, from the demo drawing:
//   shp-wall-a  734.4 px at 18 px/ft = 40.8 LF; own height 0  -> 0 SF
//   shp-wall-b  554.4 px at 18 px/ft = 30.8 LF; own height 12 -> 369.6 SF
//   shp-wall-c  856.8 px at 36 px/ft = 23.8 LF; condition 9 ft -> 214.2 SF
// LF x height is not compared to SF: each is rounded on its own.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Session, UserError } from "../src/api.js";
import { resolveWallHeight } from "../src/pricing.js";
import { wallScheduleToCsv } from "../src/exportCsv.js";
import { measurementBreakdown } from "../src/rollup.js";
import { setWallHeight, changeConditionHeight, reassignCondition } from "../src/editing.js";

const here = dirname(fileURLToPath(import.meta.url));
const demo = () => JSON.parse(readFileSync(join(here, "../fixtures/demo-project.json"), "utf8"));
const load = (raw) => Session.load(JSON.parse(JSON.stringify(raw))).session;

const M_PER_FT = 0.3048;

const EXPECTED = {
  "shp-wall-a": { lf: 40.8, h: 0, source: "override", sf: 0 },
  "shp-wall-b": { lf: 30.8, h: 12, source: "override", sf: 369.6 },
  "shp-wall-c": { lf: 23.8, h: 9, source: "condition", sf: 214.2 },
};

/** The demo project with wall A at its own 0, wall B at its own 12, wall C following. */
const threeStates = (units) => {
  const raw = demo();
  if (units) raw.units = units;
  const session = load(raw);
  session.set_measurement_height({ shape_id: "shp-wall-a", height: 0 });
  session.set_measurement_height({ shape_id: "shp-wall-b", height: units === "metric" ? 12 * M_PER_FT : 12 });
  return session;
};

// -- every surface reports the height used, and its source -------------------

test("the API listing reports each wall's height as priced, and where it came from", () => {
  const session = threeStates();
  const cond = session.condition("c-wall");
  for (const row of session.list_measurements().filter((m) => m.measure_role === "surface_area")) {
    const want = EXPECTED[row.id];
    assert.deepEqual(
      { height_ft: row.height_ft, source: row.height_source },
      resolveWallHeight(session.shape(row.id), cond), `${row.id} agrees with the resolver`);
    assert.equal(row.height_ft, want.h, row.id);
    assert.equal(row.height_source, want.source, row.id);
    assert.deepEqual(row.computed, { area_sf: want.sf, perimeter_lf: want.lf }, row.id);
  }
});

test("the readout quotes the height a wall was priced at, and says whose height it is", () => {
  const byId = new Map(threeStates().list_measurements().map((m) => [m.id, m.describe]));
  assert.equal(byId.get("shp-wall-a"), "P-2 - 0.00 SF wall (40.80 LF x 0.00 ft, own height)");
  assert.equal(byId.get("shp-wall-b"), "P-2 - 369.60 SF wall (30.80 LF x 12.00 ft, own height)");
  assert.equal(byId.get("shp-wall-c"), "P-2 - 214.20 SF wall (23.80 LF x 9.00 ft, condition height)");
});

test("the line-by-line breakdown quotes the height used and its source", () => {
  const session = threeStates();
  const rows = measurementBreakdown(session.shapes, "c-wall", session.condition("c-wall"));
  for (const r of rows) {
    const want = EXPECTED[r.id];
    assert.deepEqual({ lf: r.lf, h: r.h, h_source: r.h_source, sf: r.sf },
      { lf: want.lf, h: want.h, h_source: want.source, sf: want.sf }, r.id);
  }
  assert.equal(rows.length, 3);
});

test("the CSV wall schedule quotes the height each wall was priced at, in a new last column for its source", () => {
  const session = threeStates();
  const [header, ...lines] = wallScheduleToCsv(session.shapes, session.conditions).split("\n");
  assert.equal(header, "Sheet,Finish,Label,Length LF,Height ft,Wall SF,Height source",
    "existing columns kept in order, the new one last");
  assert.deepEqual(lines, [
    "A101,P-2,101 Lobby,40.8,0,0,override",
    "A101,P-2,101 Lobby,30.8,12,369.6,override",
    "A102,P-2,201 Stair,23.8,9,214.2,condition",
  ]);
});

test("clearing a wall's height through the API puts every report back on the condition's", () => {
  const session = threeStates();
  session.clear_measurement_height({ shape_id: "shp-wall-b" });
  const row = session.list_measurements().find((m) => m.id === "shp-wall-b");
  assert.deepEqual([row.height_ft, row.height_source], [9, "condition"]);
  assert.equal(row.computed.area_sf, 277.2); // 30.8 x 9
  assert.match(row.describe, /30\.80 LF x 9\.00 ft, condition height/);
});

// -- metric -------------------------------------------------------------------

test("in a metric project the API takes metres, stores feet, and the CSV reports metres", () => {
  const session = load({ ...demo(), units: "metric" });
  session.set_measurement_height({ shape_id: "shp-wall-b", height: 2.4 });
  const ft = 2.4 / M_PER_FT; // 7.874 ft
  const w = session.shape("shp-wall-b");
  assert.equal(w.height_source, "override");
  assert.ok(Math.abs(w.height_ft - ft) < 1e-12, "stored in internal feet");
  assert.equal(w.computed.area_sf, 242.52); // 30.8 LF x 7.874 ft

  const row = session.list_measurements().find((m) => m.id === "shp-wall-b");
  assert.ok(Math.abs(row.height_ft - ft) < 1e-12, "the API's height_ft is in feet, as its name says");
  assert.equal(row.height_source, "override");

  const [header, ...lines] = wallScheduleToCsv(session.shapes, session.conditions, { units: "metric" }).split("\n");
  assert.equal(header, "Sheet,Finish,Label,Length m,Height m,Wall m2,Height source");
  // 30.8 LF = 9.39 m; 7.874 ft = 2.4 m; 242.52 SF = 22.53 m2
  assert.equal(lines[1], "A101,P-2,101 Lobby,9.39,2.4,22.53,override");

  // a condition height is taken in metres too
  session.set_condition_height({ condition_id: "c-wall", height: 3 });
  assert.ok(Math.abs(session.condition("c-wall").height_ft - 3 / M_PER_FT) < 1e-12);
  assert.equal(session.shape("shp-wall-c").computed.area_sf, 234.25); // 23.8 LF x 9.8425 ft
});

// -- the API's height inputs ----------------------------------------------------

const NOT_A_HEIGHT = [null, undefined, "", "  ", true, false, -1, NaN, Infinity,
  "1e3", "0x10", "Infinity", "12ft", "-3"];

test("set_measurement_height accepts 0 and plain numbers, and refuses anything else with a UserError", () => {
  const session = load(demo());
  assert.equal(session.set_measurement_height({ shape_id: "shp-wall-a", height: 0 }).computed.area_sf, 0);
  assert.equal(session.set_measurement_height({ shape_id: "shp-wall-a", height: "12" }).computed.area_sf, 489.6);
  for (const bad of NOT_A_HEIGHT) {
    assert.throws(() => session.set_measurement_height({ shape_id: "shp-wall-b", height: bad }),
      UserError, JSON.stringify(bad));
  }
  assert.equal(session.shape("shp-wall-b").height_source, "condition", "a refused height changes nothing");
  assert.throws(() => session.set_measurement_height({ shape_id: "shp-floor-a", height: 9 }), UserError,
    "only a wall carries a height");
});

test("set_condition_height accepts 0 and plain numbers, and refuses anything else with a UserError", () => {
  const session = load(demo());
  session.set_condition_height({ condition_id: "c-wall", height: "10" });
  assert.equal(session.condition("c-wall").height_ft, 10);
  for (const bad of NOT_A_HEIGHT) {
    assert.throws(() => session.set_condition_height({ condition_id: "c-wall", height: bad }),
      UserError, JSON.stringify(bad));
  }
  assert.equal(session.condition("c-wall").height_ft, 10, "a refused height changes nothing");
  session.set_condition_height({ condition_id: "c-wall", height: 0 });
  assert.equal(session.shape("shp-wall-c").computed.area_sf, 0);
});

const WALL = { sheet_id: "A101", condition_id: "c-wall", measure_role: "surface_area",
  verts_norm: [[0.10, 0.10], [0.40, 0.10]] }; // the same 40.8 LF as shp-wall-a

test("a committed wall is written down in an explicit height state, which survives save and load", () => {
  // [height_ft given, the state it is written as, the height it is priced at]
  for (const [given, source, h] of [[undefined, "condition", 9], ["12", "override", 12],
    [12, "override", 12], [0, "override", 0]]) {
    const label = `height_ft ${JSON.stringify(given)}`;
    const session = load(demo());
    const { id, computed } = session.commit_measurement(given === undefined ? { ...WALL } : { ...WALL, height_ft: given });
    assert.deepEqual(computed, { area_sf: +(40.8 * h).toFixed(2), perimeter_lf: 40.8 }, label);
    for (const [when, w] of [["committed", session.shape(id)], ["reloaded", load(session.save()).shape(id)]]) {
      assert.equal(w.height_source, source, `${label}, ${when}`);
      if (source === "condition") assert.equal("height_ft" in w, false, `${label}, ${when}`);
      else assert.equal(w.height_ft, h, `${label}, ${when}: a number`);
    }
  }
});

test("commit_measurement refuses a height that is not one, and a height on anything but a wall", () => {
  const session = load(demo());
  const before = session.shapes.length;
  for (const bad of NOT_A_HEIGHT.filter((v) => v !== undefined)) {
    assert.throws(() => session.commit_measurement({ ...WALL, height_ft: bad }), UserError, JSON.stringify(bad));
  }
  assert.throws(() => session.commit_measurement({
    sheet_id: "A101", condition_id: "c-floor", measure_role: "floor_area",
    verts_norm: [[0.6, 0.6], [0.7, 0.6], [0.7, 0.7]], height_ft: 9,
  }), UserError);
  assert.equal(session.shapes.length, before, "nothing refused was added");
  const floor = session.shape(session.commit_measurement({
    sheet_id: "A101", condition_id: "c-floor", measure_role: "floor_area",
    verts_norm: [[0.6, 0.6], [0.7, 0.6], [0.7, 0.7]],
  }).id);
  assert.equal("height_source" in floor, false, "only walls carry a height state");
});

// -- a height that overflows (metres to feet, or times a length) is refused -

const HUGE = Number.MAX_VALUE;

test("a height that would overflow is refused with a UserError at every API door, and nothing changes", () => {
  // in feet the wall area overflows; in metres the conversion to feet does
  for (const units of [undefined, "metric"]) {
    const session = load(units ? { ...demo(), units } : demo());
    const before = JSON.stringify(session.save());
    assert.throws(() => session.set_measurement_height({ shape_id: "shp-wall-a", height: HUGE }), UserError);
    assert.throws(() => session.set_condition_height({ condition_id: "c-wall", height: HUGE }), UserError);
    assert.throws(() => session.commit_measurement({ ...WALL, height_ft: HUGE }), UserError);
    assert.equal(JSON.stringify(session.save()), before, `${units || "imperial"}: nothing changed, nothing added`);
    for (const s of session.shapes) {
      for (const v of Object.values(s.computed || {})) assert.ok(Number.isFinite(v), `${s.id} stays finite`);
    }
  }
});

test("the editing layer never stores a wall quantity that is not finite", () => {
  const { session } = Session.load(demo());
  const wallA = session.shape("shp-wall-a");
  assert.throws(() => setWallHeight(wallA, HUGE, session.sheet("A101"), session.condition("c-wall")), RangeError);
  assert.throws(() => changeConditionHeight(session.conditions, session.shapes, "c-wall", HUGE, session.sheets),
    RangeError);
  const conditions = [...session.conditions, { id: "c-huge", finish_tag: "X", height_ft: HUGE }];
  assert.throws(() => reassignCondition(session.shape("shp-wall-c"), "c-huge", session.sheet("A102"), conditions),
    RangeError, "moving a wall onto a condition height too large to price");
});

// A condition nobody follows may hold a huge height; any later reprice that
// reaches it must refuse.

test("a later reprice that would reach a huge condition height is refused, and nothing changes", () => {
  // clearing a wall back onto the condition
  const session = load(demo());
  for (const id of ["shp-wall-a", "shp-wall-b", "shp-wall-c"]) {
    session.set_measurement_height({ shape_id: id, height: 10 });
  }
  session.set_condition_height({ condition_id: "c-wall", height: HUGE }); // nobody follows it yet
  const before = JSON.stringify(session.save());
  assert.throws(() => session.clear_measurement_height({ shape_id: "shp-wall-a" }), UserError);
  assert.equal(JSON.stringify(session.save()), before, "clear: nothing changed");

  // giving a sheet a scale, so its 0 LF follower suddenly has a length
  const unscaled = new Session({
    sheets: [{ sheet_id: "S", dims: { w: 1000, h: 1000 }, feet_per_px: null }],
    conditions: [{ id: "c", finish_tag: "P-1", height_ft: 9 }],
    shapes: [],
  });
  unscaled.commit_measurement({ sheet_id: "S", condition_id: "c", measure_role: "surface_area",
    verts_norm: [[0, 0], [0.3, 0]] }); // 0 LF until the sheet has a scale
  unscaled.set_condition_height({ condition_id: "c", height: HUGE }); // 0 LF x huge = 0: accepted
  const unscaledBefore = JSON.stringify(unscaled.save());
  assert.throws(() => unscaled.set_sheet_scale({ sheet_id: "S", label: "1/4\" = 1'-0\"" }), UserError);
  assert.equal(JSON.stringify(unscaled.save()), unscaledBefore, "the sheet keeps no scale and the wall stays at 0");
});

test("a saved file whose wall height cannot be priced loads with those walls unpriced, and says so", () => {
  // an older build billed 1e308 ft as an Infinity area, saved by JSON as null
  const raw = demo();
  raw.conditions.find((c) => c.id === "c-wall").height_ft = 1e308;
  for (const w of raw.shapes.filter((x) => x.measure_role === "surface_area")) {
    w.computed = { area_sf: null, perimeter_lf: w.computed.perimeter_lf };
  }
  const { session, notes } = Session.load(raw);
  for (const id of ["shp-wall-a", "shp-wall-b", "shp-wall-c"]) {
    assert.equal(session.shape(id).computed, undefined, `${id} is left unpriced`);
    assert.ok(notes.some((n) => n.includes(id)), `${id}: the operator is told`);
  }
  const totals = session.report().totals;
  for (const [k, v] of Object.entries(totals)) assert.ok(Number.isFinite(v), `total ${k} is finite`);
});

