// The per-wall height contract (task brief, "A height of its own, per wall").
//
// A wall measurement is a traced LENGTH; its area is that length times a
// height. The height is either its condition's (followed live) or one the
// wall states for itself, and a stated 0 is a real height: zero wall area,
// length still counts.
//
// Every expected number below is worked out by hand from the vertices and
// the scale, not read back from the code: the test wall is 300 px on a
// 1000 px sheet at 0.1 ft/px, so it is 30 LF.

import test from "node:test";
import assert from "node:assert/strict";
import { priceShape, resolveWallHeight, wallHeightFt } from "../src/pricing.js";
import { parseWallHeight, validateShape } from "../src/model.js";
import {
  setWallHeight, clearWallHeight, changeConditionHeight,
  copyShape, pasteShapes, duplicateShape, reassignCondition,
} from "../src/editing.js";

const sheet = { sheet_id: "A101", dims: { w: 1000, h: 1000 }, feet_per_px: 0.1 };
const wallCond = { id: "c-wall", finish_tag: "P-2", height_ft: 9 };
const otherCond = { id: "c-other", finish_tag: "P-9", height_ft: 14 };
const conditions = [wallCond, otherCond];

const LF = 30; // 300 px x 0.1 ft/px

/** A wall record in a given height state, priced at that state. */
const wall = (state = {}, id = "w") => {
  const s = {
    id, sheet_id: "A101", condition_id: "c-wall", measure_role: "surface_area",
    verts_norm: [[0.1, 0.1], [0.4, 0.1]], ...state,
  };
  return { ...s, computed: priceShape(s, sheet.dims, sheet.feet_per_px, wallCond) };
};
const follower = (id) => wall({ height_source: "condition" }, id);
const own = (h, id) => wall({ height_source: "override", height_ft: h }, id);

// -- resolving the height ---------------------------------------------------

test("a wall with no height of its own is priced at its condition's height", () => {
  const w = follower();
  assert.deepEqual(resolveWallHeight(w, wallCond), { height_ft: 9, source: "condition" });
  assert.deepEqual(w.computed, { area_sf: LF * 9, perimeter_lf: LF });
});

test("a wall that states its own height is priced at that height", () => {
  const w = setWallHeight(follower(), 12, sheet, wallCond);
  assert.deepEqual(resolveWallHeight(w, wallCond), { height_ft: 12, source: "override" });
  assert.deepEqual(w.computed, { area_sf: LF * 12, perimeter_lf: LF });
});

test("a stated height of zero is zero wall area, and the length still counts", () => {
  const w = setWallHeight(follower(), 0, sheet, wallCond);
  assert.equal(w.height_source, "override");
  assert.equal(w.height_ft, 0);
  assert.deepEqual(w.computed, { area_sf: 0, perimeter_lf: LF });
});

test("a stated zero never falls back to the condition's height in pricing", () => {
  const w = own(0);
  assert.deepEqual(resolveWallHeight(w, wallCond), { height_ft: 0, source: "override" });
  assert.equal(wallHeightFt(w, wallCond), 0);
  assert.equal(priceShape(w, sheet.dims, sheet.feet_per_px, wallCond).area_sf, 0);
});

// -- clearing ---------------------------------------------------------------

test("clearing a wall's own height puts it back on its condition's", () => {
  const cleared = clearWallHeight(own(12), sheet, wallCond);
  assert.equal(cleared.height_source, "condition");
  assert.equal("height_ft" in cleared, false, "a cleared wall carries no height of its own");
  assert.deepEqual(cleared.computed, { area_sf: LF * 9, perimeter_lf: LF });
});

test("a cleared wall and a wall stated at zero are different states", () => {
  const cleared = clearWallHeight(own(12), sheet, wallCond);
  const zero = setWallHeight(own(12), 0, sheet, wallCond);
  assert.notEqual(cleared.height_source, zero.height_source);
  assert.notEqual(cleared.computed.area_sf, zero.computed.area_sf);
});

// -- the condition's height changing ----------------------------------------

test("changing the condition's height re-flows the walls that follow it", () => {
  const res = changeConditionHeight(conditions, [follower()], "c-wall", 12, [sheet]);
  assert.deepEqual(res.shapes[0].computed, { area_sf: LF * 12, perimeter_lf: LF });
});

test("a condition height of zero is a height: following walls go to zero area", () => {
  const res = changeConditionHeight(conditions, [follower()], "c-wall", 0, [sheet]);
  assert.deepEqual(res.shapes[0].computed, { area_sf: 0, perimeter_lf: LF });
});

test("changing the condition's height does not touch a wall with its own height", () => {
  // Seed cached numbers that a fresh price would NOT reproduce: if the change
  // re-priced these walls at all, the numbers would move.
  const own12 = { ...own(12, "w12"), computed: { area_sf: 359.99, perimeter_lf: 30.01 } };
  const own0 = { ...own(0, "w0"), computed: { area_sf: 0, perimeter_lf: 30.01 } };
  const res = changeConditionHeight(conditions, [own12, own0], "c-wall", 20, [sheet]);
  assert.equal(res.shapes[0], own12, "the own-12 wall is returned untouched");
  assert.equal(res.shapes[1], own0, "the own-0 wall is returned untouched");
  assert.deepEqual(res.shapes[0].computed, { area_sf: 359.99, perimeter_lf: 30.01 });
  assert.deepEqual(res.shapes[1].computed, { area_sf: 0, perimeter_lf: 30.01 });
});

// -- older records (no height_source) ---------------------------------------
// No build before this one saved height_source, so an older wall means what
// the old pricer, `Number(height_ft) || condition`, billed it at.

test("an older wall is read exactly as the old pricer read it", () => {
  const cases = [
    [undefined, { height_ft: 9, source: "condition" }],
    [null, { height_ft: 9, source: "condition" }],
    ["", { height_ft: 9, source: "condition" }],
    [0, { height_ft: 9, source: "condition" }],
    ["0", { height_ft: 9, source: "condition" }],
    ["abc", { height_ft: 9, source: "condition" }],
    [12, { height_ft: 12, source: "override" }],
    ["12", { height_ft: 12, source: "override" }],
    [true, { height_ft: 1, source: "override" }],
  ];
  for (const [stored, expected] of cases) {
    const older = { measure_role: "surface_area", height_ft: stored };
    if (stored === undefined) delete older.height_ft;
    assert.deepEqual(resolveWallHeight(older, wallCond), expected, `height_ft ${JSON.stringify(stored)}`);
  }
});

test("a condition change re-flows an older wall that follows it, and spares one with its own height", () => {
  const olderFollower = wall({}, "a");
  const olderOwn = wall({ height_ft: 12 }, "b");
  const res = changeConditionHeight(conditions, [olderFollower, olderOwn], "c-wall", 10, [sheet]);
  assert.equal(res.shapes[0].computed.area_sf, LF * 10);
  assert.equal(res.shapes[1], olderOwn);
});

// -- a height that cannot be honoured is refused, never replaced ------------

test("an own height with no usable value is refused rather than replaced by the condition's", () => {
  for (const bad of [undefined, null, "", "abc", -1, NaN, Infinity, true]) {
    const w = { id: "x", measure_role: "surface_area", height_source: "override", height_ft: bad };
    assert.throws(() => resolveWallHeight(w, wallCond), /own height/, `override ${String(bad)}`);
  }
});

test("an older wall whose height is impossible is refused rather than priced", () => {
  for (const bad of [-12, "-12", Infinity, -Infinity]) {
    const w = { id: "x", measure_role: "surface_area", height_ft: bad };
    assert.throws(() => resolveWallHeight(w, wallCond), /impossible/, `older ${String(bad)}`);
  }
});

test("an explicitly invalid height_source is refused, not read as an older wall", () => {
  // Only an ABSENT source marks an older record. A source that is present but
  // not one of the two states is a broken record, and load already says so.
  for (const bad of [null, "", "Override", "own"]) {
    const w = { id: "x", sheet_id: "A101", condition_id: "c-wall", measure_role: "surface_area",
      verts_norm: [], height_source: bad, height_ft: 12 };
    assert.throws(() => resolveWallHeight(w, wallCond), /height_source/, `source ${JSON.stringify(bad)}`);
    assert.ok(validateShape(w).some((e) => /height_source/.test(e)),
      `load and pricing agree that ${JSON.stringify(bad)} is not a source`);
  }
});

// -- what counts as a height on input --------------------------------------

test("a new height may be a number or plain numeric text, and is stored as a number", () => {
  assert.equal(parseWallHeight(12), 12);
  assert.equal(parseWallHeight(0), 0);
  assert.equal(parseWallHeight("12"), 12);
  assert.equal(parseWallHeight(" 12.5 "), 12.5);
  assert.equal(parseWallHeight(".5"), 0.5);
  const w = setWallHeight(follower(), "12", sheet, wallCond);
  assert.equal(w.height_ft, 12);
  assert.equal(typeof w.height_ft, "number");
});

const NOT_A_HEIGHT = [null, undefined, "", "  ", true, false, -1, NaN, Infinity,
  "1e3", "0x10", "Infinity", "12ft", "-3", {}, []];

test("typed text is checked after conversion, not only by its shape", () => {
  const tooBig = "9".repeat(400); // reads as Infinity
  const tinyPositive = `0.${"0".repeat(400)}1`; // reads as 0
  assert.equal(parseWallHeight(tooBig), null, "too large to be a height");
  assert.equal(parseWallHeight(tinyPositive), null, "a typed positive height is not a zero");
  assert.throws(() => setWallHeight(follower(), tooBig, sheet, wallCond), /finite, non-negative/);
  assert.throws(() => setWallHeight(follower(), tinyPositive, sheet, wallCond), /finite, non-negative/);
  // a typed zero, however it is written, is still a zero
  assert.equal(parseWallHeight("0"), 0);
  assert.equal(parseWallHeight("0.000"), 0);
  assert.equal(parseWallHeight("000"), 0);
});

test("values that only look like numbers are not heights", () => {
  for (const bad of NOT_A_HEIGHT) {
    assert.equal(parseWallHeight(bad), null, JSON.stringify(bad));
  }
});

test("setting a wall's height refuses anything that is not a height", () => {
  for (const bad of NOT_A_HEIGHT) {
    assert.throws(() => setWallHeight(follower(), bad, sheet, wallCond),
      /finite, non-negative/, JSON.stringify(bad));
  }
});

test("changing a condition's height takes the same inputs as a wall's", () => {
  assert.equal(
    changeConditionHeight(conditions, [], "c-wall", "12", [sheet]).conditions[0].height_ft, 12);
  for (const bad of NOT_A_HEIGHT) {
    assert.throws(() => changeConditionHeight(conditions, [], "c-wall", bad, [sheet]),
      /finite, non-negative/, JSON.stringify(bad));
  }
});

// -- a wall's height travels with it ----------------------------------------
// Copy, duplicate, paste and reassignment carry the height STATE: a wall that
// follows its condition still follows one, a wall with its own height keeps
// it (0 included). Only what is measured off the drawing is re-measured.

const sheetB = { sheet_id: "A102", dims: { w: 1000, h: 1000 }, feet_per_px: 0.2 }; // 300 px = 60 LF

/** The height fields of a record, exactly as stored. */
const heightState = (s) => ({
  height_source: s.height_source,
  has_height_ft: "height_ft" in s,
  height_ft: s.height_ft,
});
const FOLLOWS = { height_source: "condition", has_height_ft: false, height_ft: undefined };
const OWN = (h) => ({ height_source: "override", has_height_ft: true, height_ft: h });

test("a copy carries a wall's height state explicitly", () => {
  assert.deepEqual(heightState(copyShape(follower())), FOLLOWS);
  assert.deepEqual(heightState(copyShape(own(0))), OWN(0));
  assert.deepEqual(heightState(copyShape(own(12))), OWN(12));
});

test("a copy of an older wall writes down what that wall meant", () => {
  assert.deepEqual(heightState(copyShape(wall({}))), FOLLOWS, "no height: follows");
  assert.deepEqual(heightState(copyShape(wall({ height_ft: 0 }))), FOLLOWS, "0 was billed at the condition");
  assert.deepEqual(heightState(copyShape(wall({ height_ft: "12" }))), OWN(12), "stored as a number");
});

test("pasting onto the same sheet keeps the height state and the numbers", () => {
  const [f, z, t] = pasteShapes([copyShape(follower()), copyShape(own(0)), copyShape(own(12))],
    sheet, conditions);
  assert.deepEqual(heightState(f), FOLLOWS);
  assert.deepEqual(heightState(z), OWN(0));
  assert.deepEqual(heightState(t), OWN(12));
  assert.deepEqual(f.computed, { area_sf: LF * 9, perimeter_lf: LF });
  assert.deepEqual(z.computed, { area_sf: 0, perimeter_lf: LF }, "a pasted zero stays zero");
  assert.deepEqual(t.computed, { area_sf: LF * 12, perimeter_lf: LF });
});

test("pasting onto a sheet at another scale re-measures the length, not the height", () => {
  const LF_B = 60; // the same 300 px at 0.2 ft/px
  const [f, z, t] = pasteShapes([copyShape(follower()), copyShape(own(0)), copyShape(own(12))],
    sheetB, conditions);
  assert.deepEqual(heightState(z), OWN(0));
  assert.deepEqual(heightState(t), OWN(12));
  assert.deepEqual(f.computed, { area_sf: LF_B * 9, perimeter_lf: LF_B });
  assert.deepEqual(z.computed, { area_sf: 0, perimeter_lf: LF_B });
  assert.deepEqual(t.computed, { area_sf: LF_B * 12, perimeter_lf: LF_B });
});

test("a duplicate keeps the height state of the wall it copies", () => {
  assert.deepEqual(heightState(duplicateShape(follower(), sheet, conditions)[0]), FOLLOWS);
  const [z] = duplicateShape(own(0), sheet, conditions);
  assert.deepEqual(heightState(z), OWN(0));
  assert.equal(z.computed.area_sf, 0);
  assert.deepEqual(heightState(duplicateShape(own(12), sheet, conditions)[0]), OWN(12));
});

test("pasted walls still behave by their state when the condition's height changes", () => {
  const [f, t] = pasteShapes([copyShape(follower()), copyShape(own(12))], sheet, conditions);
  const res = changeConditionHeight(conditions, [f, t], "c-wall", 10, [sheet]);
  assert.equal(res.shapes[0].computed.area_sf, LF * 10, "the follower re-flows");
  assert.equal(res.shapes[1], t, "the own-height wall is untouched");
});

test("moving a wall to another condition keeps its own height", () => {
  const z = reassignCondition(own(0), "c-other", sheet, conditions);
  const t = reassignCondition(own(12), "c-other", sheet, conditions);
  assert.equal(z.condition_id, "c-other");
  assert.deepEqual(heightState(z), OWN(0));
  assert.deepEqual(z.computed, { area_sf: 0, perimeter_lf: LF });
  assert.deepEqual(heightState(t), OWN(12));
  assert.deepEqual(t.computed, { area_sf: LF * 12, perimeter_lf: LF });
});

test("a following wall moved to another condition takes that condition's height", () => {
  const moved = reassignCondition(follower(), "c-other", sheet, conditions);
  assert.deepEqual(heightState(moved), FOLLOWS);
  assert.deepEqual(moved.computed, { area_sf: LF * 14, perimeter_lf: LF });
  // an older follower saved with height_ft 0 comes out explicit, not as an own 0
  const older = reassignCondition(wall({ height_ft: 0 }), "c-other", sheet, conditions);
  assert.deepEqual(heightState(older), FOLLOWS);
  assert.equal(older.computed.area_sf, LF * 14);
});

