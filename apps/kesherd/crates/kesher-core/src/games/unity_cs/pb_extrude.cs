@@prelude@@
var go = Resolve(@@target@@);
if (go == null) return "No object at " + @@target@@ + ": unity_scene lists the objects with their paths and ids.";
var pb = go.GetComponent<@@pb@@.ProBuilderMesh>();
if (pb == null) return go.name + " is not a ProBuilder object (make shapes with unity_probuilder create).";
var want = new UnityEngine.Vector3(@@x@@, @@y@@, @@z@@);
var hit = new System.Collections.Generic.List<@@pb@@.Face>();
foreach (var face in pb.faces) { if (UnityEngine.Vector3.Dot(@@pb@@.Math.Normal(pb, face), want) > 0.9f) hit.Add(face); }
if (hit.Count == 0) return "No face of " + go.name + " faces @@facing@@: unity_probuilder describe lists what it has.";
UnityEditor.Undo.IncrementCurrentGroup(); var group = UnityEditor.Undo.GetCurrentGroup(); UnityEditor.Undo.SetCurrentGroupName("KesherAI: ProBuilder extrude");
UnityEditor.Undo.RecordObject(pb, "KesherAI: ProBuilder extrude");
@@pb@@.MeshOperations.ExtrudeElements.Extrude(pb, hit, @@pb@@.ExtrudeMethod.FaceNormal, @@fdistance@@);
pb.ToMesh(); pb.Refresh();
UnityEditor.ProBuilder.ProBuilderEditor.Refresh();
UnityEditor.EditorUtility.SetDirty(pb);
UnityEditor.SceneManagement.EditorSceneManager.MarkSceneDirty(go.scene);
UnityEditor.Undo.CollapseUndoOperations(group);
return "Extruded " + hit.Count + " face(s) of " + go.name + " facing @@facing@@ by @@distance@@ m (one Undo step in Unity; not saved yet: unity_scene save).";