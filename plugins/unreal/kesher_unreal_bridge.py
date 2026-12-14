"""KesherAI Unreal Editor Bridge (Python 3.7 compatible).

Wraps actor, transform, material and asset mutations in
``unreal.ScopedEditorTransaction`` so every public helper is a single
undo step in the Unreal Editor (Ctrl+Z reverts it completely).

Compatible with UE4.27's bundled Python 3.7 interpreter.  Avoids
walrus operators, positional-only params and other 3.8+ syntax.
"""

from __future__ import annotations

import sys
from typing import Any, Dict, List, Optional, Sequence, Tuple

try:
    import unreal  # type: ignore
except ImportError as exc:  # pragma: no cover - only runs inside UE
    raise RuntimeError(
        "This module must be executed inside the Unreal Editor Python interpreter."
    ) from exc


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _transaction(label: str) -> "unreal.ScopedEditorTransaction":
    """Create a scoped transaction compatible with UE4.27."""
    return unreal.ScopedEditorTransaction(label)


def _get_editor_world() -> "unreal.EditorWorld":
    """Return the current editor world or raise."""
    world = unreal.EditorLevelLibrary.get_editor_world()
    if world is None:
        raise RuntimeError("No editor world available; open a level first.")
    return world


def _load_asset(path: str) -> Any:
    """Load an asset by path, raising if missing."""
    asset = unreal.EditorAssetLibrary.load_asset(path)
    if asset is None:
        raise ValueError("Asset not found: {}".format(path))
    return asset


def _find_actor(label: str) -> "unreal.Actor":
    """Find an actor by its label in the editor world."""
    actors = unreal.EditorLevelLibrary.get_all_level_actors()
    for actor in actors:
        if actor.get_actor_label() == label:
            return actor
    raise KeyError("Actor not found: {}".format(label))


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def spawn_actor(
    class_path: str,
    label: str,
    location: Optional[Sequence[float]] = None,
    rotation: Optional[Sequence[float]] = None,
    scale: Optional[Sequence[float]] = None,
    properties: Optional[Dict[str, Any]] = None,
) -> str:
    """Spawn an actor of ``class_path`` and set editor properties atomically.

    Parameters
    ----------
    class_path:
        Blueprint or native class path, e.g. ``"/Game/BP_Cube.BP_Cube_C"``.
    label:
        Unique actor label used later by :func:`transform_actor`.
    location / rotation / scale:
        Optional ``(x, y, z)`` tuples applied via ``set_editor_property``.
    properties:
        Optional mapping of editor property names to values.

    Returns
    -------
    str
        The spawned actor's label (same as ``label``).
    """
    cls = unreal.find_class(class_path)
    if cls is None:
        raise ValueError("Class not found: {}".format(class_path))

    loc = unreal.Vector(*location) if location else unreal.Vector(0.0, 0.0, 0.0)
    rot = unreal.Rotator(*rotation) if rotation else unreal.Rotator(0.0, 0.0, 0.0)

    with _transaction("Kesher Spawn Actor"):
        actor = unreal.EditorLevelLibrary.spawn_actor_from_class(cls, loc, rot)
        if actor is None:
            raise RuntimeError("Failed to spawn actor of class {}".format(class_path))
        actor.set_actor_label(label)
        if scale is not None:
            actor.set_editor_property("relative_scale3d", unreal.Vector(*scale))
        if properties:
            for name, value in properties.items():
                actor.set_editor_property(name, value)
    return label


def transform_actor(
    label: str,
    location: Optional[Sequence[float]] = None,
    rotation: Optional[Sequence[float]] = None,
    scale: Optional[Sequence[float]] = None,
    properties: Optional[Dict[str, Any]] = None,
) -> None:
    """Move, rotate or scale an existing actor as one undo step."""
    actor = _find_actor(label)
    with _transaction("Kesher Transform Actor"):
        if location is not None:
            actor.set_actor_location(unreal.Vector(*location), sweep=False, teleport=True)
        if rotation is not None:
            actor.set_actor_rotation(unreal.Rotator(*rotation), teleport=True)
        if scale is not None:
            actor.set_editor_property("relative_scale3d", unreal.Vector(*scale))
        if properties:
            for name, value in properties.items():
                actor.set_editor_property(name, value)


def assign_material(
    actor_label: str,
    material_path: str,
    slot: int = 0,
) -> None:
    """Assign a material to an actor's mesh component as one undo step."""
    actor = _find_actor(actor_label)
    material = _load_asset(material_path)
    with _transaction("Kesher Assign Material"):
        components = actor.get_components_by_class(unreal.MeshComponent)
        if not components:
            raise RuntimeError(
                "Actor {} has no MeshComponent to receive a material".format(actor_label)
            )
        mesh = components[0]
        mesh.set_material(slot, material)


def set_actor_properties(label: str, properties: Dict[str, Any]) -> None:
    """Batch-set editor properties on an actor as one undo step."""
    actor = _find_actor(label)
    with _transaction("Kesher Set Properties"):
        for name, value in properties.items():
            actor.set_editor_property(name, value)


def delete_actors(labels: Sequence[str]) -> None:
    """Delete actors by label as one undo step."""
    with _transaction("Kesher Delete Actors"):
        for label in labels:
            try:
                actor = _find_actor(label)
            except KeyError:
                continue
            unreal.EditorLevelLibrary.destroy_actor(actor)


# ---------------------------------------------------------------------------
# Self-test (run inside UE Python console: exec(open(...).read()))
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    print("KesherAI Unreal Bridge loaded (Python {}.{}).".format(*sys.version_info[:2]))
    print("Available helpers: spawn_actor, transform_actor, assign_material,")
    print("  set_actor_properties, delete_actors")