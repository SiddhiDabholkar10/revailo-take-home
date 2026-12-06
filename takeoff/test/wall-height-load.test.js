// Saving and loading a wall's height (task brief: "A project saved with any of
// this and loaded again has the same numbers"; "A project saved by an older
// build ... loads without its numbers moving").
//
// No build before this one saved `height_source`, so EVERY wall in every
// existing file is an older record. An older wall means what the old pricer,
// `Number(height_ft) || condition`, billed it at. The only records whose
// numbers may move on load are the stated exceptions, each with a note:
//   E1  an older wall whose height reads negative or infinite
//   E2  an "override" with no usable height
//   E3  a wall saved with only part of its quantities
//
// Hand-worked numbers: demo wall shp-wall-a is 734.4 px on sheet A101 at
// 1/8" = 1'-0" (18 px per foot), so 40.8 LF; at its condition's 9 ft that is
// 367.2 SF. Demo wall shp-wall-c is 23.8 LF on A102.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Session } from "../src/api.js";
import { setWallHeight } from "../src/editing.js";
import { parseTakeoffDocument, buildTakeoffDocument, toJson, fromJson } from "../src/document.js";
import { wallScheduleToCsv } from "../src/exportCsv.js";
import { measurementBreakdown } from "../src/rollup.js";

const here = dirname(fileURLToPath(import.meta.url));
const demo = () => JSON.parse(readFileSync(join(here, "../fixtures/demo-project.json"), "utf8"));

const WALL_A_LF = 40.8;

/** Load a raw document the way the application does, through JSON text. */
const load = (raw) => Session.load(JSON.parse(JSON.stringify(raw)));

/** The demo document with shp-wall-a rewritten by `edit`. */
const demoWithWallA = (edit) => {
  const raw = demo();
  const w = raw.shapes.find((s) => s.id === "shp-wall-a");
  edit(w);
  return raw;
};

const heightState = (s) => ({
  height_source: s.height_source,
  has_height_ft: "height_ft" in s,
  height_ft: s.height_ft,
});
const FOLLOWS = { height_source: "condition", has_height_ft: false, height_ft: undefined };
const OWN = (h) => ({ height_source: "override", has_height_ft: true, height_ft: h });

// -- round trip ---------------------------------------------------------------

/** A session whose three demo walls are: own 0, own 12, following. */
const threeStateSession = () => {
  const { session } = Session.load(demo());
  const sheet = session.sheet("A101");
  const cond = session.condition("c-wall");
  session.shapes = session.shapes.map((s) =>
    s.id === "shp-wall-a" ? setWallHeight(s, 0, sheet, cond)
      : s.id === "shp-wall-b" ? setWallHeight(s, 12, sheet, cond)
        : s);
  return session;
};

test("a saved wall carries its height state, and only walls carry one", () => {
  const saved = threeStateSession().save();
  const byId = new Map(saved.shapes.map((s) => [s.id, s]));
  assert.deepEqual(heightState(byId.get("shp-wall-a")), OWN(0));
  assert.deepEqual(heightState(byId.get("shp-wall-b")), OWN(12));
  assert.deepEqual(heightState(byId.get("shp-wall-c")), FOLLOWS);
  for (const s of saved.shapes.filter((x) => x.measure_role !== "surface_area")) {
    assert.equal("height_source" in s, false, `${s.id} is not a wall`);
  }
});

test("save then load keeps every wall's height state and every number", () => {
  const session = threeStateSession();
  const { session: back, notes } = load(session.save());
  assert.deepEqual(notes, []);
  for (const id of ["shp-wall-a", "shp-wall-b", "shp-wall-c"]) {
    assert.deepEqual(heightState(back.shape(id)), heightState(session.shape(id)), id);
    assert.deepEqual(back.shape(id).computed, session.shape(id).computed, id);
  }
  assert.deepEqual(back.report(), session.report());
  assert.deepEqual(back.shape("shp-wall-a").computed, { area_sf: 0, perimeter_lf: WALL_A_LF },
    "a stated 0 is still zero area after a reload");
});

test("after a reload a condition change still moves only the walls that follow it", () => {
  const session = threeStateSession();
  const { session: back } = load(session.save());
  back.set_condition_height({ condition_id: "c-wall", height: 10 });
  assert.deepEqual(back.shape("shp-wall-a").computed, session.shape("shp-wall-a").computed);
  assert.deepEqual(back.shape("shp-wall-b").computed, session.shape("shp-wall-b").computed);
  assert.equal(back.shape("shp-wall-c").computed.area_sf, 238); // 23.8 LF x 10 ft
});

test("the saved document round-trips through JSON text with its height states", () => {
  const session = threeStateSession();
  const text = toJson(buildTakeoffDocument({
    projectName: session.projectName, sheets: session.sheets,
    conditions: session.conditions, shapes: session.shapes,
  }));
  const { doc, notes } = fromJson(text);
  assert.deepEqual(notes, []);
  const a = doc.shapes.find((s) => s.id === "shp-wall-a");
  assert.deepEqual(heightState(a), OWN(0));
});

// -- older files --------------------------------------------------------------

test("an older wall loads with the numbers it was saved with, in the state it was billed at", () => {
  // [stored height_ft, the height the old pricer billed, the state it loads as, note expected]
  const cases = [
    [undefined, 9, FOLLOWS, false],
    [null, 9, FOLLOWS, false],
    ["", 9, FOLLOWS, false],
    [0, 9, FOLLOWS, false],
    ["0", 9, FOLLOWS, true],
    ["abc", 9, FOLLOWS, true],
    [12, 12, OWN(12), false],
    ["12", 12, OWN(12), true],
    [true, 1, OWN(1), true],
  ];
  for (const [stored, billedAt, state, noted] of cases) {
    const label = `height_ft ${JSON.stringify(stored)}`;
    const savedComputed = { area_sf: +(WALL_A_LF * billedAt).toFixed(2), perimeter_lf: WALL_A_LF };
    const raw = demoWithWallA((w) => {
      if (stored === undefined) delete w.height_ft; else w.height_ft = stored;
      w.computed = savedComputed;
    });
    const { session, notes } = load(raw);
    const w = session.shape("shp-wall-a");
    assert.deepEqual(heightState(w), state, label);
    assert.deepEqual(w.computed, savedComputed, `${label}: its numbers do not move`);
    const mentioned = notes.filter((n) => n.includes("shp-wall-a"));
    assert.equal(mentioned.length, noted ? 1 : 0, `${label}: ${noted ? "one note" : "no note"}`);
  }
});

test("an older wall with its own height keeps it through a condition change; one at 0 follows", () => {
  const own = load(demoWithWallA((w) => {
    w.height_ft = "12"; w.computed = { area_sf: 489.6, perimeter_lf: WALL_A_LF };
  })).session;
  own.set_condition_height({ condition_id: "c-wall", height: 10 });
  assert.equal(own.shape("shp-wall-a").computed.area_sf, 489.6);

  const zero = load(demoWithWallA((w) => { w.height_ft = 0; })).session;
  zero.set_condition_height({ condition_id: "c-wall", height: 10 });
  assert.equal(zero.shape("shp-wall-a").computed.area_sf, 408); // 40.8 LF x 10 ft
});

test("the demo project, an older file, loads with every wall following its condition", () => {
  const { session, notes } = load(demo());
  assert.deepEqual(notes, []);
  for (const s of session.shapes.filter((x) => x.measure_role === "surface_area")) {
    assert.deepEqual(heightState(s), FOLLOWS, s.id);
  }
});

// -- the stated exceptions ----------------------------------------------------

const assertRepairedToCondition = (session, notes, storedLabel, oldArea) => {
  const w = session.shape("shp-wall-a");
  assert.deepEqual(heightState(w), FOLLOWS, storedLabel);
  assert.deepEqual(w.computed, { area_sf: 367.2, perimeter_lf: WALL_A_LF }, `${storedLabel}: re-priced at 9 ft`);
  const note = notes.find((n) => n.includes("shp-wall-a"));
  assert.ok(note, `${storedLabel}: the operator is told`);
  assert.match(note, /A101/);
  assert.match(note, /P-2/);
  assert.ok(note.includes(String(oldArea)), `${storedLabel}: note names the old area ${oldArea}`);
  assert.match(note, /367\.2/);
};

test("E1: an older wall with an impossible height follows its condition, re-priced, and says so", () => {
  // the old pricer billed -12 ft as a negative area
  const neg = load(demoWithWallA((w) => {
    w.height_ft = -12; w.computed = { area_sf: -489.6, perimeter_lf: WALL_A_LF };
  }));
  assertRepairedToCondition(neg.session, neg.notes, "-12", -489.6);
  // "1e999" reads as Infinity; JSON writes the Infinity area it produced as null
  const inf = load(demoWithWallA((w) => {
    w.height_ft = "1e999"; w.computed = { area_sf: null, perimeter_lf: WALL_A_LF };
  }));
  assertRepairedToCondition(inf.session, inf.notes, "1e999", null);
});

test("E2: a wall stating its own height with no usable value follows its condition, re-priced, and says so", () => {
  for (const bad of [null, "abc", -3, "-3"]) {
    const { session, notes } = load(demoWithWallA((w) => {
      w.height_source = "override"; w.height_ft = bad;
    }));
    assertRepairedToCondition(session, notes, `override ${JSON.stringify(bad)}`, 367.2);
  }
});

test("an explicit follower drops a stray height of its own without a note", () => {
  const { session, notes } = load(demoWithWallA((w) => {
    w.height_source = "condition"; w.height_ft = 12;
  }));
  assert.deepEqual(heightState(session.shape("shp-wall-a")), FOLLOWS);
  assert.equal(session.shape("shp-wall-a").computed.area_sf, 367.2);
  assert.deepEqual(notes, []);
});

test("an explicit own height saved as plain numeric text loads as that number", () => {
  const { session } = load(demoWithWallA((w) => {
    w.height_source = "override"; w.height_ft = "12";
    w.computed = { area_sf: 489.6, perimeter_lf: WALL_A_LF };
  }));
  assert.deepEqual(heightState(session.shape("shp-wall-a")), OWN(12));
  assert.equal(session.shape("shp-wall-a").computed.area_sf, 489.6);
});

test("E3: a wall saved with only part of its quantities is re-measured in full, and says so", () => {
  for (const partial of [{ area_sf: 0 }, { perimeter_lf: WALL_A_LF }, { area_sf: 367.2, perimeter_lf: null }]) {
    const label = JSON.stringify(partial);
    const { session, notes } = load(demoWithWallA((w) => { w.computed = partial; }));
    const w = session.shape("shp-wall-a");
    assert.deepEqual(w.computed, { area_sf: 367.2, perimeter_lf: WALL_A_LF }, label);
    const note = notes.find((n) => n.includes("shp-wall-a"));
    assert.ok(note, `${label}: the operator is told`);
    assert.match(note, /40\.8/);
    assert.match(note, /367\.2/);
  }
});

test("E3 through every report: the re-measured wall reads 40.8 LF at 9 ft, 367.2 SF everywhere", () => {
  const { session } = load(demoWithWallA((w) => { w.computed = { area_sf: 0 }; }));
  const cond = session.condition("c-wall");

  const row = session.list_measurements().find((m) => m.id === "shp-wall-a");
  assert.deepEqual(row.computed, { area_sf: 367.2, perimeter_lf: WALL_A_LF }, "API listing");
  assert.equal(row.height_ft, 9, "API listing height");
  assert.match(row.describe, /367\.20 SF wall \(40\.80 LF x 9\.00 ft/, "readout");

  const csvRow = wallScheduleToCsv(session.shapes, session.conditions).split("\n")
    .find((line) => line.startsWith("A101,P-2,101 Lobby,40.8,"));
  assert.ok(csvRow, "CSV row");
  assert.deepEqual(csvRow.split(",").slice(3, 6), ["40.8", "9", "367.2"], "CSV length, height, area");

  const b = measurementBreakdown(session.shapes, "c-wall", cond).find((r) => r.id === "shp-wall-a");
  assert.deepEqual([b.lf, b.h, b.sf], [WALL_A_LF, 9, 367.2], "breakdown");
});

test("a wall that arrived with no quantities at all is healed quietly, as before", () => {
  const { session, notes, healed } = load(demoWithWallA((w) => { delete w.computed; }));
  assert.equal(healed, 1);
  assert.deepEqual(session.shape("shp-wall-a").computed, { area_sf: 367.2, perimeter_lf: WALL_A_LF });
  assert.deepEqual(notes, []);
});

test("a wall measured at zero area is a number, not a gap, and is not re-priced on load", () => {
  const { session, notes, healed } = load(demoWithWallA((w) => {
    w.height_source = "override"; w.height_ft = 0;
    w.computed = { area_sf: 0, perimeter_lf: WALL_A_LF };
  }));
  assert.equal(healed, 0);
  assert.deepEqual(session.shape("shp-wall-a").computed, { area_sf: 0, perimeter_lf: WALL_A_LF });
  assert.deepEqual(notes, []);
});

test("parseTakeoffDocument alone already makes every wall's state explicit", () => {
  const { doc } = parseTakeoffDocument(demoWithWallA((w) => { w.height_ft = 12; }));
  const byId = new Map(doc.shapes.map((s) => [s.id, s]));
  assert.deepEqual(heightState(byId.get("shp-wall-a")), OWN(12));
  assert.deepEqual(heightState(byId.get("shp-wall-b")), FOLLOWS);
});

// -- records that cannot be checked or priced ----------------------------------
// With no sheet scale a wall cannot be priced at all. A saved area that cannot
// be trusted is then left OUT (the wall loads unpriced, as a wall drawn on an
// unscaled sheet is), never carried into the totals.

/** The demo document with sheet A101 unscaled and shp-wall-a rewritten. */
const unscaledWithWallA = (edit) => {
  const raw = demoWithWallA(edit);
  raw.sheets.find((s) => s.sheet_id === "A101").feet_per_px = null;
  return raw;
};
const P2_WALLS_WITHOUT_A = 277.2 + 214.2; // shp-wall-b and shp-wall-c as saved

test("E1 on a sheet with no scale: the wall loads unpriced and its impossible area is kept out of the totals", () => {
  const { session, notes } = load(unscaledWithWallA((w) => {
    w.height_ft = -12; w.computed = { area_sf: -489.6, perimeter_lf: WALL_A_LF };
  }));
  const w = session.shape("shp-wall-a");
  assert.deepEqual(heightState(w), FOLLOWS);
  assert.equal(w.computed, undefined, "unpriced, not priced at a number nobody measured");
  const p2 = session.report().conditions.find((c) => c.finish_tag === "P-2");
  assert.equal(p2.wall_sf, P2_WALLS_WITHOUT_A, "-489.6 SF does not reach the total");
  const note = notes.find((n) => n.includes("shp-wall-a"));
  assert.ok(note, "the operator is told");
  assert.match(note, /-489\.6/);
  assert.match(note, /no scale/);

  // once the sheet has a scale, the wall is priced at its condition's height
  session.set_sheet_scale({ sheet_id: "A101", label: '1/8" = 1\'-0"' });
  assert.deepEqual(session.shape("shp-wall-a").computed, { area_sf: 367.2, perimeter_lf: WALL_A_LF });
});

test("E2 on a sheet with no scale: the wall loads unpriced, with a note", () => {
  const { session, notes } = load(unscaledWithWallA((w) => {
    w.height_source = "override"; w.height_ft = null;
    w.computed = { area_sf: 489.6, perimeter_lf: WALL_A_LF };
  }));
  assert.equal(session.shape("shp-wall-a").computed, undefined);
  assert.equal(session.report().conditions.find((c) => c.finish_tag === "P-2").wall_sf, P2_WALLS_WITHOUT_A);
  assert.ok(notes.some((n) => n.includes("shp-wall-a") && /no scale/.test(n)));
});

test("a follower saved with a stray height and an area priced at it is re-priced at its condition, with a note", () => {
  const { session, notes } = load(demoWithWallA((w) => {
    w.height_source = "condition"; w.height_ft = 12;
    w.computed = { area_sf: 489.6, perimeter_lf: WALL_A_LF }; // 40.8 x 12, not 40.8 x 9
  }));
  const w = session.shape("shp-wall-a");
  assert.deepEqual(heightState(w), FOLLOWS);
  assert.deepEqual(w.computed, { area_sf: 367.2, perimeter_lf: WALL_A_LF }, "9 ft is reported beside a 9 ft area");
  const note = notes.find((n) => n.includes("shp-wall-a"));
  assert.ok(note, "the operator is told");
  assert.match(note, /489\.6/);
  assert.match(note, /367\.2/);
});

test("a follower with a stray height on a sheet with no scale cannot be checked, so it loads unpriced", () => {
  const { session, notes } = load(unscaledWithWallA((w) => {
    w.height_source = "condition"; w.height_ft = 12;
    w.computed = { area_sf: 489.6, perimeter_lf: WALL_A_LF };
  }));
  assert.equal(session.shape("shp-wall-a").computed, undefined);
  assert.ok(notes.some((n) => n.includes("shp-wall-a") && /no scale/.test(n)));
});

test("a wall with only part of its quantities on a sheet with no scale loads unpriced, with a note", () => {
  const { session, notes } = load(unscaledWithWallA((w) => { w.computed = { area_sf: 489.6 }; }));
  assert.equal(session.shape("shp-wall-a").computed, undefined);
  assert.equal(session.report().conditions.find((c) => c.finish_tag === "P-2").wall_sf, P2_WALLS_WITHOUT_A);
  assert.ok(notes.some((n) => n.includes("shp-wall-a") && /no scale/.test(n)));
});

test("a sound wall on a sheet with no scale keeps its numbers and says nothing", () => {
  const { session, notes } = load(unscaledWithWallA((w) => {
    w.height_source = "condition"; w.computed = { area_sf: 0, perimeter_lf: 0 };
  }));
  assert.deepEqual(session.shape("shp-wall-a").computed, { area_sf: 0, perimeter_lf: 0 });
  assert.deepEqual(notes, []);
});

test("an unscaled follower with a stray height is kept only if it holds what an unscaled sheet measures", () => {
  // With no scale a wall measures 0 LF and 0 SF. A saved length says otherwise.
  const doubtful = load(unscaledWithWallA((w) => {
    w.height_source = "condition"; w.height_ft = 0;
    w.computed = { area_sf: 0, perimeter_lf: WALL_A_LF };
  }));
  assert.equal(doubtful.session.shape("shp-wall-a").computed, undefined,
    "0 SF beside 40.8 LF cannot be checked, so it is not reported as 9 ft x 40.8 LF = 0 SF");
  assert.ok(doubtful.notes.some((n) => n.includes("shp-wall-a") && /no scale/.test(n)));

  const sound = load(unscaledWithWallA((w) => {
    w.height_source = "condition"; w.height_ft = 0;
    w.computed = { area_sf: 0, perimeter_lf: 0 };
  }));
  assert.deepEqual(sound.session.shape("shp-wall-a").computed, { area_sf: 0, perimeter_lf: 0 });
  assert.deepEqual(heightState(sound.session.shape("shp-wall-a")), FOLLOWS);
  assert.deepEqual(sound.notes, []);
});

test("a wall with too few points to measure keeps a partial saved quantity out of the totals", () => {
  for (const unscaled of [false, true]) {
    const edit = (w) => { w.verts_norm = [[0.1, 0.1]]; w.computed = { area_sf: 489.6 }; };
    const { session, notes } = load(unscaled ? unscaledWithWallA(edit) : demoWithWallA(edit));
    const label = unscaled ? "unscaled sheet" : "scaled sheet";
    assert.equal(session.shape("shp-wall-a").computed, undefined, label);
    assert.equal(session.report().conditions.find((c) => c.finish_tag === "P-2").wall_sf,
      P2_WALLS_WITHOUT_A, `${label}: 489.6 SF does not reach the total`);
    assert.ok(notes.some((n) => n.includes("shp-wall-a") && /489\.6/.test(n)), `${label}: the operator is told`);
  }
});

test("a wall with too few points and nothing saved stays quietly unpriced, as before", () => {
  const { session, notes } = load(demoWithWallA((w) => { w.verts_norm = [[0.1, 0.1]]; delete w.computed; }));
  assert.equal(session.shape("shp-wall-a").computed, undefined);
  assert.deepEqual(notes, []);
});
