"""The preview session's contract.

A session shows ONE transformation, the last one set, measured from where
each object stood when the session opened. "Exactly" is literal: placements
are compared bit for bit wherever two routes do the same arithmetic.
"""

import unittest

from tests import _path  # noqa: F401

import FreeCAD as App
import Part

from draftfunctions.move import move
from draftfunctions.preview import begin_preview
from draftfunctions.rotate import rotate
from draftmake.make_array import make_ortho_array, make_polar_array
from draftmake.make_wire import make_rectangle


def exact(placement):
    """A placement as raw numbers, so equality means bit-for-bit equal."""
    b = placement.Base
    return (b.x, b.y, b.z) + tuple(placement.Rotation.Q)


def without_records(state):
    """`document_state` minus the proxies' change records."""
    return {name: {k: v for k, v in entry.items() if k != "props_changed"}
            for name, entry in state.items()}


def document_state(doc):
    """Per object, everything a reader or a later recompute could see:
    placement, touched flag, Count / PlacementList, shape points and the
    proxy's `props_changed`."""
    state = {}
    for obj in doc.Objects:
        entry = {"placement": exact(obj.Placement), "touched": obj.isTouched}
        if hasattr(obj, "Count"):
            entry["Count"] = obj.Count
            entry["PlacementList"] = [exact(p) for p in obj.PlacementList]
        shape = obj.Shape if "Shape" in obj.PropertiesList else None
        entry["shape"] = None if shape is None else [(p.x, p.y, p.z) for p in shape.Points]
        proxy = obj.Proxy
        changed = getattr(proxy, "props_changed", None) if proxy is not None else None
        entry["props_changed"] = None if changed is None else list(changed)
        state[obj.Name] = entry
    return state


def turned_placement():
    """Off the origin and turned 30 deg about Z: global and local rotation
    centres disagree here, unlike on the identity."""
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

    def test_dragging_back_and_forth_does_not_accumulate(self):
        s = begin_preview([self.a, self.b])
        for x in (10, 1, 5, -4, 12, 7, 2):
            s.move(App.Vector(x, x, 0))
        # by hand: only the last move shows, (2, 2) from each original
        self.assertTrue(self.a.Placement.Base.isEqual(App.Vector(2, 2, 0), 1e-9))
        self.assertTrue(self.b.Placement.Base.isEqual(App.Vector(7, 9, 0), 1e-9))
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

    def test_a_zero_move_or_a_zero_degree_rotation_shows_the_originals(self):
        cases = {
            "zero move first": [lambda s: s.move(App.Vector(0, 0, 0))],
            "move, then zero move": [lambda s: s.move(App.Vector(10, -4, 2)),
                                     lambda s: s.move(App.Vector(0, 0, 0))],
            "turn, then 0 deg": [lambda s: s.rotate(45, App.Vector(3, 1, 0), App.Vector(0, 0, 1)),
                                 lambda s: s.rotate(0, App.Vector(3, 1, 0), App.Vector(0, 0, 1))],
        }
        for label, steps in cases.items():
            with self.subTest(label):
                s = begin_preview([self.a, self.b])
                for step in steps:
                    step(s)
                self.shows_original(self.a)
                self.shows_original(self.b)
                s.cancel()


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

    def test_a_previewed_rotation_matches_the_rotate_command(self):
        # the rotate command turns about a GLOBAL centre (comp=True)
        centre = App.Vector(-6, 4, 0)
        axis = App.Vector(0, 0, 1)

        _, pa, pb = self.build("preview-rotate-cmd")
        s = begin_preview([pa, pb])
        s.move(App.Vector(9, 9, 0))  # an earlier preview must leave no trace
        s.rotate(-110, centre, axis)

        _, ra, rb = self.build("rotate-cmd")
        rotate([ra, rb], -110, centre, axis)

        self.assertEqual(exact(pa.Placement), exact(ra.Placement))
        self.assertEqual(exact(pb.Placement), exact(rb.Placement))

    def test_the_rotation_centre_is_global_not_the_objects_own_frame(self):
        # by hand: a half turn of (5, 7) about the global point (5, 0) gives
        # (5, -7); a centre read in b's own frame would land elsewhere
        _, _, b = self.build("preview-frame")
        s = begin_preview([b])
        s.rotate(180, App.Vector(5, 0, 0), App.Vector(0, 0, 1))
        self.assertTrue(b.Placement.Base.isEqual(App.Vector(5, -7, 0), 1e-9))


def build_scene(name):
    """A turned panel, a 3-element array of it (downstream), and a second
    panel."""
    doc = App.newDocument(name)
    App.ActiveDocument = doc
    panel = make_rectangle(10, 5, placement=turned_placement(), doc=doc)
    array = make_ortho_array(panel, n_x=3, n_y=1)
    other = make_rectangle(4, 4, placement=App.Placement(App.Vector(0, 50, 0), App.Rotation()),
                           doc=doc)
    doc.recompute()
    return doc, panel, array, other


class CommitIsWhatWasShown(unittest.TestCase):
    """Commit writes exactly the shown state, as one undoable step."""

    def setUp(self):
        self.doc, self.panel, self.array, self.other = build_scene("commit")

    def test_the_committed_document_is_exactly_the_shown_one(self):
        s = begin_preview([self.panel, self.other])
        s.move(App.Vector(30, 0, 0))
        s.rotate(37, App.Vector(2, 3, 0), App.Vector(0, 0, 1))
        shown = document_state(self.doc)
        s.commit()
        self.assertEqual(document_state(self.doc), shown)

    def test_commit_is_one_named_undo_step_between_before_and_committed(self):
        before = document_state(self.doc)
        names = self.doc.UndoNames
        s = begin_preview([self.panel, self.other], label="Move panels")
        s.move(App.Vector(1, 0, 0))
        s.move(App.Vector(12, -3, 0))
        s.rotate(-64, App.Vector(5, 5, 0), App.Vector(0, 0, 1))
        s.commit()
        committed = document_state(self.doc)
        self.assertEqual(self.doc.UndoNames, names + ["Move panels"])
        self.assertFalse(self.doc.HasPendingTransaction)
        self.assertTrue(self.doc.undo())
        self.assertEqual(document_state(self.doc), before, "undo returns to before the session")
        self.assertTrue(self.doc.redo())
        self.assertEqual(document_state(self.doc), committed, "redo returns to the commit")

    def test_undo_restores_an_edit_that_was_pending_before_the_session(self):
        # The array has a pending, unrecomputed edit; the preview's recompute
        # consumes its change record. Undo restores properties and touched
        # flags but not the record (proxies are kept by reference), which is
        # safe: it only forces a full rebuild. So the outcome is pinned: undo
        # then recompute equals a twin that never had a session.
        twin, _, twin_array, _ = build_scene("undo-pending-twin")
        for doc, array in ((self.doc, self.array), (twin, twin_array)):
            array.Placement = App.Placement(App.Vector(1, 0, 0), App.Rotation())
        before = document_state(self.doc)
        self.assertEqual(before[self.array.Name]["props_changed"], ["Placement"])

        s = begin_preview([self.other])
        s.move(App.Vector(0, 9, 0))
        s.commit()
        committed = document_state(self.doc)
        self.doc.undo()
        after = document_state(self.doc)

        self.assertEqual(without_records(after), without_records(before))
        for name, entry in after.items():
            self.assertIn(entry["props_changed"], (None, before[name]["props_changed"]), name)
        self.doc.redo()
        self.assertEqual(document_state(self.doc), committed)
        self.doc.undo()
        self.doc.recompute()
        twin.recompute()
        self.assertEqual(document_state(self.doc), document_state(twin))

    def test_a_commit_equals_the_move_and_rotate_commands(self):
        centre, axis = App.Vector(-3, 8, 0), App.Vector(0, 0, 1)
        commands = {
            "move": (lambda s: s.move(App.Vector(99, 99, 0)).move(App.Vector(17, -4, 3)),
                     lambda objs: move(objs, App.Vector(17, -4, 3))),
            "rotate": (lambda s: s.rotate(140, centre, axis),
                       lambda objs: rotate(objs, 140, centre, axis)),
        }
        for name, (preview, command) in commands.items():
            with self.subTest(name):
                doc, panel, _, other = build_scene(f"commit-{name}")
                preview(begin_preview([panel, other])).commit()

                cmd_doc, cmd_panel, _, cmd_other = build_scene(f"{name}-cmd")
                command([cmd_panel, cmd_other])
                cmd_doc.recompute()

                self.assertEqual(document_state(doc), document_state(cmd_doc))


class CancelRestoresExactly(unittest.TestCase):
    """Cancel puts back placements and derived state, and leaves no trace."""

    def setUp(self):
        self.doc, self.panel, self.array, self.other = build_scene("cancel")

    def test_cancel_restores_placements_and_derived_state_exactly(self):
        before = document_state(self.doc)
        s = begin_preview([self.panel, self.other])
        s.move(App.Vector(30, 0, 0))
        s.rotate(90, App.Vector(0, 0, 0), App.Vector(0, 0, 1))
        s.cancel()
        self.assertEqual(document_state(self.doc), before)

    def test_cancel_leaves_the_undo_and_redo_stacks_as_they_were(self):
        self.doc.openTransaction("earlier edit")
        self.other.Placement = App.Placement(App.Vector(0, 60, 0), App.Rotation())
        self.doc.recompute()
        self.doc.commitTransaction()
        self.doc.openTransaction("undone edit")
        self.other.Placement = App.Placement(App.Vector(0, 70, 0), App.Rotation())
        self.doc.recompute()
        self.doc.commitTransaction()
        self.doc.undo()

        s = begin_preview([self.panel])
        s.move(App.Vector(5, 0, 0))
        s.cancel()

        self.assertEqual(self.doc.UndoNames, ["earlier edit"])
        self.assertFalse(self.doc.HasPendingTransaction)
        self.assertTrue(self.doc.redo(), "cancel must not throw away the redo step")
        self.assertTrue(self.other.Placement.Base.isEqual(App.Vector(0, 70, 0), 1e-9))

    def test_after_cancel_moving_the_base_still_rederives_the_array(self):
        s = begin_preview([self.array])
        s.move(App.Vector(100, 0, 0))
        s.cancel()
        moved = App.Placement(App.Vector(5, 0, 0), App.Rotation())
        self.panel.Placement = moved
        self.doc.recompute()

        doc = App.newDocument("fresh-array")
        App.ActiveDocument = doc
        fresh = make_ortho_array(make_rectangle(10, 5, placement=moved, doc=doc), n_x=3, n_y=1)
        self.assertEqual([exact(p) for p in self.array.PlacementList],
                         [exact(p) for p in fresh.PlacementList])
        self.assertEqual(self.array.Count, fresh.Count)

    def test_cancel_keeps_an_edit_made_before_the_session_pending(self):
        # an unrecomputed edit must survive the preview's recomputes
        self.other.Points = [App.Vector(0, 0, 0), App.Vector(8, 0, 0), App.Vector(8, 8, 0)]
        before = document_state(self.doc)
        self.assertTrue(before[self.other.Name]["touched"])

        s = begin_preview([self.panel])
        s.move(App.Vector(30, 0, 0))
        s.cancel()

        self.assertEqual(document_state(self.doc), before)
        self.doc.recompute()
        self.assertEqual(len(self.other.Shape.Points), 3)


class ZeroTransformationIsATransformation(unittest.TestCase):
    """A zero move and a 0 deg rotation commit as ordinary steps."""

    def test_a_zero_move_and_a_zero_turn_end_like_any_other(self):
        zeros = {
            "zero move": lambda s: s.move(App.Vector(10, 0, 0)).move(App.Vector(0, 0, 0)),
            "zero turn": lambda s: s.rotate(0, App.Vector(4, 4, 0), App.Vector(0, 0, 1)),
        }
        for label, drag in zeros.items():
            for end in ("commit", "cancel"):
                with self.subTest(f"{label}, {end}"):
                    doc, panel, _, other = build_scene(f"zero-{end}")
                    before = document_state(doc)
                    names = doc.UndoNames
                    s = drag(begin_preview([panel, other], label="Zero"))
                    getattr(s, end)()
                    self.assertEqual(document_state(doc), before)
                    if end == "commit":
                        self.assertEqual(doc.UndoNames, names + ["Zero"], "one step")
                        doc.undo()
                        self.assertEqual(document_state(doc), before)
                    else:
                        self.assertEqual(doc.UndoNames, names, "no step")


class OneSessionOwnsTheTransaction(unittest.TestCase):
    """A session needs the document's transaction to itself."""

    def setUp(self):
        self.doc, self.panel, self.array, self.other = build_scene("owner")

    def test_the_document_reports_a_pending_transaction_and_will_not_replace_it(self):
        self.assertFalse(self.doc.HasPendingTransaction)
        self.doc.openTransaction("first")
        self.assertTrue(self.doc.HasPendingTransaction)
        self.other.Placement = App.Placement(App.Vector(0, 60, 0), App.Rotation())
        with self.assertRaises(RuntimeError):
            self.doc.openTransaction("second")
        self.doc.abortTransaction()
        self.assertFalse(self.doc.HasPendingTransaction)
        self.assertTrue(self.other.Placement.Base.isEqual(App.Vector(0, 50, 0), 1e-9))

    def test_a_claimed_transaction_closes_only_once_its_owner_releases_it(self):
        # stand-in safeguard, not FreeCAD API: see the Document docstring
        owner, stranger = object(), object()
        with self.assertRaises(RuntimeError, msg="only a pending transaction can be claimed"):
            self.doc.claimTransaction(owner)
        self.doc.openTransaction("owned")
        self.doc.claimTransaction(owner)
        self.other.Placement = App.Placement(App.Vector(0, 60, 0), App.Rotation())
        for refused in (self.doc.commitTransaction, self.doc.abortTransaction,
                        lambda: self.doc.claimTransaction(stranger),
                        lambda: self.doc.releaseTransaction(stranger)):
            with self.assertRaises(RuntimeError):
                refused()
        self.assertTrue(self.doc.HasPendingTransaction)
        self.doc.releaseTransaction(owner)
        self.doc.abortTransaction()
        self.assertFalse(self.doc.HasPendingTransaction)
        self.assertTrue(self.other.Placement.Base.isEqual(App.Vector(0, 50, 0), 1e-9))

    def give_the_document_history(self):
        """One step to undo and one to redo, both on `other`."""
        for label, y in (("earlier edit", 60), ("undone edit", 70)):
            self.doc.openTransaction(label)
            self.other.Placement = App.Placement(App.Vector(0, y, 0), App.Rotation())
            self.doc.recompute()
            self.doc.commitTransaction()
        self.doc.undo()

    def test_outside_transaction_calls_during_a_session_are_refused_and_cancel_is_exact(self):
        self.give_the_document_history()
        before = document_state(self.doc)
        names = self.doc.UndoNames
        s = begin_preview([self.panel])
        s.move(App.Vector(10, 0, 0))
        shown = document_state(self.doc)
        for outside in (lambda: self.doc.openTransaction("someone else"),
                        self.doc.commitTransaction, self.doc.abortTransaction,
                        self.doc.undo, self.doc.redo):
            with self.assertRaises(RuntimeError):
                outside()
            self.assertEqual(document_state(self.doc), shown)
        self.assertTrue(s.is_active)
        self.assertTrue(self.doc.HasPendingTransaction)
        s.cancel()
        self.assertEqual(document_state(self.doc), before)
        self.assertEqual(self.doc.UndoNames, names)
        # the history the session sat on top of is intact and usable again
        self.assertTrue(self.doc.redo())
        self.assertTrue(self.other.Placement.Base.isEqual(App.Vector(0, 70, 0), 1e-9))
        self.assertTrue(self.doc.undo())
        self.assertTrue(self.doc.undo())
        self.assertTrue(self.other.Placement.Base.isEqual(App.Vector(0, 50, 0), 1e-9))

    def test_outside_transaction_calls_during_a_session_are_refused_and_commit_is_once(self):
        self.give_the_document_history()
        before = document_state(self.doc)
        names = self.doc.UndoNames
        s = begin_preview([self.panel], label="Move panel")
        s.move(App.Vector(10, 0, 0))
        shown = document_state(self.doc)
        for outside in (lambda: self.doc.openTransaction("someone else"),
                        self.doc.commitTransaction, self.doc.abortTransaction,
                        self.doc.undo, self.doc.redo):
            with self.assertRaises(RuntimeError):
                outside()
        s.commit()
        self.assertEqual(document_state(self.doc), shown)
        self.assertEqual(self.doc.UndoNames, names + ["Move panel"])
        self.doc.undo()
        self.assertEqual(document_state(self.doc), before)

    def test_a_session_is_refused_while_the_document_has_a_pending_transaction(self):
        self.doc.openTransaction("user edit")
        self.other.Placement = App.Placement(App.Vector(0, 60, 0), App.Rotation())
        before = document_state(self.doc)
        with self.assertRaises(RuntimeError):
            begin_preview([self.panel])
        self.assertEqual(document_state(self.doc), before)
        # the user's transaction is still theirs, intact
        self.doc.commitTransaction()
        self.assertEqual(self.doc.UndoNames, ["user edit"])
        self.doc.undo()
        self.assertTrue(self.other.Placement.Base.isEqual(App.Vector(0, 50, 0), 1e-9))

    def test_one_session_at_a_time_and_a_new_one_once_it_ends(self):
        first = begin_preview([self.panel])
        first.move(App.Vector(10, 0, 0))
        with self.assertRaises(RuntimeError):
            begin_preview([self.other])
        self.assertTrue(first.is_active)
        self.assertTrue(self.panel.Placement.Base.isEqual(App.Vector(15, 7, 0), 1e-9))
        first.commit()
        begin_preview([self.panel]).cancel()
        self.assertTrue(begin_preview([self.panel]).is_active)

    def test_a_selection_spanning_two_documents_is_refused(self):
        doc2 = App.newDocument("owner-2")
        App.ActiveDocument = doc2
        stranger = make_rectangle(3, 3, doc=doc2)
        doc2.recompute()
        before = (document_state(self.doc), document_state(doc2))
        names = (self.doc.UndoNames, doc2.UndoNames)
        with self.assertRaises(ValueError):
            begin_preview([self.panel, stranger])
        self.assertEqual((document_state(self.doc), document_state(doc2)), before)
        self.assertEqual((self.doc.UndoNames, doc2.UndoNames), names)
        self.assertFalse(self.doc.HasPendingTransaction)
        self.assertFalse(doc2.HasPendingTransaction)



def build_grouped(name):
    """A wire in a group in an outer group, plus a loose wire. Both groups
    have non-identity placements, so moving one by mistake would show."""
    doc = App.newDocument(name)
    App.ActiveDocument = doc
    inner_wire = make_rectangle(10, 5, placement=turned_placement(), doc=doc)
    outer_wire = make_rectangle(4, 4, doc=doc)
    loose = make_rectangle(2, 2, placement=App.Placement(App.Vector(0, 80, 0), App.Rotation()),
                           doc=doc)
    inner = doc.addObject("App::DocumentObjectGroup", "Inner")
    inner.addObject(inner_wire)
    inner.Placement = App.Placement(App.Vector(1, 2, 0), App.Rotation(App.Vector(0, 0, 1), 10))
    outer = doc.addObject("App::DocumentObjectGroup", "Outer")
    outer.addObject(outer_wire)
    outer.addObject(inner)
    outer.Placement = App.Placement(App.Vector(3, 3, 0), App.Rotation())
    doc.recompute()
    return doc, outer, inner, outer_wire, inner_wire, loose


def drive(session):
    """The same drag on every session these tests compare."""
    session.move(App.Vector(40, 0, 0))
    session.rotate(25, App.Vector(2, -1, 0), App.Vector(0, 0, 1))
    return session


class OneObjectIsASetOfOne(unittest.TestCase):
    """`begin_preview(x)` and `begin_preview([x])` do the same thing."""

    def names(self, session):
        return [o.Name for o in session.objects]

    def test_a_single_object_and_a_list_of_it_open_the_same_objects(self):
        doc, outer, inner, outer_wire, inner_wire, loose = build_grouped("single")
        expected = {
            "wire": (loose, {loose.Name}),
            "group": (outer, {outer.Name, outer_wire.Name, inner.Name, inner_wire.Name}),
        }
        for label, (obj, names) in expected.items():
            with self.subTest(label):
                s = begin_preview(obj)
                single = self.names(s)
                s.cancel()
                listed = begin_preview([obj])
                self.assertEqual(single, self.names(listed))
                self.assertEqual(set(single), names)
                listed.cancel()

    def assert_same_commit(self, pick):
        """Commit the same drag over `pick(objects)` given alone and in a
        list, on two identical documents; the documents must end the same."""
        ended = []
        for wrap in (lambda o: o, lambda o: [o]):
            doc, *objects = build_grouped(f"same-commit-{len(ended)}")
            drive(begin_preview(wrap(pick(objects)), label="Drag")).commit()
            ended.append((document_state(doc), doc.UndoNames))
        self.assertEqual(ended[0], ended[1])

    def test_a_single_object_commits_like_a_list_of_it(self):
        for label, index in (("wire", 4), ("group", 0)):  # loose, outer
            with self.subTest(label):
                self.assert_same_commit(lambda objs: objs[index])

    def test_a_single_group_cancels_exactly(self):
        doc, outer, *_ = build_grouped("single-group-cancel")
        before = document_state(doc)
        drive(begin_preview(outer)).cancel()
        self.assertEqual(document_state(doc), before)


class AGroupCarriesItsContents(unittest.TestCase):
    """A group's contents move, its own placement does not (as move / rotate)."""

    def setUp(self):
        (self.doc, self.outer, self.inner, self.outer_wire, self.inner_wire,
         self.loose) = build_grouped("group")
        self.originals = {o.Name: App.Placement(o.Placement) for o in self.doc.Objects}

    def test_the_contents_move_and_the_groups_do_not(self):
        for selection in (self.outer, [self.outer]):
            s = begin_preview(selection)
            t = App.Placement(App.Vector(40, 0, 0), App.Rotation())
            s.set_transform(t)
            for wire in (self.outer_wire, self.inner_wire):
                self.assertEqual(exact(wire.Placement), exact(t * self.originals[wire.Name]))
            for group in (self.outer, self.inner):
                self.assertEqual(exact(group.Placement), exact(self.originals[group.Name]))
            self.assertEqual(exact(self.loose.Placement), exact(self.originals[self.loose.Name]))
            s.cancel()

    def test_a_member_listed_beside_its_group_moves_once(self):
        s = begin_preview([self.outer, self.inner_wire, self.inner])
        s.move(App.Vector(40, 0, 0))
        want = App.Placement(App.Vector(40, 0, 0), App.Rotation()) * self.originals[self.inner_wire.Name]
        self.assertEqual(exact(self.inner_wire.Placement), exact(want))

    def test_a_committed_group_equals_the_move_and_rotate_commands(self):
        centre, axis = App.Vector(2, -1, 0), App.Vector(0, 0, 1)
        commands = {
            "move": (lambda s: s.move(App.Vector(17, -4, 3)),
                     lambda g: move(g, App.Vector(17, -4, 3))),
            "rotate": (lambda s: s.rotate(25, centre, axis),
                       lambda g: rotate(g, 25, centre, axis)),
        }
        for name, (preview, command) in commands.items():
            with self.subTest(name):
                doc, outer, *_ = build_grouped(f"group-{name}")
                preview(begin_preview(outer)).commit()
                cmd_doc, cmd_outer, *_ = build_grouped(f"group-{name}-cmd")
                command(cmd_outer)
                cmd_doc.recompute()
                self.assertEqual(document_state(doc), document_state(cmd_doc))


ARRAY_TURN = App.Placement(App.Vector(-20, 30, 0), App.Rotation(App.Vector(0, 0, 1), -15))


def derived(array):
    """What an array derives: Count, PlacementList, the shape's points, and
    each copy described in full (points alone miss closed / open, children
    and height)."""
    shape = array.Shape
    return {
        "Count": array.Count,
        "PlacementList": [exact(p) for p in array.PlacementList],
        "children": None if shape is None else len(shape.Children),
        "points": None if shape is None else [(p.x, p.y, p.z) for p in shape.Points],
        "copies": None if shape is None else [describe(c) for c in shape.Children],
    }


def describe(shape):
    """A shape as plain data, recursively."""
    return {
        "kind": shape.ShapeType,
        "closed": getattr(shape, "Closed", None),
        "height": getattr(shape, "Height", None),
        "area": shape.Area,
        "length": shape.Length,
        "points": [(p.x, p.y, p.z) for p in shape.Points],
        "children": [describe(c) for c in getattr(shape, "Children", [])],
    }


def fresh(kind, base_placement, array_placement, base_edit=None, **params):
    """A freshly built array on these placements: the expected values.
    `base_edit(base)` changes the base before the array exists."""
    doc = App.newDocument("fresh")
    App.ActiveDocument = doc
    base = make_rectangle(10, 5, placement=base_placement, doc=doc)
    if base_edit is not None:
        base_edit(base)
        doc.recompute()
    array = kind(base, **params)
    array.Placement = array_placement
    doc.recompute()
    return derived(array)


def build_array_scene(name, kind=make_ortho_array, **params):
    """A turned base and an array of it, itself off the origin and turned."""
    doc = App.newDocument(name)
    App.ActiveDocument = doc
    base = make_rectangle(10, 5, placement=turned_placement(), doc=doc)
    array = kind(base, **params)
    array.Placement = ARRAY_TURN
    doc.recompute()
    return doc, base, array


ORTHO = dict(n_x=3, n_y=2)
T = App.Placement(App.Vector(40, -10, 0), App.Rotation(App.Vector(0, 0, 1), 30),
                  App.Vector(5, 5, 0))


class DownstreamArraysAreRightWhenTheSessionEnds(unittest.TestCase):
    """Base, array or both previewed: the derived state matches a fresh
    array on the final placements."""

    def assert_consistent(self, array):
        """Count, PlacementList and the shape's copies describe one thing."""
        self.assertEqual(array.Count, len(array.PlacementList))
        self.assertEqual(len(array.Shape.Children), array.Count)
        for child, pl in zip(array.Shape.Children, array.PlacementList):
            self.assertEqual(exact(child.Placement), exact(pl))

    def run_case(self, which, end, kind=make_ortho_array, params=ORTHO):
        doc, base, array = build_array_scene(f"{which}-{end}", kind, **params)
        before = document_state(doc)
        selection = {"base": [base], "array": [array], "both": [base, array]}[which]
        s = begin_preview(selection)
        s.set_transform(T)
        moved_base = T * turned_placement() if which in ("base", "both") else turned_placement()
        moved_array = T * ARRAY_TURN if which in ("array", "both") else ARRAY_TURN
        expected = fresh(kind, moved_base, moved_array, **params)
        self.assertEqual(derived(array), expected, "while the preview is showing")
        if end == "commit":
            s.commit()
            self.assertEqual(derived(array), expected)
        else:
            s.cancel()
            self.assertEqual(document_state(doc), before)
            self.assertEqual(derived(array), fresh(kind, turned_placement(), ARRAY_TURN, **params))
        self.assert_consistent(array)

    def test_whatever_was_previewed_and_however_the_session_ended(self):
        for which in ("base", "array", "both"):
            for end in ("commit", "cancel"):
                with self.subTest(f"{which} previewed, then {end}"):
                    self.run_case(which, end)
        with self.subTest("polar array and its base, then commit"):
            self.run_case("both", "commit", make_polar_array,
                          dict(number=4, angle=180, center=App.Vector(30, 0, 0)))

    def test_undo_after_both_were_committed_matches_a_fresh_array(self):
        doc, base, array = build_array_scene("both-undo", **ORTHO)
        s = begin_preview([base, array])
        s.set_transform(T)
        s.commit()
        doc.undo()
        doc.recompute()
        self.assertEqual(derived(array), fresh(make_ortho_array, turned_placement(), ARRAY_TURN, **ORTHO))

    def test_moving_an_array_and_its_base_in_one_recompute_rederives_it(self):
        # the same, without a preview
        doc, base, array = build_array_scene("both-direct", **ORTHO)
        base.Placement = T * turned_placement()
        array.Placement = T * ARRAY_TURN
        doc.recompute()
        self.assertEqual(derived(array),
                         fresh(make_ortho_array, T * turned_placement(), T * ARRAY_TURN, **ORTHO))


def reshape(base):
    """A different outline at the same placement: an L instead of a box."""
    base.Points = [App.Vector(0, 0, 0), App.Vector(12, 0, 0), App.Vector(12, 3, 0),
                   App.Vector(4, 3, 0), App.Vector(4, 9, 0), App.Vector(0, 9, 0)]


def open_up(base):
    base.Closed = False


class CopiesFollowTheBasesGeometry(unittest.TestCase):
    """The copies are the base's current shape; placements alone cannot
    show a stale copy."""

    def test_base_geometry_and_array_placement_changed_in_one_recompute(self):
        for edit in (reshape, open_up):
            doc, base, array = build_array_scene(f"geom-{edit.__name__}", **ORTHO)
            edit(base)
            array.Placement = T * ARRAY_TURN
            doc.recompute()
            self.assertEqual(derived(array),
                             fresh(make_ortho_array, turned_placement(), T * ARRAY_TURN,
                                   base_edit=edit, **ORTHO), edit.__name__)

    def test_a_previewed_array_over_a_base_edited_before_the_session(self):
        # the base is reshaped, not yet recomputed, when the preview opens
        for end in ("commit", "cancel"):
            doc, base, array = build_array_scene(f"geom-preview-{end}", **ORTHO)
            reshape(base)
            before = document_state(doc)
            s = begin_preview([array])
            s.set_transform(T)
            expected = fresh(make_ortho_array, turned_placement(), T * ARRAY_TURN,
                             base_edit=reshape, **ORTHO)
            self.assertEqual(derived(array), expected, "while the preview is showing")
            if end == "commit":
                s.commit()
                self.assertEqual(derived(array), expected)
            else:
                s.cancel()
                self.assertEqual(document_state(doc), before)
                doc.recompute()
                self.assertEqual(derived(array),
                                 fresh(make_ortho_array, turned_placement(), ARRAY_TURN,
                                       base_edit=reshape, **ORTHO))

    def test_a_compound_base_whose_child_closed_with_the_array_moving(self):
        # a compound whose open child closes (area 0 -> 50), same points,
        # in the same recompute as the array's own placement change
        outline = [App.Vector(0, 0, 0), App.Vector(10, 0, 0),
                   App.Vector(10, 5, 0), App.Vector(0, 5, 0)]

        def holding(closed):
            return Part.makeCompound([Part.makePolygon(outline, closed=closed)])

        doc, base, array = shaped_array_scene("compound", holding(False))
        base.Shape = holding(True)
        array.Placement = T * ARRAY_TURN
        doc.recompute()

        _, _, expected = shaped_array_scene("compound-fresh", holding(True), T * ARRAY_TURN)
        self.assertEqual(derived(array), derived(expected))
        self.assertEqual(base.Shape.Area, 50)
        self.assertEqual(array.Shape.Area, 50 * array.Count)


def shaped_array_scene(name, shape, array_placement=ARRAY_TURN):
    """An array over a plain feature whose shape is set directly."""
    doc = App.newDocument(name)
    App.ActiveDocument = doc
    base = doc.addObject("Part::Feature", "Shaped")
    base.Shape = shape
    base.Placement = turned_placement()
    array = make_ortho_array(base, **ORTHO)
    array.Placement = array_placement
    doc.recompute()
    return doc, base, array


class AnArrayWithNoElementsSaysSo(unittest.TestCase):
    """A computed zero is an answer: Count 0, no placements, no copies."""

    def assert_empty(self, array):
        self.assertEqual(array.Count, 0)
        self.assertEqual(array.PlacementList, [])
        self.assertIsNotNone(array.Shape)
        self.assertEqual(array.Shape.Children, [])
        self.assertEqual(array.Shape.Points, [])

    def test_any_direction_set_to_zero_empties_a_populated_array(self):
        for prop in ("NumberX", "NumberY", "NumberZ"):
            with self.subTest(prop):
                doc, base, array = build_array_scene(f"zero-{prop}", **ORTHO)
                self.assertEqual(array.Count, 6)
                setattr(array, prop, 0)
                doc.recompute()
                self.assert_empty(array)

    def test_an_array_built_with_zero_elements_reports_none(self):
        doc, base, array = build_array_scene("zero-built", n_x=0, n_y=2)
        self.assert_empty(array)

    def test_setting_it_back_repopulates_it(self):
        doc, base, array = build_array_scene("zero-back", **ORTHO)
        array.NumberX = 0
        doc.recompute()
        array.NumberX = 3
        doc.recompute()
        self.assertEqual(derived(array), fresh(make_ortho_array, turned_placement(), ARRAY_TURN, **ORTHO))

    def test_a_preview_over_an_empty_array_commits_and_cancels_cleanly(self):
        for which in ("array", "base", "both"):
            for end in ("commit", "cancel"):
                doc, base, array = build_array_scene(f"zero-{which}-{end}", n_x=0, n_y=2)
                before = document_state(doc)
                names = doc.UndoNames
                selection = {"base": [base], "array": [array], "both": [base, array]}[which]
                s = begin_preview(selection, label="Drag")
                s.set_transform(T)
                self.assert_empty(array)
                if end == "commit":
                    s.commit()
                    self.assert_empty(array)
                    self.assertEqual(doc.UndoNames, names + ["Drag"])
                    doc.undo()
                else:
                    s.cancel()
                    self.assertEqual(doc.UndoNames, names)
                self.assertEqual(document_state(doc), before, f"{which} {end}")
                self.assert_empty(array)


class RealApiDocument(App.Document):
    """A document with FreeCAD's exact transaction signatures and no
    claim / release safeguard. Every call is recorded."""

    _NOT_IN_FREECAD = ("claimTransaction", "releaseTransaction")

    def __init__(self, name):
        super().__init__(name)
        self.calls = []

    def __getattribute__(self, name):
        if name in type(self)._NOT_IN_FREECAD:
            raise AttributeError(name)
        return super().__getattribute__(name)

    def openTransaction(self, name="", /):
        self.calls.append(("open", name))
        App.Document.openTransaction(self, name)

    def commitTransaction(self, /):
        self.calls.append(("commit",))
        App.Document.commitTransaction(self)

    def abortTransaction(self, /):
        self.calls.append(("abort",))
        App.Document.abortTransaction(self)


class WorksOnTheRealTransactionApi(unittest.TestCase):
    """The preview needs nothing FreeCAD's document does not offer."""

    def setUp(self):
        self.doc = RealApiDocument("real-api")
        App.ActiveDocument = self.doc
        self.panel = make_rectangle(10, 5, placement=turned_placement(), doc=self.doc)
        self.array = make_ortho_array(self.panel, n_x=3, n_y=1)
        self.doc.recompute()
        self.doc.calls.clear()

    def test_the_double_offers_only_the_real_api(self):
        self.assertFalse(hasattr(self.doc, "claimTransaction"))
        with self.assertRaises(TypeError):
            self.doc.openTransaction("x", owner=object())
        self.assertEqual(self.doc.calls, [])

    def test_a_session_opens_and_cancels_exactly(self):
        before = document_state(self.doc)
        s = begin_preview([self.panel], label="Move panel")
        s.move(App.Vector(10, 0, 0))
        s.cancel()
        self.assertEqual(document_state(self.doc), before)
        self.assertEqual(self.doc.UndoNames, [])
        self.assertEqual(self.doc.calls, [("open", "Move panel"), ("abort",)])

    def test_a_session_commits_once_and_undoes_to_before(self):
        before = document_state(self.doc)
        s = begin_preview([self.panel], label="Move panel")
        s.move(App.Vector(10, 0, 0))
        shown = document_state(self.doc)
        s.commit()
        self.assertEqual(document_state(self.doc), shown)
        self.assertEqual(self.doc.UndoNames, ["Move panel"])
        self.assertEqual(self.doc.calls, [("open", "Move panel"), ("commit",)])
        self.doc.undo()
        self.assertEqual(document_state(self.doc), before)

    def test_transactions_here_keep_proxies_by_reference(self):
        # a transaction does not roll back a proxy's own attributes
        self.doc.openTransaction("edit")
        self.panel.Placement = App.Placement(App.Vector(1, 0, 0), App.Rotation())
        self.assertEqual(self.panel.Proxy.props_changed, ["Placement"])
        self.doc.abortTransaction()
        self.assertEqual(self.panel.Proxy.props_changed, ["Placement"])

    def test_cancel_restores_a_change_record_the_preview_consumed(self):
        # the preview's recompute clears the array's pending record; cancel
        # must restore it, since the transaction will not
        self.array.Placement = App.Placement(App.Vector(1, 0, 0), App.Rotation())
        before = document_state(self.doc)
        self.assertEqual(before[self.array.Name]["props_changed"], ["Placement"])
        s = begin_preview([self.panel])
        s.move(App.Vector(10, 0, 0))
        self.assertIsNone(getattr(self.array.Proxy, "props_changed", None))
        s.cancel()
        self.assertEqual(document_state(self.doc), before)

    def test_a_session_is_still_refused_over_a_pending_transaction(self):
        self.doc.openTransaction("user edit")
        with self.assertRaises(RuntimeError):
            begin_preview([self.panel])
        self.assertEqual(self.doc.calls, [("open", "user edit")])


if __name__ == "__main__":
    unittest.main()
