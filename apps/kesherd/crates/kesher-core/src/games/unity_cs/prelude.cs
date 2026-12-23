var kScenes = new System.Collections.Generic.List<UnityEngine.SceneManagement.Scene>();
for (var si = 0; si < UnityEngine.SceneManagement.SceneManager.sceneCount; si++) { var s0 = UnityEngine.SceneManagement.SceneManager.GetSceneAt(si); if (s0.isLoaded) kScenes.Add(s0); }
System.Func<UnityEngine.Transform, string> PathOf = null;
PathOf = t => t.parent == null ? t.name : PathOf(t.parent) + "/" + t.name;
System.Func<string, UnityEngine.GameObject> Resolve = key => {
  key = (key ?? "").Trim();
  var digits = key.StartsWith("#") ? key.Substring(1) : key;
  int id; var byId = int.TryParse(digits, out id);
  var path = key.TrimStart('/');
  UnityEngine.GameObject byPath = null;
  foreach (var sc in kScenes) foreach (var r in sc.GetRootGameObjects()) foreach (var t in r.GetComponentsInChildren<UnityEngine.Transform>(true)) {
    if (byId && t.gameObject.GetInstanceID() == id) return t.gameObject;
    if (byPath == null && !key.StartsWith("#") && PathOf(t) == path) byPath = t.gameObject;
  }
  return byPath;
};