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

* One transformation: each `set_transform`, `move` or `rotate` replaces the
  last, applied to where each object stood when the session opened. A zero
  move or 0 degree rotation shows the originals.
* One object is a set of one, expanded like a list; a group's contents are
  transformed, not the group's own placement.
* `commit` keeps exactly what was shown as one undo step. `cancel` restores
  placements and derived state exactly and leaves no undo step.
* Selected and downstream arrays are recomputed while the preview shows,
  so they are right after either ending.

How, and what it refuses: see `PreviewSession`.
"""

import FreeCAD as App

from draftutils import gui_utils
from draftutils import utils


class PreviewSession:
    """A transformation shown over a set of objects before it is committed.

    The session owns one document transaction, opened with it:

    * `commit` closes it. Nothing is re-applied, so what is committed is
      exactly what was shown, as one undo step back to before the session.
    * `cancel` aborts it, restoring every property and touched flag and
      leaving no undo step.

    A transaction keeps proxies by reference, so it does not roll back a
    proxy's `props_changed`, which the preview's recomputes clear. The
    session saves every record at open and restores it on cancel. Undo
    cannot (the session is gone by then): a consumed record comes back
    empty, which only forces a full rebuild, never a missed one.

    Refused before anything changes: a selection spanning documents (one
    transaction cannot restore two) and a document with a pending
    transaction.

    Only FreeCAD's transaction API is called. Where the document also offers
    `claimTransaction` / `releaseTransaction` (the stand-in does), the
    session claims its transaction so nothing outside can commit, abort, undo
    or redo under it; without them it works the same, minus that safeguard.
    """

    def __init__(self, objects, label="Preview"):
        # one object is a set of one, expanded like a list (as move / rotate)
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

        # A group has no geometry: its contents move, its placement does not.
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

        Each object shows `placement * original` (its placement when the
        session opened), so a new transformation replaces the last and an
        identity shows the originals.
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

        The document already shows it, so this only closes the transaction.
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
