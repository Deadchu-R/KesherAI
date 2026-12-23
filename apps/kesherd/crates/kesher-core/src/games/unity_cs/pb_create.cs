UnityEditor.Undo.IncrementCurrentGroup(); var group = UnityEditor.Undo.GetCurrentGroup(); UnityEditor.Undo.SetCurrentGroupName("KesherAI: ProBuilder");
@@prelude@@
var root = Resolve(@@parent@@);
if (root == null) { root = new UnityEngine.GameObject(@@parent@@); UnityEditor.Undo.RegisterCreatedObjectUndo(root, "KesherAI: ProBuilder"); }
var made = 0;
@@shapes@@
UnityEditor.SceneManagement.EditorSceneManager.MarkSceneDirty(root.scene);
UnityEditor.Undo.CollapseUndoOperations(group);
UnityEditor.ProBuilder.ProBuilderEditor.Refresh();
UnityEditor.Selection.activeGameObject = root;
return "Made " + made + " ProBuilder shape(s) under " + root.name + " (one Undo step in Unity; not saved yet: unity_scene save).";