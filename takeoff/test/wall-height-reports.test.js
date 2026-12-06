// Reporting a wall's height (task brief: "Anything that reports a wall - the
// readout text, the CSV wall schedule, the agent tool surface, the
// line-by-line breakdown - reports the height the wall was actually measured
// at, and can say whether that height came from the condition or from the
// wall.") and the agent API's height inputs.
//
// Expected numbers are worked by hand from the demo drawing, never read back
// from the code:
//   shp-wall-a  734.4 px at 18 px/ft = 40.8 LF; own height 0  -> 0 SF
//   shp-wall-b  554.4 px at 18 px/ft = 30.8 LF; own height 12 -> 369.6 SF
//   shp-wall-c  856.8 px at 36 px/ft = 23.8 LF; condition 9 ft -> 214.2 SF
// Displayed LF x height is NOT compared to displayed SF: each is rounded on
// its own. Each surface's height and source are compared to the resolver, and
// its area to the hand-worked price.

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

test("the CSV wall schedule keeps its columns in order and appends the height source", () => {
  const [header] = wallScheduleToCsv([], []).split("\n");
  assert.equal(header, "Sheet,Finish,Label,Length LF,Height ft,Wall SF,Height source");
});

test("the CSV wall schedule quotes the height each wall was priced at", () => {
  const session = threeStates();
  const lines = wallScheduleToCsv(session.shapes, session.conditions).split("\n").slice(1);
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
});

test("in a metric project a condition height is taken in metres", () => {
  const session = load({ ...demo(), units: "metric" });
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

test("a wall committed without a height is written down as following its condition, and stays so", () => {
  const session = load(demo());
  const { id, computed } = session.commit_measurement({ ...WALL });
  assert.deepEqual(computed, { area_sf: 367.2, perimeter_lf: 40.8 });
  const made = session.shape(id);
  assert.equal(made.height_source, "condition");
  assert.equal("height_ft" in made, false);
  const back = load(session.save()).shape(id);
  assert.equal(back.height_source, "condition");
  assert.equal("height_ft" in back, false);
});

test("a wall committed with a height keeps it as its own, as a number, through save and load", () => {
  for (const [given, h] of [["12", 12], [12, 12], [0, 0]]) {
    const session = load(demo());
    const { id, computed } = session.commit_measurement({ ...WALL, height_ft: given });
    assert.deepEqual(computed, { area_sf: +(40.8 * h).toFixed(2), perimeter_lf: 40.8 }, JSON.stringify(given));
    const back = load(session.save()).shape(id);
    assert.deepEqual([back.height_source, back.height_ft], ["override", h], JSON.stringify(given));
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

// -- a height must give finite quantities ----------------------------------
// A finite height can still be unusable: converting metres to feet, or
// multiplying by a wall's length, can overflow to Infinity. Such a height is
// refused, and nothing changes.

const HUGE = Number.MAX_VALUE;

test("a metric height that overflows when converted to feet is refused with a UserError", () => {
  const session = load({ ...demo(), units: "metric" });
  const before = JSON.stringify(session.save());
  assert.throws(() => session.set_measurement_height({ shape_id: "shp-wall-a", height: HUGE }), UserError);
  assert.throws(() => session.set_condition_height({ condition_id: "c-wall", height: HUGE }), UserError);
  assert.equal(JSON.stringify(session.save()), before, "nothing changed");
});

test("a height whose wall area would overflow is refused with a UserError at every API door", () => {
  const session = load(demo());
  const before = JSON.stringify(session.save());
  assert.throws(() => session.set_measurement_height({ shape_id: "shp-wall-a", height: HUGE }), UserError);
  assert.throws(() => session.set_condition_height({ condition_id: "c-wall", height: HUGE }), UserError);
  assert.throws(() => session.commit_measurement({ ...WALL, height_ft: HUGE }), UserError);
  assert.equal(JSON.stringify(session.save()), before, "nothing changed, nothing added");
  for (const s of session.shapes) {
    for (const v of Object.values(s.computed || {})) assert.ok(Number.isFinite(v), `${s.id} stays finite`);
  }
});

test("the editing layer never stores a wall quantity that is not finite", () => {
  const { session } = Session.load(demo());
  const wallA = session.shape("shp-wall-a");
  assert.throws(() => setWallHeight(wallA, HUGE, session.sheet("A101"), session.condition("c-wall")), RangeError);
  assert.throws(() => changeConditionHeight(session.conditions, session.shapes, "c-wall", HUGE, session.sheets),
    RangeError);
});

// A condition with no following walls can hold a huge height, because there
// is nothing to price when it is set. Every LATER reprice that would reach it
// must refuse, whichever door it comes through.

test("clearing a wall onto a condition height too large to price is refused, and nothing changes", () => {
  const session = load(demo());
  for (const id of ["shp-wall-a", "shp-wall-b", "shp-wall-c"]) {
    session.set_measurement_height({ shape_id: id, height: 10 });
  }
  session.set_condition_height({ condition_id: "c-wall", height: HUGE }); // nobody follows it yet
  const before = JSON.stringify(session.save());
  assert.throws(() => session.clear_measurement_height({ shape_id: "shp-wall-a" }), UserError);
  assert.equal(JSON.stringify(session.save()), before);
});

test("scaling a sheet whose follower would price at a huge condition height is refused, and nothing changes", () => {
  const session = new Session({
    sheets: [{ sheet_id: "S", dims: { w: 1000, h: 1000 }, feet_per_px: null }],
    conditions: [{ id: "c", finish_tag: "P-1", height_ft: 9 }],
    shapes: [],
  });
  session.commit_measurement({ sheet_id: "S", condition_id: "c", measure_role: "surface_area",
    verts_norm: [[0, 0], [0.3, 0]] }); // 0 LF until the sheet has a scale
  session.set_condition_height({ condition_id: "c", height: HUGE }); // 0 LF x huge = 0: accepted
  const before = JSON.stringify(session.save());
  assert.throws(() => session.set_sheet_scale({ sheet_id: "S", label: "1/4\" = 1'-0\"" }), UserError);
  assert.equal(JSON.stringify(session.save()), before, "the sheet keeps no scale and the wall stays at 0");
});

test("the editing layer refuses to move a wall onto a condition height too large to price", () => {
  const { session } = Session.load(demo());
  const conditions = [...session.conditions, { id: "c-huge", finish_tag: "X", height_ft: HUGE }];
  assert.throws(() => reassignCondition(session.shape("shp-wall-c"), "c-huge", session.sheet("A102"), conditions),
    RangeError);
});

test("a saved file whose wall height cannot be priced loads with those walls unpriced, and says so", () => {
  // an older build billed a 1e308 ft condition height as an Infinity area, which JSON saved as null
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

