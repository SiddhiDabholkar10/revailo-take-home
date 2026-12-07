"""Polar and circular counts at their edges, and the circular ring frame.

A count includes the base: 1 is the base alone, zero or less is no elements
(Count 0, no placements, no copies), as for an ortho array. Rings go around
the global Axis through base position + Center; turning the base turns each
copy, not the rings.

The base and the array are always off the origin and turned; polar scenes
also move the centre off the origin.
"""

import math

import unittest

from tests import _path  # noqa: F401

import FreeCAD as App

from draftmake.make_array import make_circular_array, make_polar_array
from draftmake.make_wire import make_rectangle
from tests.test_preview_session import (
    ARRAY_TURN, derived, describe, exact, fresh, turned_placement,
)

CENTRE = App.Vector(30, -10, 0)
SWEEPS = (90, 180, 360)


def polar_scene(name, number, angle):
    """A turned base and a polar array of it about an off-origin centre."""
    doc = App.newDocument(name)
    App.ActiveDocument = doc
    base = make_rectangle(10, 5, placement=turned_placement(), doc=doc)
    array = make_polar_array(base, number=number, angle=angle, center=CENTRE, doc=doc)
    array.Placement = ARRAY_TURN
    doc.recompute()
    return doc, base, array


def circular_scene(name, number):
    """A turned base and a circular array of it, rings that hold copies."""
    doc = App.newDocument(name)
    App.ActiveDocument = doc
    base = make_rectangle(10, 5, placement=turned_placement(), doc=doc)
    array = make_circular_array(base, r_distance=50, tan_distance=25,
                                number=number, doc=doc)
    array.Placement = ARRAY_TURN
    doc.recompute()
    return doc, base, array


class Checks(unittest.TestCase):

    def assert_base_alone(self, array, base, msg=None):
        """Count 1, the base's own placement, and one copy of the base there."""
        self.assertEqual(array.Count, 1, msg)
        self.assertEqual([exact(p) for p in array.PlacementList],
                         [exact(base.Placement)], msg)
        self.assertEqual(len(array.Shape.Children), 1, msg)
        copy = array.Shape.Children[0]
        self.assertEqual(exact(copy.Placement), exact(base.Placement), msg)
        self.assertEqual(describe(copy), describe(base.Shape), msg)

    def assert_empty(self, array, msg=None):
        """Count 0, no placements, and a shape with no copies in it."""
        self.assertEqual(array.Count, 0, msg)
        self.assertEqual(array.PlacementList, [], msg)
        self.assertIsNotNone(array.Shape, msg)
        self.assertEqual(array.Shape.Children, [], msg)
        self.assertEqual(array.Shape.Points, [], msg)


class ACountOfOneIsTheBaseAlone(Checks):
    """One element is the base; a partial sweep has nothing to divide."""

    def test_a_count_of_one_is_the_base_built_or_changed_to(self):
        for angle in SWEEPS:
            with self.subTest(f"polar built with 1, {angle} deg"):
                doc, base, array = polar_scene(f"polar-one-{angle}", 1, angle)
                self.assert_base_alone(array, base)
            with self.subTest(f"polar changed from 4 to 1, {angle} deg"):
                doc, base, array = polar_scene(f"polar-to-one-{angle}", 4, angle)
                self.assertEqual(array.Count, 4)
                array.NumberPolar = 1
                doc.recompute()
                self.assert_base_alone(array, base)
        with self.subTest("circular built with 1"):
            # the base counts as the first circle
            doc, base, array = circular_scene("circular-one", 1)
            self.assert_base_alone(array, base)


class ACountOfZeroOrLessHasNoElements(Checks):
    """Zero is an answer: the array says it holds nothing, never the base."""

    def test_a_count_of_zero_or_less_is_empty_built_or_changed_to(self):
        for number in (0, -1):
            for angle in (90, 360):
                with self.subTest(f"polar built with {number}, {angle} deg"):
                    doc, base, array = polar_scene(f"polar-{number}-{angle}", number, angle)
                    self.assert_empty(array)
                with self.subTest(f"polar changed from 4 to {number}, {angle} deg"):
                    doc, base, array = polar_scene(f"polar-to-{number}-{angle}", 4, angle)
                    self.assertEqual(array.Count, 4)
                    array.NumberPolar = number
                    doc.recompute()
                    self.assert_empty(array)
            with self.subTest(f"circular built with {number}"):
                doc, base, array = circular_scene(f"circular-{number}", number)
                self.assert_empty(array)
            with self.subTest(f"circular changed from 3 to {number}"):
                doc, base, array = circular_scene(f"circular-to-{number}", 3)
                self.assertGreater(array.Count, 1)
                array.NumberCircles = number
                doc.recompute()
                self.assert_empty(array)

    def test_setting_a_count_back_repopulates_the_array(self):
        with self.subTest("polar"):
            doc, base, array = polar_scene("polar-back", 0, 90)
            self.assert_empty(array)
            array.NumberPolar = 4
            doc.recompute()
            self.assertEqual(derived(array), fresh(
                make_polar_array, turned_placement(), ARRAY_TURN,
                number=4, angle=90, center=CENTRE))
        with self.subTest("circular"):
            doc, base, array = circular_scene("circular-back", 0)
            self.assert_empty(array)
            array.NumberCircles = 3
            doc.recompute()
            self.assertEqual(derived(array), fresh(
                make_circular_array, turned_placement(), ARRAY_TURN,
                r_distance=50, tan_distance=25, number=3))


def older_file_with_polar_count_zero(name):
    """A reopened file from an older build: a polar array with NumberPolar
    0, saved as the base alone (Count 1). The stand-in has no file format,
    so an array of 1 is saved, NumberPolar set to 0 in the buffer, and
    reopened. An unrelated rectangle sits beside it."""
    doc, base, array = polar_scene(name, 1, 360)
    other = make_rectangle(4, 4, doc=doc)
    doc.recompute()
    buf = doc.saveToBuffer()
    for entry_name, _type, _proxy, _touched, props in buf:
        if entry_name == array.Name:
            ptype, group, pdoc, _value, enum, mode, status = props["NumberPolar"]
            props["NumberPolar"] = (ptype, group, pdoc, 0, enum, mode, status)
    doc.restoreFromBuffer(buf)
    return doc, base, array, other


class AnOlderFileWithAPolarCountOfZero(Checks):
    """The file's numbers stand until the array next runs; from then on
    the array says what NumberPolar 0 means now: no elements."""

    def test_reopening_keeps_what_the_file_carried(self):
        doc, base, array, other = older_file_with_polar_count_zero("older-open")
        self.assertEqual(array.NumberPolar, 0)
        self.assert_base_alone(array, base, "right after reopening")
        doc.recompute()
        self.assert_base_alone(array, base, "a recompute with nothing to do")
        other.touch()
        doc.recompute()
        self.assert_base_alone(array, base, "a recompute that does not run the array")

    def test_the_first_recompute_that_runs_the_array_empties_it(self):
        triggers = {
            "the array touched": lambda base, array: array.touch(),
            "its base moved": lambda base, array: setattr(
                base, "Placement", App.Placement(App.Vector(1, 2, 0), App.Rotation())),
        }
        for label, trigger in triggers.items():
            with self.subTest(label):
                doc, base, array, other = older_file_with_polar_count_zero(f"older-{label}")
                trigger(base, array)
                doc.recompute()
                self.assert_empty(array)


BASE_AT = App.Vector(100, 20, 5)
RING_CENTRE = App.Vector(30, -10, 0)
TURNS = {
    "90 deg about X": App.Rotation(App.Vector(1, 0, 0), 90),
    "37 deg about (1,1,0)": App.Rotation(App.Vector(1, 1, 0), 37),
}
AXES = {"Z": App.Vector(0, 0, 1), "X": App.Vector(1, 0, 0)}
TURNED_CASES = [(f"{t}, axis {a}", TURNS[t], AXES[a]) for t in TURNS for a in AXES]
TOL = 1e-9


def ring_scene(name, turn, axis, center=RING_CENTRE):
    """A base at BASE_AT turned by `turn`, and a circular array of it about
    `axis` (rings of 12 and 25), itself off the origin and turned."""
    doc = App.newDocument(name)
    App.ActiveDocument = doc
    base = make_rectangle(10, 5, placement=App.Placement(BASE_AT, turn), doc=doc)
    array = make_circular_array(base, r_distance=50, tan_distance=25, number=3,
                                axis=axis, center=center, doc=doc)
    array.Placement = ARRAY_TURN
    doc.recompute()
    return doc, base, array


def where_the_rings_put_them(base_placement, r_distance, tan_distance, axis,
                             center, circle_number):
    """Every element's placement, worked out independently: the base, then
    for ring `k` each copy `j` is the base moved `k * r_distance` across the
    axis, turned `j * 360 / n` degrees about the global `axis` through base
    position + `center`."""
    lead = App.Vector(1, 0, 0) if axis.x == 0 and axis.z == 0 else App.Vector(0, 1, 0)
    direction = axis.cross(lead).normalize()
    pivot = base_placement.Base + center
    out = [App.Placement(base_placement)]
    for k in range(1, circle_number):
        rc = k * r_distance
        n = math.floor(2 * rc * math.pi / tan_distance)
        moved = App.Placement(base_placement)
        moved.Base = moved.Base + App.Vector(direction).multiply(rc)
        for j in range(n):
            ring = App.Placement(App.Vector(), App.Rotation(axis, j * (360.0 / n)), pivot)
            out.append(ring * moved)
    return out


class ARingIsDrawnAroundTheAxisHoweverTheBaseIsTurned(unittest.TestCase):
    """Turning the base turns each copy; it does not tilt the rings."""

    def assert_same_placements(self, got, want, msg):
        self.assertEqual(len(got), len(want), msg)
        for i, (g, w) in enumerate(zip(got, want)):
            self.assertTrue(g.Base.isEqual(w.Base, TOL),
                            f"{msg}: element {i} at {g.Base}, want {w.Base}")
            self.assertTrue(g.Rotation.isSame(w.Rotation, TOL),
                            f"{msg}: element {i} turned {g.Rotation}, want {w.Rotation}")

    def test_a_turned_base_turns_its_copies_and_leaves_the_rings_where_they_were(self):
        for label, turn, axis in TURNED_CASES:
            with self.subTest(label):
                _, base, turned = ring_scene("turned", turn, axis)
                _, _, twin = ring_scene("twin", App.Rotation(), axis)
                self.assertEqual(turned.Count, twin.Count, label)
                unit = App.Vector(axis).normalize()
                for i, (p, q) in enumerate(zip(turned.PlacementList, twin.PlacementList)):
                    self.assertTrue(p.Base.isEqual(q.Base, TOL),
                                    f"{label}: element {i} at {p.Base}, twin at {q.Base}")
                    want = q.Rotation.multiply(turn)
                    self.assertTrue(p.Rotation.isSame(want, TOL),
                                    f"{label}: element {i} turned {p.Rotation}, want {want}")
                    off_plane = (p.Base - base.Placement.Base).dot(unit)
                    self.assertAlmostEqual(off_plane, 0.0, delta=TOL,
                                           msg=f"{label}: element {i} is {off_plane} off the plane")

    def test_every_copy_is_where_the_centre_and_axis_put_it(self):
        # unturned cases passed before the frame fix: they pin what Center means
        cases = [(f"unturned, axis {a}", App.Rotation(), AXES[a]) for a in AXES] + TURNED_CASES
        for label, turn, axis in cases:
            with self.subTest(label):
                _, base, array = ring_scene("rings", turn, axis)
                self.assert_same_placements(
                    array.PlacementList,
                    where_the_rings_put_them(base.Placement, 50, 25, axis, RING_CENTRE, 3),
                    label)

if __name__ == "__main__":
    unittest.main()
