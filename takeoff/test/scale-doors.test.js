// The three ways a sheet's scale comes in must agree (scale.js: "A sheet
// plotted at 1:50 is the same sheet whether the estimator picked "1:50" off
// the list, typed a known 10 m wall into Calibrate, or the importer read
// "1:50" out of the file's metadata.").
//
// Worked by hand: at 1:r one paper inch is r real inches = r/12 ft, and one
// paper inch is 72 pt x RENDER_SCALE 2 = 144 image px. So 1:r is
// r / 12 / 144 feet per image pixel; 1:50 is 34.56 px per foot.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  STANDARD_SCALES, scaleFromLabel, scaleFromRatio, scaleFromCalibration, describeScale, sameScale,
} from "../src/scale.js";
import { Session } from "../src/api.js";

const here = dirname(fileURLToPath(import.meta.url));
const demo = () => JSON.parse(readFileSync(join(here, "../fixtures/demo-project.json"), "utf8"));

const handRatio = (r) => r / 12 / 144;
const ratios = STANDARD_SCALES.filter((s) => s.label.startsWith("1:")).map((s) => Number(s.label.slice(2)));

test("an imported ratio is the same scale as the same ratio picked off the list", () => {
  assert.deepEqual(ratios, [20, 25, 50, 75, 100, 125, 200, 250, 500]);
  for (const r of ratios) {
    const imported = scaleFromRatio(r).feet_per_px;
    assert.ok(Math.abs(imported - handRatio(r)) < 1e-15, `1:${r} is ${handRatio(r)} ft/px`);
    assert.ok(sameScale(imported, scaleFromLabel(`1:${r}`).feet_per_px), `1:${r} agrees with the label door`);
  }
});

test("an imported ratio is named as the ratio it is", () => {
  for (const r of ratios) {
    assert.equal(describeScale(scaleFromRatio(r).feet_per_px), `1:${r}`);
  }
});

test("a non-standard imported ratio matches calibrating the same drawing", () => {
  // On a 1:60 plan a 10 ft wall is 120 in / 60 = 2 paper inches = 288 image px.
  const calibrated = scaleFromCalibration({ feet: 10, pixels: 288 }).feet_per_px;
  assert.ok(sameScale(scaleFromRatio(60).feet_per_px, calibrated));
  assert.ok(Math.abs(scaleFromRatio(60).feet_per_px - handRatio(60)) < 1e-15);
});

test("setting a sheet's scale from ratio metadata prices it like the label", () => {
  const { session } = Session.load(demo());
  const res = session.set_sheet_scale({ sheet_id: "A101", ratio: 50 });
  assert.equal(res.standard_label, "1:50");
  assert.ok(sameScale(res.feet_per_px, scaleFromLabel("1:50").feet_per_px));
  // Lobby floor: 734.4 px x 554.4 px at 34.56 px/ft = 21.25 ft x 16.0417 ft
  assert.deepEqual(session.shape("shp-floor-a").computed, { area_sf: 340.89, perimeter_lf: 74.58 });
});
