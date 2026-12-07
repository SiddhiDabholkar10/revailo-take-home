# Handoff

This repo holds both assessments. `takeoff/` is Assessment A (the takeoff
engine) and `cad/` is Assessment B (the Draft placement subsystem).

To run the tests:

```
cd takeoff && npm run test:only      # A: 165 tests (98 supplied + 67 I added)
cd cad && python run_tests.py        # B: 127 tests (75 supplied + 52 I added)
```

On Windows with Node 20, `npm test` can't find the test files, because Node
doesn't expand the `test\*.test.js` pattern there. `npm run test:only` runs
the same tests. I didn't change `package.json`, since it was supplied.


## Summary

**A.** The per-wall height feature was half built. A wall could be given its
own height, but a height of 0 was quietly replaced by the condition's height,
the readout, CSV and API each showed a different height, and saving or
copying a wall lost the setting. I finished it so that one function decides
every wall's height and every report uses it, and so that files saved by
older builds load with the same numbers. I also fixed two bugs outside the
feature: changing a sheet's scale gave wrong areas (doubling the scale
doubled areas instead of quadrupling them), and a scale read from an imported
file came out twice too large.

**B.** The preview showed a move or rotation before applying it, but each new
drag added to the last one instead of replacing it, committing applied it
twice, cancel left arrays built from the moved objects in the wrong place,
and a single object behaved differently from a list holding it. I rebuilt it
so a session records the document when it opens: commit keeps exactly what
was shown as one undo step, and cancel puts everything back. I also fixed the
array problems this exposed (arrays not following their base, and empty
arrays still reporting their old elements) and two other array bugs: a polar
array with one element crashed unless it covered a full circle, and a
circular array whose base was rotated came out tilted. Done, with open
questions listed below.


## Findings

I refer back to these numbers later on. When I say "a quick script", I mean a
small script I ran against the real code to see the actual numbers. I didn't
commit those scripts.

### Assessment A

| # | What was wrong | How I noticed | How I made sure it was real | Now |
| --- | --- | --- | --- | --- |
| A1 | A wall given its own height of 0 was priced at the condition's height instead | Reading `wallHeightFt`: it used `own \|\| cond`, which treats 0 as "nothing given" | A quick script: setting the 40.8 ft demo wall to 0 ft still gave 367.2 SF (40.8 x 9) | Fixed |
| A2 | The on-screen description quoted a different height from the one the area was worked out with | Reading `describeShape` | It showed "367.20 SF wall (40.80 LF x 0.00 ft)"; a wall that had its height cleared also said "x 0.00 ft" | Fixed |
| A3 | The API wouldn't accept a wall height of 0 | Reading `set_measurement_height`: `if (!height)` rejects 0 | Sending 0 returned "Provide a wall height." | Fixed |
| A4 | The API listing and the CSV showed the condition's height next to an area worked out at the wall's own height | Reading `list_measurements` and `wallScheduleToCsv` | A wall at its own 12 ft was listed as 9 ft; the CSV row read `40.8,9,489.6` | Fixed |
| A5 | Whether a wall had its own height (`height_source`) was never saved | Reading the list of fields `document.js` saves | The saved file had no `height_source` | Fixed |
| A6 | Copy and paste lost a height of 0 and never carried whether the height was the wall's own | Reading `copyShape` / `pasteShapes`: they copied the height only if it wasn't 0 or empty | A pasted 0 ft wall came out at 367.2 SF | Fixed |
| A7 | Changing a sheet's scale multiplied the stored areas by the scale change once, when an area should change by its square | Reading `repriceSheet`: it took a shortcut, scaling the stored numbers instead of measuring again | Moving the demo sheet from 1/8" to 1/4" gave the Lobby 628.32 SF; worked by hand it is 314.16 | Fixed |
| A8 | A scale read from an imported file (for example "1:50") came out twice too large | Reading `scaleFromRatio`: it divided by 72 (PDF points per inch) instead of 144 (image pixels per inch) | The "1:50" picked from the list gave 0.028935 ft per pixel; the imported 1:50 gave 0.057870 and called itself "1:100" | Fixed for new imports (see Unresolved) |
| A9 | The same scale shortcut also scaled the vertical parts of a run (rises and drops), which aren't drawn and shouldn't change | Reading `repriceSheet` | A run of 40 ft drawn plus 10 ft vertical, at double scale, gave 100 ft; the right answer is 90 | Fixed |
| A10 | When a cut-out has been made in a floor, the floor's "before" copy is kept so deleting the cut-out can restore it. Changing the scale didn't update that copy, so deleting the cut-out brought back old numbers | The code comment said the copy "holds quantities too", but the code didn't recalculate it | After a scale change, deleting the cut-out restored 598.4 SF; worked by hand at the new scale it should be 149.6 | Fixed |
| A11 | The scale shortcut also worked from already-rounded numbers, so small rounding errors crept in | Spotted in the script output while checking A7 | A border came out 11.94 instead of 11.93; a 1.234 ft wall at double scale gave 2.46 ft / 22.22 SF instead of 2.47 / 22.21 | Fixed |
| A12 | When loading, a wall with an area of 0 was treated as "missing its numbers" and recalculated | Reading `needsMetrics`: `!area_sf` treats 0 as missing | Hidden by A1 until A1 was fixed; then a test showed it | Fixed |
| A13 | A wall with its own height but no `height_source` would lose its own height on reload | Reading the load code | Hidden by A1; caught by the load tests | Fixed |
| A14 | `commit_measurement` took a height in feet while `set_measurement_height` took the project's units; it didn't check the value, and it accepted a height on floors too | Reading `api.js` | Tests that fail on the old code | Fixed (still in feet, as its name says) |
| A15 | Changing a condition's height with a bad value gave a plain `Error`, not the API's `UserError` (the error that tells the caller what to fix) | Reading | A test that fails on the old code | Fixed |
| A16 | A negative or non-numeric height in a saved file was used as is | Reading | A load test: a saved -12 ft wall kept its negative area | Fixed (corrected on load, with a note to the user) |
| A18 | Clearing a wall's height wrote 0 instead of removing it, so "cleared" and "0" looked the same; and changing the condition's height recalculated walls that had their own height | Reading `editing.js` | Tests that fail on the old code | Fixed |

### Assessment B

| # | What was wrong | How I noticed | How I made sure it was real | Now |
| --- | --- | --- | --- | --- |
| B1 | Each new preview move was added on top of the last one, instead of replacing it | Reading `set_transform` | Moving 10 twice showed x = 20; moving 10 then 0 still showed 10 | Fixed |
| B2 | Commit applied the move a second time | Reading `commit` | Shown at x = 10, committed at x = 20 | Fixed |
| B3 | Undo after a commit went back to the preview, not to before the preview | Reading `commit`: its transaction (the unit undo works in) was opened after the preview, not before | Undo gave x = 10; it should be 0 | Fixed |
| B4 | Cancel put the moved objects back but not the arrays built from them | Reading `cancel` | After cancel, the array's copies stayed at x = 100 and 150 | Fixed |
| B5 | After a cancel, an array no longer followed its base | Following up B4: the array kept a stale change list (`props_changed`) saying "only my position changed", so it skipped rebuilding | After cancel, I moved the base to x = 5 and the array's first copy stayed at 0 | Fixed |
| B6 | An array skipped rebuilding when only its own position changed, even if its base moved at the same time | Reading `Array.execute` | Moving the base and the array together left the copies where they were | Fixed (the skip is gone) |
| B7 | A single object wasn't handled like a list containing it: a group on its own previewed only the group, not what's inside | Reading `__init__` | A single group gave `['Group']`; `[group]` gave `['Group', 'Wire']` | Fixed |
| B8 | An array set to zero copies kept reporting its old copies | Reading `buildShape` | Setting NumberX to 0 left Count 4 and 4 copies | Fixed |
| B9 | A polar array with one element and less than a full circle crashed | Reading `polar_placements`: it divides by (number - 1) | ZeroDivisionError | Fixed |
| B10 | On reopening a file, an array keeps a leftover change list, because its `onDocumentRestored` doesn't call the parent class's version, which `base.py` says every object must | Reading `array.py` against the rule in `base.py` | The note was still `['Placement']` after reopening | Open (harmless now: arrays no longer read that list) |
| B11 | A circular array whose base was rotated came out tilted: the code converted the centre into the base's own rotated frame but left the axis in global terms | Reading `circ_placements` | With the base turned 90 degrees about X and the axis along Z, the copies' heights ran from -100 to 50 instead of all staying level | Fixed |
| B12 | Copying an object leaves the original and the copy sharing one "what changed" list | Reading `Document.copyObject` | Both pointed at the same list | Open |

One more, found while testing: both ways of starting a preview moved a
group's own position, which the move and rotate commands never do. Fixed
along with B7.


## Root causes

**A: zero treated as "no value".** A1, A3, A6, A12 and A13 have one cause. To
ask "is there a value?", the code used checks like `own || cond` and
`if (!height)`. In JavaScript those treat 0 the same as a missing value, so a
height of 0 fell back to the condition's height or was refused. The brief's
"a measured zero is a number" is exactly where that breaks.

**A: the height was decided in five different places.** The readout, API,
CSV and breakdown (A2, A4) each had their own rule for "which height", so they
drifted apart. Now one function, `resolveWallHeight`, decides it and
everything asks it.

**A: the record changed but the code around it didn't.** A5, A6, A13, A18. A
wall gained `height_source`, but saving, copying, clearing and the condition
change were never updated to use it.

**A: "every number changes by the same ratio when the scale changes".** A7,
A9 and A11 come from the scale shortcut assuming that. It's only true for a
drawn length, and only before rounding. Areas change by the square of the
ratio, and rises, drops and wall heights don't change at all. A10 is the same
mistake in another place: the floor's "before" copy has numbers in it too.

**Things that look alike but aren't.** A8 also gives wrong numbers after a
scale is set, but it's a units mix-up (points vs pixels), not the shortcut.
B5 and B6 both involve an array's change list (`props_changed`). B5 is a
stale list left behind by cancel. B6 is the array trusting its own list when
its copies depend on another object.

**A: each API operation checked inputs its own way.** A3, A14, A15, A16.

**B: the preview remembered a history, not one move.** B1, B2, B3. It built
each new move on top of what was showing, and opened its transaction too
late, so it couldn't say "this one move, from where things started".

**B: putting positions back is not putting the document back.** B4, B5.
Cancel restored positions but not what was calculated from them (the
arrays). And FreeCAD's transactions don't roll back the change list each
object keeps on its Python helper object (its proxy).

**B: skipping a rebuild because "only my position changed".** B6. That's safe
for a simple shape. It isn't safe for an array, whose copies depend on its
base's position and shape.

**B: edge cases nobody had tried.** B8 (an empty array), B9 (one element),
B11 (a rotated base). B11 is the brief's own warning: rotating about a centre given in global
terms and one given in the object's own terms agree only when the object sits
at the origin unrotated, which is the case people check by hand.


## Feature implementation

**Assessment A: per-wall height**

* *What was there:* the two fields on a wall (`height_source`, `height_ft`),
  functions to set and clear a wall's height, an API call to set one, and a
  comment describing the two states.
* *What I built:*
  * One function, `resolveWallHeight`, gives a wall's height and says whether
    it's the wall's own or the condition's.
  * One function, `parseWallHeight`, decides what counts as a valid height
    typed in.
  * A wall is always in one of two clear states: "follows the condition" (no
    height of its own) or "own height" (a number, 0 allowed).
  * Clearing removes the wall's height, rather than writing 0. Changing a
    condition's height recalculates only the walls that follow it.
  * Copy, paste, duplicate and moving to another condition all keep the
    wall's state. A rescale measures the length again but never touches a
    height.
  * Saving writes the state, and loading gives every older wall a clear state
    without changing its numbers.
* *Why it had to reach so many parts:* the brief asks that every place that
  shows a wall (the readout, the CSV, the API and the line-by-line breakdown)
  quotes the height actually used, and that a height survives copying, saving
  and reloading. So it touched pricing, editing, rescaling, save and load, and
  every report. The CSV gained a `Height source` column at the end, and the
  API and breakdown say where each height came from.
* *Not done:* in a metric project the readout text still shows feet and SF.
  The CSV and API do use the project's units. See Unresolved.

**Assessment B: previewable placement**

* *What was there:* `PreviewSession` with `move`, `rotate`, `commit` and
  `cancel`, working for one move over a plain list of objects.
* *What I built:*
  * Each object shows the move applied to where it started, so a new move
    replaces the last one.
  * The session opens one FreeCAD transaction (the unit undo works in) when
    it starts. Commit just closes it, so what's committed is exactly what was
    shown, as one undo step. Cancel aborts it, rolling everything back.
  * Each object's change list (`props_changed`) is saved when the session
    opens and put back on cancel, because transactions don't roll it back.
  * A single object goes through the same steps as a list. A group's contents
    move but the group's own position doesn't.
  * A selection from two documents, or a document with a transaction
    already open, is refused before anything changes.
* *Why it had to reach other files:*
  * `FreeCAD.py` is the stand-in for FreeCAD this exercise runs on (see
    `cad/README.md`). I added `HasPendingTransaction`, real FreeCAD's way to
    ask "is a transaction open?", and made it refuse to open a second
    transaction while one is open. I also added a lock so nothing outside
    the session can commit, abort, undo or redo while the preview is open.
  * In `array.py`, arrays now always rebuild, so arrays built from moved
    objects can't go stale.
  * In `draftlink.py`, an empty array now reports zero copies.
* *Not done:* undoing a committed session can't put back an object's change
  list, because the session is gone by then. The list comes back empty, which
  only makes that object rebuild in full next time, never skip a rebuild it
  needs; I tested that the end result is right. And on real FreeCAD that lock
  doesn't exist, so outside code could still commit or undo mid-preview there.


## Changes made

**A** (`takeoff/src`):

* **One way to decide a height, one way to check a typed one.** Everything
  that reads or sets a height goes through `resolveWallHeight` and
  `parseWallHeight`.
* **Every edit keeps the wall's state clear.** Set, clear, condition change,
  copy, paste, duplicate and moving to another condition (`editing.js`).
* **Rescaling measures again from the drawing.** The shortcut is gone
  (`recalibrate.js`, fixes A7, A9, A11), and the floor's "before" copy is
  recalculated too (A10). The old-scale argument is still accepted, so
  nothing calling it breaks; it just isn't used.
* **Saving and loading** (`document.js`). The state is saved. Older walls get
  a clear state on load. A few broken records are corrected with a note to
  the user (see Assumptions). An area of 0 is kept as a real 0. Loading now
  also returns those notes.
* **Reports.** The readout, CSV, API listing and breakdown all show the
  height actually used and where it came from. The CSV only gained a column
  at the end; nothing was renamed or moved.
* **API inputs.** Heights are checked, 0 is accepted, and a height on
  something that isn't a wall is refused.
* **No impossible numbers.** If a height is so large the area overflows,
  `priceShape` refuses it. The API then reports a clear error, and loading
  leaves that wall uncalculated with a note.
* **Not asked for, but changes numbers people order from:** A8 (one line in
  `scale.js`) and A7, A9, A10, A11 in rescaling.

**Behaviour that changed on purpose (A):**
* Setting a height now refuses things like an empty value, true/false,
  "1e3" or "Infinity". Some of these used to be read as 0 or 1.
* The API listing's `height_ft` is now the height actually used, rather than
  always the condition's.

I'm flagging both in case anything relied on the old behaviour.

**B** (`cad/`):

* **The preview.** `preview.py`, as described above.
* **The stand-in FreeCAD** (`FreeCAD.py`):
  * Added `HasPendingTransaction`, which is real FreeCAD's name.
  * Opening a second transaction while one is open is now refused. Real
    FreeCAD would commit the first one instead, which here would commit a
    preview the user hasn't accepted.
  * Added `claimTransaction` / `releaseTransaction`, the lock. It's clearly
    marked as not part of FreeCAD.
* **Arrays.**
  * Arrays always rebuild, and an empty array reports zero.
  * In polar and circular arrays, a count of 1 means just the base, and 0 or
    less means nothing.
  * Circular rings always go around the real axis, however the base is
    rotated.
* **Not asked for:** B9, B11 and the count rule. That's array maths, outside
  the preview.


## Verification

**The tests that came with the code.**
* *A (98):* units, geometry, scale, pricing, editing, totals, multipliers,
  rescaling, saving and the API. They didn't check a height of 0, saving
  whether a height is the wall's own, reports agreeing with the price, or a
  rescale against measuring fresh.
* *B (75):* the stand-in FreeCAD, documents, move/rotate/scale, arrays and a
  basic preview. They didn't check repeated moves, cancel putting arrays
  back, undo after commit, groups, empty arrays, or circular arrays with a
  rotated base.
* All 173 still pass, unchanged.

**Tests I added.** For each step, I committed the tests first and showed them
failing on the old code, then committed the fix. Later I merged similar tests
together, keeping every check.

* `takeoff/test/wall-height.test.js` (19):
  * 0 is a real height and never falls back to the condition's.
  * "Cleared" and "0" stay different.
  * A condition change only reaches walls that follow it.
  * Older walls are read the way the old code charged for them.
  * Every typed value that should be accepted or refused.
  * Copy, paste, duplicate and moving to another condition keep the state,
    and pasting at another scale re-measures only the length.
* `recalibration.test.js` (7):
  * After any scale change every shape matches measuring it fresh.
  * Hand-worked examples for A7, A9 and A11.
  * Points, counts and heights never move.
  * Going there and back gives the original numbers exactly.
* `wall-height-load.test.js` (18):
  * Save and reload keep every state and number.
  * Every way an older file stored a height loads at the number it was
    charged at.
  * Each correction comes with its note.
  * On a sheet with no scale, doubtful areas stay out of the totals.
* `wall-height-reports.test.js` (14):
  * The readout, CSV, API and breakdown agree with the height function and
    with a hand price.
  * Metric projects.
  * The API's input rules.
  * Huge heights refused everywhere.
* `scale-doors.test.js` (3) and `cutout-rescale.test.js` (6): A8 and A10.
* `cad/tests/test_preview_session.py` (45):
  * One move at a time.
  * Commit exactly as shown, as one undo step, with undo and redo.
  * Cancel puts everything back, including arrays.
  * A move of zero.
  * Nothing else can interfere mid-session.
  * One object vs a list, including groups.
  * Arrays compared with a freshly built array.
  * Empty arrays.
  * The same session run against a version of the stand-in that offers only
    real FreeCAD's transaction functions, with their exact signatures.
* `cad/tests/test_array_coherence.py` (7):
  * Counts of 1, 0 and -1.
  * An older file with a polar count of 0.
  * Circular arrays with a rotated base, checked against a separate formula.

Where two routes should do the same arithmetic, I compare the numbers
exactly, not "close enough". The test scenes use rotated, off-centre
positions, so a mix-up between "rotated" and "not rotated" can't hide.

**Quick scripts.** Every "How I made sure it was real" entry above came from
one. After each fix, the same script showed the right value: the Lobby now
314.16 SF, and a preview moved 10 twice now at x = 10.
* *Circular fix:* gives exactly the same output as the old code on 135
  layouts with an unrotated base.
* *Merged array tests:* 6 of 7 fail on the old array code, as they should.
  The seventh is meant to pass there.
* *Comment tidy-up:* I checked that the code itself didn't change.

**Worked by hand.**
* The demo wall: 734.4 pixels at 18 pixels per foot is 40.8 ft, and x 9 ft
  is 367.2 SF.
* The Lobby at 1/4": 314.16 SF.
* The cut-out's floor: 598.4 and 149.6 SF.
* An imported scale 1:r is r / 12 / 144 feet per pixel.
* 2.4 m is 7.874 ft.
* The circular array's positions, from a separate formula (agrees to within
  0.00000000000004).

**Not checked:**
* How much slower arrays are now that they always rebuild.
* The preview on real FreeCAD. I only ran it on the stand-in, including a
  version limited to real FreeCAD's transaction functions.


## Regressions considered

* *Could older files change their numbers?* Every way a height could be
  stored loads at the number the old code charged (one test covers them
  all), and the demo project loads with no notes. The exceptions are listed
  under Assumptions.
* *Could fixing rescaling change numbers that were right?* No: every kind of
  shape matches measuring it fresh, and going there and back through the API
  restores every number exactly.
* *Could anyone reading the CSV break?* The existing columns stay in the same
  order. One column is added at the end, and there's a test for it.
* *Did Move and Rotate change?* No. A committed preview gives exactly the
  same document as the commands, groups included.
* *Did arrays change?* The supplied array tests pass. Polar arrays with 2 or
  more are unchanged, and circular arrays with an unrotated base give exactly
  the same output. The real cost is that arrays now always rebuild, and I
  haven't measured that.
* *The stand-in now refuses a second transaction while one is open.* All the
  supplied tests still pass with that.


## Unresolved

The three I would deal with first, because each can put a wrong or misleading
number in front of someone ordering material:

| What | What I'd do next |
| --- | --- |
| **A: a negative condition height in a saved file is accepted without a word.** The first time a wall that follows it is recalculated, it gets a negative area. On the demo, a condition at -9 ft followed by a rescale gave a wall of -428.4 SF. I found this while writing this handoff. | Check condition heights on load the same way wall heights are checked: correct with a note, or refuse |
| **A: sheets imported before the A8 fix have a scale twice too large** (so areas four times too large), and the saved file can't tell them apart from a correctly scaled sheet | The team should re-check sheets marked `scale_source: "imported"` |
| **A: in a metric project, the readout text still shows feet and SF** for every kind of measurement, while the CSV and API use metres | Format the readout in the project's units |


## Assumptions

* **Older wall records.** No earlier build saved `height_source`. So I read
  an older wall the way the old code charged for it: a height that reads as
  a number above 0 (including text like "12") is the wall's own; no height,
  0, empty or unreadable means it follows the condition. That keeps every
  saved number. One catch: a wall given 0 by the half-built version loads as
  "follows the condition", because it was charged at the condition's height
  and there's no way to tell.
* **Where an older file's numbers do change.** Each case gets a note on load
  naming the wall and its old and new numbers. On a sheet with no scale yet,
  the wall is left uncalculated instead. Please confirm these before
  shipping.
  * a negative or infinite height, which the old code turned into an
    impossible area;
  * a wall marked as having its own height but with no usable value;
  * a wall saved with only some of its numbers.
* **The floor's "before" copy** (A10). If an older build left it at an old
  scale, loading recalculates it. That changes a number in the saved file,
  though nothing anyone sees in a report. Each one gets a note.
* **Polar and circular counts.** 1 means just the base, and 0 or less means
  no elements, the same as the other array type.
  * An older file with a polar count of 0 keeps showing 1 until the array
    next recalculates, then shows 0.
  * The other option was "0 means just the base", but that goes against the
    brief's "a computed zero is an answer".


## Confidence

| Claim | Confidence | Why |
| --- | --- | --- |
| A wall's height (its own, 0, or the condition's) is priced and shown the same everywhere | High | One function decides it; every report is tested against it and against hand-worked numbers |
| Older files load without their numbers changing, apart from the listed corrections | High | One test covers every way a height could be stored; the demo project is unchanged |
| Rescaling gives the same numbers as measuring fresh | High | Every kind of shape, hand-worked cases, and there-and-back exact |
| Preview: one move at a time, commit exactly as shown, cancel puts everything back, one undo step | High on the stand-in | Exact-number tests, including arrays |
| Preview on real FreeCAD | Moderate | Only run against a stand-in limited to FreeCAD's transaction functions, not FreeCAD itself. Real FreeCAD may behave in ways the stand-in doesn't copy |
| Arrays are correct now that they always rebuild | High that they're correct, unknown how much slower | Not timed on big documents |
| Metric projects | Moderate | The CSV and API are tested; the readout isn't converted |


## AI and tools

I used Claude Code as my coding assistant. I set the scope and priorities,
and decided which findings to fix and which to leave. For each step it read
the code, wrote a plan, wrote the tests first and showed them failing, then
wrote the fix. I reviewed and approved every plan and every step before it
was committed, sent many back, and asked for changes.

**Where it clearly helped:**

* Writing quick scripts to check a suspicion before writing a test (every row
  in Findings).
* Writing tests that run through every possible stored value.
* Spotting A10, where a comment and the code disagreed.

**What it suggested that was turned down or changed:**
* *Reading older heights stored as text, like "12", as "follows the
  condition".* Turned down: the old code charged "12" as 12 ft, so numbers
  would have changed.
* *Dealing with outside code committing mid-preview by noticing afterwards,
  or by just noting it here.* Turned down: neither keeps cancel exact.
  Instead, those calls are refused while a preview is open.
* *Adding an `owner=` argument to `openTransaction`.* Turned down: real
  FreeCAD doesn't have it, so the preview wouldn't even start there. Instead
  there's an optional lock the preview only uses if it's available, tested
  against a stand-in that offers only real FreeCAD's functions.
* *Making the stand-in's transactions also restore each object's change
  list.* Undone: real FreeCAD's don't, so the tests would have proved
  something that isn't true there.
* *Keeping the array's "skip the rebuild" shortcut, with a check that the
  copies are still right.* Two counter-examples broke each version of the
  check (the base's points changed; a shape inside the base closed up), so
  arrays now always rebuild.
* *Checking for huge heights separately in every place.* Replaced by one
  check where every price is calculated.

**What I checked myself:**
* The hand calculations above.
* Each script's output.
* That each test failed before its fix.
* That the comment tidy-up didn't change any code.


## Anything else

* **Questions for the team:**
  * Are supporting materials meant to be worked out from the total before
    waste is added (`rollup.js`)?
  * Should selecting an array together with its base move the copies only
    once?
  * Is a circular array's Center meant to be measured from the base?
* **The stand-ins.** `FreeCAD.py` and `Part.py` aren't the real FreeCAD;
  they're small Python versions so this runs without building it (see
  `cad/README.md`). Where mine behaves differently from FreeCAD, the code
  says so: opening a second transaction is refused (FreeCAD would commit the
  first), and the lock functions aren't in FreeCAD.
* **Where the tricky decisions are.** For A, the hardest decisions are in
  loading: `settleWallHeight`, `healDocument` and `settleCutoutSnapshots` in
  `document.js`. Read the "Wall height" comment in `model.js` first.
