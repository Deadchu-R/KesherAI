@@prelude@@
@@setters@@
var keys = new string[] { @@keys@@ };
var objs = new UnityEngine.GameObject[keys.Length]; var missing = new System.Collections.Generic.List<string>();
for (var i = 0; i < keys.Length; i++) { objs[i] = Resolve(keys[i]); if (objs[i] == null) missing.Add(keys[i]); }
if (missing.Count > 0) return "Nothing changed: no GameObject " + string.Join(", ", missing) + " in the open scene (see unity_scene hierarchy).";
foreach (var o in objs) UnityEditor.SceneManagement.EditorSceneManager.MarkSceneDirty(o.scene);
UnityEditor.Undo.IncrementCurrentGroup(); var group = UnityEditor.Undo.GetCurrentGroup(); UnityEditor.Undo.SetCurrentGroupName("KesherAI: change the scene");
var log = new System.Text.StringBuilder();
@@blocks@@
UnityEditor.Undo.CollapseUndoOperations(group);
return log.ToString() + "(one Undo step in Unity; not saved yet: unity_scene save)";