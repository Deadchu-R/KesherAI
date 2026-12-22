using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEditor;
using UnityEngine.ProBuilder;
using UnityEngine.ProBuilder.MeshOperations;

namespace KesherAI.Agent
{
    /// <summary>
    /// Undo-safe ProBuilder toolset wrapping UnityEngine.ProBuilder behind semantic C# actions.
    /// Every mutation opens an undo group, records or registers the target, runs the mesh operation,
    /// refreshes the editor state, and collapses the group so Ctrl+Z restores both serialized data
    /// and Scene-view wireframes cleanly.
    /// </summary>
    public static class ProBuilderToolset
    {
        private const string DefaultActionName = "Kesher ProBuilder Action";

        /// <summary>Creates a ProBuilder primitive shape with full undo support.</summary>
        /// <param name="shapeType">The kind of primitive to create.</param>
        /// <param name="size">Bounding box size in local space.</param>
        /// <param name="position">World position for the new GameObject.</param>
        /// <param name="actionName">Undo group label shown in Edit → Undo.</param>
        /// <returns>The newly created ProBuilderMesh, or null if creation failed.</returns>
        public static ProBuilderMesh CreateShape(
            ShapeType shapeType,
            Vector3 size,
            Vector3 position,
            string actionName = null)
        {
            var label = string.IsNullOrEmpty(actionName) ? DefaultActionName : actionName;
            var group = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(label);

            try
            {
                var pb = ShapeGenerator.CreateShape(shapeType, PivotLocation.Center, size);
                if (pb == null)
                {
                    Debug.LogError($"[KesherProBuilder] CreateShape failed for {shapeType}.");
                    return null;
                }

                pb.gameObject.transform.position = position;
                Undo.RegisterCreatedObjectUndo(pb.gameObject, label);

                FinalizeMesh(pb);
                Undo.CollapseUndoOperations(group);
                return pb;
            }
            catch (Exception ex)
            {
                Debug.LogException(ex);
                Undo.RevertAllDownToGroup(group);
                return null;
            }
        }

        /// <summary>Creates a polygon from a closed set of points with undo support.</summary>
        /// <param name="points">Closed loop of vertices in local space.</param>
        /// <param name="position">World position for the new GameObject.</param>
        /// <param name="actionName">Undo group label.</param>
        /// <returns>The resulting ProBuilderMesh, or null on failure.</returns>
        public static ProBuilderMesh CreatePolyShape(
            IList<Vector3> points,
            Vector3 position,
            string actionName = null)
        {
            if (points == null || points.Count < 3)
            {
                Debug.LogWarning("[KesherProBuilder] CreatePolyShape requires at least 3 points.");
                return null;
            }

            var label = string.IsNullOrEmpty(actionName) ? DefaultActionName : actionName;
            var group = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(label);

            try
            {
                var pb = ShapeGenerator.CreatePolygon(points);
                if (pb == null)
                {
                    Debug.LogError("[KesherProBuilder] CreatePolyShape returned null.");
                    return null;
                }

                pb.gameObject.transform.position = position;
                Undo.RegisterCreatedObjectUndo(pb.gameObject, label);

                FinalizeMesh(pb);
                Undo.CollapseUndoOperations(group);
                return pb;
            }
            catch (Exception ex)
            {
                Debug.LogException(ex);
                Undo.RevertAllDownToGroup(group);
                return null;
            }
        }

        /// <summary>Extrudes the given faces along their normals with undo support.</summary>
        /// <param name="mesh">Target ProBuilderMesh.</param>
        /// <param name="faces">Faces to extrude.</param>
        /// <param name="distance">Extrusion distance in local units.</param>
        /// <param name="actionName">Undo group label.</param>
        /// <returns>True when the extrusion succeeded and the mesh was refreshed.</returns>
        public static bool ExtrudeFaces(
            ProBuilderMesh mesh,
            IEnumerable<Face> faces,
            float distance,
            string actionName = null)
        {
            if (!ValidateMesh(mesh)) return false;

            var label = string.IsNullOrEmpty(actionName) ? DefaultActionName : actionName;
            var group = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(label);
            Undo.RecordObject(mesh, label);

            try
            {
                mesh.Extrude(faces, ExtrudeMethod.FaceNormal, distance);
                FinalizeMesh(mesh);
                Undo.CollapseUndoOperations(group);
                return true;
            }
            catch (Exception ex)
            {
                Debug.LogException(ex);
                Undo.RevertAllDownToGroup(group);
                return false;
            }
        }

        /// <summary>Bevels the supplied edges by the given amount with undo support.</summary>
        /// <param name="mesh">Target ProBuilderMesh.</param>
        /// <param name="edges">Edges to bevel.</param>
        /// <param name="amount">Bevel radius in local units.</param>
        /// <param name="actionName">Undo group label.</param>
        /// <returns>True when the bevel succeeded.</returns>
        public static bool BevelEdges(
            ProBuilderMesh mesh,
            IEnumerable<Edge> edges,
            float amount,
            string actionName = null)
        {
            if (!ValidateMesh(mesh)) return false;

            var label = string.IsNullOrEmpty(actionName) ? DefaultActionName : actionName;
            var group = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(label);
            Undo.RecordObject(mesh, label);

            try
            {
                mesh.BevelEdges(edges, amount);
                FinalizeMesh(mesh);
                Undo.CollapseUndoOperations(group);
                return true;
            }
            catch (Exception ex)
            {
                Debug.LogException(ex);
                Undo.RevertAllDownToGroup(group);
                return false;
            }
        }

        /// <summary>Bridges two edge loops with undo support.</summary>
        /// <param name="mesh">Target ProBuilderMesh.</param>
        /// <param name="edgesA">First edge loop.</param>
        /// <param name="edgesB">Second edge loop.</param>
        /// <param name="actionName">Undo group label.</param>
        /// <returns>True when the bridge succeeded.</returns>
        public static bool BridgeEdges(
            ProBuilderMesh mesh,
            IEnumerable<Edge> edgesA,
            IEnumerable<Edge> edgesB,
            string actionName = null)
        {
            if (!ValidateMesh(mesh)) return false;

            var label = string.IsNullOrEmpty(actionName) ? DefaultActionName : actionName;
            var group = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(label);
            Undo.RecordObject(mesh, label);

            try
            {
                mesh.Bridge(edgesA, edgesB);
                FinalizeMesh(mesh);
                Undo.CollapseUndoOperations(group);
                return true;
            }
            catch (Exception ex)
            {
                Debug.LogException(ex);
                Undo.RevertAllDownToGroup(group);
                return false;
            }
        }

        /// <summary>Connects adjacent edges with undo support.</summary>
        /// <param name="mesh">Target ProBuilderMesh.</param>
        /// <param name="edges">Edges to connect.</param>
        /// <param name="actionName">Undo group label.</param>
        /// <returns>True when the connection succeeded.</returns>
        public static bool ConnectEdges(
            ProBuilderMesh mesh,
            IEnumerable<Edge> edges,
            string actionName = null)
        {
            if (!ValidateMesh(mesh)) return false;

            var label = string.IsNullOrEmpty(actionName) ? DefaultActionName : actionName;
            var group = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(label);
            Undo.RecordObject(mesh, label);

            try
            {
                mesh.Connect(edges);
                FinalizeMesh(mesh);
                Undo.CollapseUndoOperations(group);
                return true;
            }
            catch (Exception ex)
            {
                Debug.LogException(ex);
                Undo.RevertAllDownToGroup(group);
                return false;
            }
        }

        /// <summary>Sets the material on the specified faces with undo support.</summary>
        /// <param name="mesh">Target ProBuilderMesh.</param>
        /// <param name="faces">Faces to update.</param>
        /// <param name="material">Material to assign.</param>
        /// <param name="actionName">Undo group label.</param>
        /// <returns>True when the assignment succeeded.</returns>
        public static bool SetFaceMaterial(
            ProBuilderMesh mesh,
            IEnumerable<Face> faces,
            Material material,
            string actionName = null)
        {
            if (!ValidateMesh(mesh) || material == null) return false;

            var label = string.IsNullOrEmpty(actionName) ? DefaultActionName : actionName;
            var group = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(label);
            Undo.RecordObject(mesh, label);

            try
            {
                foreach (var face in faces)
                {
                    face.material = material;
                }

                FinalizeMesh(mesh);
                Undo.CollapseUndoOperations(group);
                return true;
            }
            catch (Exception ex)
            {
                Debug.LogException(ex);
                Undo.RevertAllDownToGroup(group);
                return false;
            }
        }

        /// <summary>Merges multiple ProBuilder meshes into one with undo support.</summary>
        /// <param name="meshes">Meshes to merge.</param>
        /// <param name="actionName">Undo group label.</param>
        /// <returns>The merged ProBuilderMesh, or null on failure.</returns>
        public static ProBuilderMesh MergeObjects(
            IList<ProBuilderMesh> meshes,
            string actionName = null)
        {
            if (meshes == null || meshes.Count < 2)
            {
                Debug.LogWarning("[KesherProBuilder] MergeObjects requires at least two meshes.");
                return null;
            }

            var label = string.IsNullOrEmpty(actionName) ? DefaultActionName : actionName;
            var group = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(label);

            try
            {
                var combined = CombineMeshes.Combine(meshes);
                if (combined == null)
                {
                    Debug.LogError("[KesherProBuilder] MergeObjects returned null.");
                    return null;
                }

                // Record originals so Undo can restore them, then register the new object.
                foreach (var mesh in meshes)
                {
                    Undo.RecordObject(mesh.gameObject, label);
                }

                Undo.RegisterCreatedObjectUndo(combined.gameObject, label);
                FinalizeMesh(combined);
                Undo.CollapseUndoOperations(group);
                return combined;
            }
            catch (Exception ex)
            {
                Debug.LogException(ex);
                Undo.RevertAllDownToGroup(group);
                return null;
            }
        }

        /// <summary>Queries faces matching a semantic filter (facing direction, open edges, bounds).</summary>
        /// <param name="mesh">Source ProBuilderMesh.</param>
        /// <param name="filter">Filter describing which faces to return.</param>
        /// <returns>Matching faces, never null.</returns>
        public static IReadOnlyList<Face> QueryFaces(ProBuilderMesh mesh, FaceQuery filter)
        {
            var result = new List<Face>();
            if (mesh == null || filter == null) return result;

            foreach (var face in mesh.faces)
            {
                if (MatchesFilter(mesh, face, filter))
                {
                    result.Add(face);
                }
            }

            return result;
        }

        /// <summary>Registers a global undo/redo listener that keeps ProBuilder wireframes in sync.</summary>
        [InitializeOnLoadMethod]
        private static void RegisterUndoListener()
        {
            Undo.undoRedoPerformed += OnUndoRedoPerformed;
        }

        private static void OnUndoRedoPerformed()
        {
            var selection = Selection.gameObjects;
            if (selection == null || selection.Length == 0) return;

            foreach (var go in selection)
            {
                if (go == null) continue;
                var pb = go.GetComponent<ProBuilderMesh>();
                if (pb != null)
                {
                    RefreshMesh(pb);
                }
            }

            ProBuilderEditor.Refresh();
        }

        private static bool ValidateMesh(ProBuilderMesh mesh)
        {
            if (mesh == null)
            {
                Debug.LogWarning("[KesherProBuilder] Operation failed: ProBuilderMesh is null.");
                return false;
            }

            return true;
        }

        private static void FinalizeMesh(ProBuilderMesh mesh)
        {
            RefreshMesh(mesh);
            ProBuilderEditor.Refresh();
        }

        private static void RefreshMesh(ProBuilderMesh mesh)
        {
            mesh.ToMesh();
            mesh.Refresh();
            mesh.Optimize();
        }

        private static bool MatchesFilter(ProBuilderMesh mesh, Face face, FaceQuery filter)
        {
            if (filter.FacingDirection.HasValue)
            {
                var normal = Math.AverageNormal(mesh, face.distinctIndexes);
                if (Vector3.Dot(normal.normalized, filter.FacingDirection.Value.normalized) < filter.DirectionTolerance)
                {
                    return false;
                }
            }

            if (filter.RequireOpenEdges)
            {
                var perimeter = ElementSelection.GetPerimeterEdges(mesh, face);
                if (perimeter == null || perimeter.Count == 0) return false;
            }

            if (filter.Bounds.HasValue)
            {
                var center = Math.AveragePosition(mesh, face.distinctIndexes);
                if (!filter.Bounds.Value.Contains(center)) return false;
            }

            if (filter.Material != null && face.material != filter.Material) return false;

            return true;
        }
    }

    /// <summary>Semantic query descriptor used by <see cref="ProBuilderToolset.QueryFaces"/>.</summary>
    public sealed class FaceQuery
    {
        /// <summary>When set, only faces whose normal aligns with this vector pass.</summary>
        public Vector3? FacingDirection { get; set; }

        /// <summary>Cosine threshold for the facing check (1 = exact match, 0 = any).</summary>
        public float DirectionTolerance { get; set; } = 0.9f;

        /// <summary>When true, only faces with open perimeter edges pass.</summary>
        public bool RequireOpenEdges { get; set; }

        /// <summary>Optional world-space bounding box filter.</summary>
        public Bounds? Bounds { get; set; }

        /// <summary>Optional material filter.</summary>
        public Material Material { get; set; }
    }
}