"""What an array's numbers mean at their edges, and which frame a ring
is drawn in.

A polar or circular count is how many elements the array holds, the base
included. So a count of one is the base alone, and a count of zero or less
is an array with no elements at all: Count 0, no placements, no copies. A
computed zero is an answer, exactly as it already is for an ortho array.

In every scene the base and the array are off the origin and turned, so
nothing passes only because a placement is the identity. Polar scenes also
put the centre off the origin; circular scenes keep the default centre.

A circular array's rings go around its Axis, in global coordinates, about
a centre stated as an offset from the base's position. How the base itself
is turned decides how each copy is turned, never where the rings lie.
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

    def test_a_polar_array_of_one_is_its_base_whatever_the_sweep(self):
        for angle in SWEEPS:
            with self.subTest(angle=angle):
                doc, base, array = polar_scene(f"polar-one-{angle}", 1, angle)
                self.assert_base_alone(array, base)

    def test_changing_a_polar_count_to_one_leaves_the_base_alone(self):
        for angle in SWEEPS:
            with self.subTest(angle=angle):
                doc, base, array = polar_scene(f"polar-to-one-{angle}", 4, angle)
                self.assertEqual(array.Count, 4)
                array.NumberPolar = 1
                doc.recompute()
                self.assert_base_alone(array, base)

    def test_a_circular_array_of_one_ring_is_its_base(self):
        # the base counts as the first circle
        doc, base, array = circular_scene("circular-one", 1)
        self.assert_base_alone(array, base)


class ACountOfZeroOrLessHasNoElements(Checks):
    """Zero is an answer: the array says it holds nothing, never the base."""

    def test_a_polar_array_built_with_zero_or_less_has_no_elements(self):
        for number in (0, -1):
            for angle in (90, 360):
                with self.subTest(number=number, angle=angle):
                    doc, base, array = polar_scene(f"polar-{number}-{angle}", number, angle)
                    self.assert_empty(array)

    def test_changing_a_polar_count_to_zero_or_less_empties_the_array(self):
        for number in (0, -1):
            for angle in (90, 360):
                with self.subTest(number=number, angle=angle):
                    doc, base, array = polar_scene(f"polar-to-{number}-{angle}", 4, angle)
                    self.assertEqual(array.Count, 4)
                    array.NumberPolar = number
                    doc.recompute()
                    self.assert_empty(array)

    def test_a_circular_array_built_with_zero_or_less_has_no_elements(self):
        for number in (0, -1):
            with self.subTest(number=number):
                doc, base, array = circular_scene(f"circular-{number}", number)
                self.assert_empty(array)

    def test_changing_a_circular_count_to_zero_or_less_empties_the_array(self):
        for number in (0, -1):
            with self.subTest(number=number):
                doc, base, array = circular_scene(f"circular-to-{number}", 3)
                self.assertGreater(array.Count, 1)
                array.NumberCircles = number
                doc.recompute()
                self.assert_empty(array)

    def test_setting_a_polar_count_back_repopulates_it(self):
        doc, base, array = polar_scene("polar-back", 0, 90)
        self.assert_empty(array)
        array.NumberPolar = 4
        doc.recompute()
        self.assertEqual(derived(array), fresh(
            make_polar_array, turned_placement(), ARRAY_TURN,
            number=4, angle=90, center=CENTRE))

    def test_setting_a_circular_count_back_repopulates_it(self):
        doc, base, array = circular_scene("circular-back", 0)
        self.assert_empty(array)
        array.NumberCircles = 3
        doc.recompute()
        self.assertEqual(derived(array), fresh(
            make_circular_array, turned_placement(), ARRAY_TURN,
            r_distance=50, tan_distance=25, number=3))


def older_file_with_polar_count_zero(name):
    """A document reopened from a file an older build wrote: a polar array
    with NumberPolar 0, which that build derived as the base alone (Count 1,
    [base], one copy).

    The stand-in has no file format, so this edits the saved buffer: the
    array is built with NumberPolar 1 (which the older build derived the same
    way), saved, its NumberPolar is set to 0 in the buffer, and the buffer
    is reopened. An unrelated rectangle sits beside it.
    """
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
        doc, base, array, other = older_file_with_polar_count_zero("older-array")
        array.touch()
        doc.recompute()
        self.assert_empty(array)

    def test_moving_the_base_after_reopening_empties_the_array(self):
        doc, base, array, other = older_file_with_polar_count_zero("older-base")
        base.Placement = App.Placement(App.Vector(1, 2, 0), App.Rotation())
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
    """A base at BASE_AT turned by `turn`, and a circular array of it (two
    rings around it, 12 and 25 copies) about `axis`, the array itself
    placed off the origin and turned."""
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
    """Every element's placement, worked out independently of the array.

    The base is the first element. Ring `k` holds as many copies as fit at
    `tan_distance` apart around a circle of radius `k * r_distance`. Copy
    `j` of a ring is the base moved `k * r_distance` along the lead
    direction (perpendicular to the axis), then turned `j` steps of
    360 / n degrees about `axis` through base position + `center`, in
    global coordinates.
    """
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

    def test_a_turned_base_puts_its_copies_where_an_unturned_one_would(self):
        for label, turn, axis in TURNED_CASES:
            with self.subTest(label):
                _, _, turned = ring_scene("turned", turn, axis)
                _, _, twin = ring_scene("twin", App.Rotation(), axis)
                self.assertEqual(turned.Count, twin.Count, label)
                for i, (p, q) in enumerate(zip(turned.PlacementList, twin.PlacementList)):
                    self.assertTrue(p.Base.isEqual(q.Base, TOL),
                                    f"{label}: element {i} at {p.Base}, twin at {q.Base}")

    def test_each_copy_carries_its_ring_turn_on_top_of_the_base_turn(self):
        for label, turn, axis in TURNED_CASES:
            with self.subTest(label):
                _, _, turned = ring_scene("turned", turn, axis)
                _, _, twin = ring_scene("twin", App.Rotation(), axis)
                self.assertEqual(turned.Count, twin.Count, label)
                for i, (p, q) in enumerate(zip(turned.PlacementList, twin.PlacementList)):
                    want = q.Rotation.multiply(turn)
                    self.assertTrue(p.Rotation.isSame(want, TOL),
                                    f"{label}: element {i} turned {p.Rotation}, want {want}")

    def test_every_copy_lies_in_the_plane_through_the_base_across_the_axis(self):
        for label, turn, axis in TURNED_CASES:
            with self.subTest(label):
                _, base, array = ring_scene("plane", turn, axis)
                unit = App.Vector(axis).normalize()
                for i, p in enumerate(array.PlacementList):
                    off_plane = (p.Base - base.Placement.Base).dot(unit)
                    self.assertAlmostEqual(off_plane, 0.0, delta=TOL,
                                           msg=f"{label}: element {i} is {off_plane} off the plane")

    def test_an_unturned_base_gets_the_rings_the_centre_describes(self):
        # passes before the frame fix: pins what Center means (an offset from
        # the base's position, global axes), so the fix cannot change it
        for axis_name, axis in AXES.items():
            with self.subTest(axis=axis_name):
                _, base, array = ring_scene("unturned", App.Rotation(), axis)
                self.assert_same_placements(
                    array.PlacementList,
                    where_the_rings_put_them(base.Placement, 50, 25, axis, RING_CENTRE, 3),
                    f"unturned, axis {axis_name}")

    def test_a_turned_base_gets_the_rings_the_centre_describes(self):
        for label, turn, axis in TURNED_CASES:
            with self.subTest(label):
                _, base, array = ring_scene("turned", turn, axis)
                self.assert_same_placements(
                    array.PlacementList,
                    where_the_rings_put_them(base.Placement, 50, 25, axis, RING_CENTRE, 3),
                    label)


if __name__ == "__main__":
    unittest.main()
