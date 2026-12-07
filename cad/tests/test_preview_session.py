"""The preview session's contract, as the brief states it.

A session holds ONE transformation over a set of objects. Whatever was set
last is what the document shows, measured from where each object stood when
the session opened, never from where an earlier preview left it.

"Exactly" is meant literally: placements are compared component by
component, with no tolerance, wherever two routes do the same arithmetic.
"""

import unittest

from tests import _path  # noqa: F401

import FreeCAD as App

from draftfunctions.preview import begin_preview
from draftfunctions.rotate import rotate
from draftmake.make_wire import make_rectangle


def exact(placement):
    """A placement as raw numbers, so equality means bit-for-bit equal."""
    b = placement.Base
    return (b.x, b.y, b.z) + tuple(placement.Rotation.Q)


def turned_placement():
    """A non-identity placement: off the origin and turned 30 deg about Z.

    Global-centre and local-centre rotations agree only on the identity,
    so this is the placement that tells the two frames apart.
    """
    return App.Placement(App.Vector(5, 7, 0), App.Rotation(App.Vector(0, 0, 1), 30))


class ShowsOneTransformation(unittest.TestCase):
    """Setting a transformation replaces the last one; nothing accumulates."""

    def setUp(self):
        self.doc = App.newDocument("preview-one")
        App.ActiveDocument = self.doc
        self.a = make_rectangle(10, 5, doc=self.doc)
        self.b = make_rectangle(4, 4, placement=turned_placement(), doc=self.doc)
        self.doc.recompute()
        self.originals = {o.Name: App.Placement(o.Placement) for o in (self.a, self.b)}

    def shows(self, obj, transform):
        """Assert `obj` shows exactly `transform` applied to its original."""
        want = App.Placement(transform) * self.originals[obj.Name]
        self.assertEqual(exact(obj.Placement), exact(want))

    def shows_original(self, obj):
        self.assertEqual(exact(obj.Placement), exact(self.originals[obj.Name]))

    def test_a_second_move_replaces_the_first(self):
        s = begin_preview([self.a, self.b])
        s.move(App.Vector(10, 0, 0))
        s.move(App.Vector(3, 0, 0))
        self.assertTrue(self.a.Placement.Base.isEqual(App.Vector(3, 0, 0), 1e-9))
        self.assertTrue(self.b.Placement.Base.isEqual(App.Vector(8, 7, 0), 1e-9))
        self.shows(self.b, App.Placement(App.Vector(3, 0, 0), App.Rotation()))

    def test_dragging_back_and_forth_does_not_accumulate(self):
        s = begin_preview([self.a, self.b])
        for x in (1, 5, -4, 12, 7, 2):
            s.move(App.Vector(x, x, 0))
        self.assertTrue(self.a.Placement.Base.isEqual(App.Vector(2, 2, 0), 1e-9))
        self.shows(self.b, App.Placement(App.Vector(2, 2, 0), App.Rotation()))

    def test_a_rotation_replaces_a_move(self):
        s = begin_preview([self.a, self.b])
        s.move(App.Vector(10, 0, 0))
        s.rotate(90, App.Vector(0, 0, 0), App.Vector(0, 0, 1))
        # by hand: (5, 7) turned 90 deg about the origin is (-7, 5); no x+10 left
        self.assertTrue(self.a.Placement.Base.isEqual(App.Vector(0, 0, 0), 1e-9))
        self.assertTrue(self.b.Placement.Base.isEqual(App.Vector(-7, 5, 0), 1e-9))
        self.assertAlmostEqual(self.b.Placement.Rotation.Angle, App.Rotation(
            App.Vector(0, 0, 1), 120).Angle, places=12)

    def test_repeated_rotations_show_only_the_last_angle(self):
        s = begin_preview([self.b])
        for _ in range(12):
            s.rotate(30, App.Vector(0, 0, 0), App.Vector(0, 0, 1))
        # twelve 30 deg steps would come back round to the start; one shows 30
        self.assertFalse(self.b.Placement.isSame(self.originals[self.b.Name], 1e-6))
        self.shows(self.b, App.Placement(
            App.Vector(), App.Rotation(App.Vector(0, 0, 1), 30), App.Vector(0, 0, 0)))

    def test_a_move_then_a_zero_move_shows_the_originals(self):
        s = begin_preview([self.a, self.b])
        s.move(App.Vector(10, -4, 2))
        s.move(App.Vector(0, 0, 0))
        self.shows_original(self.a)
        self.shows_original(self.b)

    def test_a_zero_degree_rotation_shows_the_originals(self):
        s = begin_preview([self.a, self.b])
        s.rotate(45, App.Vector(3, 1, 0), App.Vector(0, 0, 1))
        s.rotate(0, App.Vector(3, 1, 0), App.Vector(0, 0, 1))
        self.shows_original(self.a)
        self.shows_original(self.b)

    def test_a_zero_move_as_the_first_transformation_shows_the_originals(self):
        s = begin_preview([self.a, self.b])
        s.move(App.Vector(0, 0, 0))
        self.shows_original(self.a)
        self.shows_original(self.b)


class ShowsTransformTimesOriginal(unittest.TestCase):
    """Every object shows `transform * original`, in global coordinates."""

    def build(self, name):
        doc = App.newDocument(name)
        App.ActiveDocument = doc
        a = make_rectangle(10, 5, doc=doc)
        b = make_rectangle(4, 4, placement=turned_placement(), doc=doc)
        doc.recompute()
        return doc, a, b

    def test_a_general_transform_is_applied_to_each_original(self):
        doc, a, b = self.build("preview-general")
        originals = {o.Name: App.Placement(o.Placement) for o in (a, b)}
        t1 = App.Placement(App.Vector(1, 2, 3), App.Rotation(App.Vector(1, 0, 0), 15))
        t2 = App.Placement(App.Vector(-4, 0, 1), App.Rotation(App.Vector(0, 1, 1), 40),
                           App.Vector(2, 2, 0))
        s = begin_preview([a, b])
        s.set_transform(t1)
        s.set_transform(t2)
        for obj in (a, b):
            self.assertEqual(exact(obj.Placement), exact(t2 * originals[obj.Name]))
        self.assertEqual(exact(s.transform), exact(t2))

    def test_a_previewed_rotation_matches_rotate_about_a_global_centre(self):
        # the same rotation, once through a preview and once through
        # rotate(..., comp=True) on an identical document
        centre = App.Vector(3, -2, 0)
        axis = App.Vector(0, 0, 1)

        _, pa, pb = self.build("preview-rotate")
        s = begin_preview([pa, pb])
        s.move(App.Vector(9, 9, 0))  # an earlier preview must leave no trace
        s.rotate(72, centre, axis)

        _, ra, rb = self.build("direct-rotate")
        for obj in (ra, rb):
            obj.Placement.rotate(centre, axis, 72, comp=True)

        self.assertEqual(exact(pa.Placement), exact(ra.Placement))
        self.assertEqual(exact(pb.Placement), exact(rb.Placement))

    def test_a_previewed_rotation_matches_the_rotate_command(self):
        centre = App.Vector(-6, 4, 0)
        axis = App.Vector(0, 0, 1)

        _, pa, pb = self.build("preview-rotate-cmd")
        s = begin_preview([pa, pb])
        s.rotate(-110, centre, axis)

        _, ra, rb = self.build("rotate-cmd")
        rotate([ra, rb], -110, centre, axis)

        self.assertEqual(exact(pa.Placement), exact(ra.Placement))
        self.assertEqual(exact(pb.Placement), exact(rb.Placement))

    def test_the_rotation_centre_is_global_not_the_objects_own_frame(self):
        # by hand: b sits at (5, 7) turned 30 deg; a half turn about the
        # global point (5, 0) puts its origin at (5, -7), whatever b's own
        # rotation is. A centre read in b's frame would land elsewhere.
        _, _, b = self.build("preview-frame")
        s = begin_preview([b])
        s.rotate(180, App.Vector(5, 0, 0), App.Vector(0, 0, 1))
        self.assertTrue(b.Placement.Base.isEqual(App.Vector(5, -7, 0), 1e-9))


if __name__ == "__main__":
    unittest.main()
