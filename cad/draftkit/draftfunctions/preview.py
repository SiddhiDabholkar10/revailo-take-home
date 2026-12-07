# SPDX-License-Identifier: LGPL-2.1-or-later
# ***************************************************************************
# *   Copyright (c) 2026 FreeCAD Developers                                  *
# *   This program is free software under the LGPL; see LICENCE.             *
# ***************************************************************************
"""Previewable placement.

Move, Rotate and Scale each apply their transformation the moment they are
called. The interactive tools want to SHOW a transformation first and only
write it into the document when the user accepts it, and they want to do that
for a whole selection at once rather than one object at a time.

A `PreviewSession` holds a transformation over a set of objects. While the
session is open the document shows the transformed state; `commit` makes it
permanent as a single undoable step and `cancel` puts everything back.

What the session does:

* It holds ONE transformation. `set_transform`, `move` and `rotate` each
  replace the last one, and every object shows the transformation applied
  to where it stood when the session opened, so dragging back and forth
  never accumulates. A zero move or a 0 degree rotation is an ordinary
  transformation: it shows the originals.
* One object is a set of one. A single object and a list holding it go
  through the same group expansion and filtering, as `move` and `rotate`
  do; a group's contents are transformed, the group's own placement is not.
* `commit` keeps exactly what was shown, as one undo step whose undo
  returns the document to its state before the session opened. `cancel`
  restores placements and derived state exactly, downstream objects
  included, and leaves nothing on the undo stack.
* Selected arrays and arrays downstream of the selection (an array that
  moved itself, or one whose base moved) are recomputed while the preview
  shows, so they are right after a commit as well as after a cancel.

How it does that, and what it refuses, is on `PreviewSession`.
"""

import FreeCAD as App

from draftutils import gui_utils
from draftutils import utils


class PreviewSession:
    """A transformation shown over a set of objects before it is committed.

    The session owns one document transaction for its whole life, opened
    with the session. Everything the preview changes (placements, and the
    derived state its recomputes rebuild downstream) happens inside it, so:

    * `commit` closes the transaction. The document already shows the
      transformation, so nothing is re-applied: what is committed is exactly
      what was shown, and it is one undo step whose undo returns the
      document to where it was before the session opened.
    * `cancel` aborts the transaction, which restores every property and
      touched flag exactly and leaves nothing on the undo stack.

    A transaction keeps each scripted object's proxy by reference, so it
    does not roll back a proxy's record of what changed since its last
    execute (`props_changed`), and the preview's recomputes clear those
    records on every object they run, downstream ones included. The session
    therefore saves every proxy's record when it opens and puts it back on
    cancel: nothing is left for a later recompute to trip over, and nothing
    pending before the session is lost. Undo of a committed session cannot
    do the same (the session is not running then): a record the preview
    consumed comes back empty, which makes the next recompute rebuild in
    full rather than take the placement-only shortcut. The result is the
    same; a record claiming less change than happened is never left.

    One transaction cannot restore two documents, and cannot be shared with
    whoever opened one already, so a selection spanning documents and a
    document with a pending transaction are both refused before anything
    changes.

    The session calls only FreeCAD's own transaction API:
    `openTransaction(name)`, `commitTransaction()`, `abortTransaction()`.
    Where the document also offers `claimTransaction` / `releaseTransaction`
    (the kernel stand-in does; FreeCAD does not), the session claims its
    transaction for its whole life, so nothing outside it can commit, abort,
    undo or redo under it. Without them the session works the same, minus
    that safeguard.
    """

    def __init__(self, objects, label="Preview"):
        # one object is a set of one: it goes through the same group
        # expansion and filtering as a list, exactly as move / rotate do
        selection = objects if isinstance(objects, list) else [objects]
        self.objects = utils.filter_objects(utils.get_group_contents(selection))

        if not self.objects:
            raise ValueError("A preview needs at least one object.")

        self.label = label
        self.document = self.objects[0].Document
        if any(obj.Document is not self.document for obj in self.objects):
            raise ValueError("A preview works on objects of one document only.")
        if self.document.HasPendingTransaction:
            raise RuntimeError(
                "The document already has a transaction open; "
                "commit or abort it before starting a preview."
            )

        # A group carries no geometry of its own: its contents (already in
        # the set) are transformed, its own placement is not, as in move /
        # rotate.
        self._transformed = [
            obj for obj in self.objects
            if not obj.isDerivedFrom("App::DocumentObjectGroup") and hasattr(obj, "Placement")
        ]
        self.transform = App.Placement()
        self._originals = {obj.Name: App.Placement(obj.Placement) for obj in self.objects}
        self._records = self._change_records()
        self.document.openTransaction(self.label)
        self._safeguard("claimTransaction")
        self._active = True

    # -- state -------------------------------------------------------------
    @property
    def is_active(self):
        return self._active

    def original_placement(self, obj):
        """The placement `obj` had when the session opened."""
        return App.Placement(self._originals[obj.Name])

    def placements(self):
        """What the preview is currently showing, per object."""
        return {obj.Name: App.Placement(obj.Placement) for obj in self.objects}

    # -- driving the preview ----------------------------------------------
    def set_transform(self, placement):
        """Show `placement`, applied in global coordinates, over the set.

        A session holds one transformation, not a history: each object shows
        `placement * original`, where original is the placement it had when
        the session opened. Setting a new transformation replaces the last
        one, so dragging back and forth never accumulates, and an identity
        (a zero move, a 0 deg rotation) shows the originals. Groups in the
        set keep their own placement; their contents are transformed.
        """
        self._check_active()
        self.transform = App.Placement(placement)
        for obj in self._transformed:
            obj.Placement = self.transform * self._originals[obj.Name]
        self.document.recompute()
        return self

    def move(self, vector):
        """Show a translation by `vector`."""
        return self.set_transform(App.Placement(App.Vector(vector), App.Rotation()))

    def rotate(self, angle, center=App.Vector(0, 0, 0), axis=App.Vector(0, 0, 1)):
        """Show a rotation of `angle` degrees about `axis` through `center`."""
        return self.set_transform(
            App.Placement(App.Vector(0, 0, 0), App.Rotation(axis, angle), App.Vector(center))
        )

    # -- ending the session ------------------------------------------------
    def commit(self):
        """Keep what the preview shows, as one undoable step.

        The document already shows the transformation, so closing the
        session's transaction is all there is to do: re-applying it would
        commit something other than what was shown.
        """
        self._check_active()
        self._safeguard("releaseTransaction")
        self.document.commitTransaction()
        self._active = False
        gui_utils.select(self.objects)
        return self.objects

    def cancel(self):
        """Put the document back exactly as it was when the session opened."""
        if not self._active:
            return self.objects
        self._safeguard("releaseTransaction")
        self.document.abortTransaction()
        self._restore_change_records()
        self._active = False
        return self.objects

    def _check_active(self):
        if not self._active:
            raise RuntimeError("This preview session has already ended.")

    def _change_records(self):
        """Every proxy's `props_changed` (None when it has none), per object."""
        records = {}
        for obj in self.document.Objects:
            proxy = obj.Proxy
            if proxy is not None:
                changed = getattr(proxy, "props_changed", None)
                records[obj.Name] = None if changed is None else list(changed)
        return records

    def _restore_change_records(self):
        for obj in self.document.Objects:
            proxy = obj.Proxy
            if proxy is None or obj.Name not in self._records:
                continue
            changed = self._records[obj.Name]
            if changed is not None:
                proxy.props_changed = list(changed)
            elif hasattr(proxy, "props_changed"):
                del proxy.props_changed

    def _safeguard(self, method):
        """Claim or release the session's transaction, where the document
        offers that safeguard (not part of FreeCAD's API)."""
        call = getattr(self.document, method, None)
        if call is not None:
            call(self)


def begin_preview(objects, label="Preview"):
    """Open a preview session over `objects`."""
    return PreviewSession(objects, label=label)
