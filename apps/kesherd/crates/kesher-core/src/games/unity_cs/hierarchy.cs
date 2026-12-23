@@prelude@@
var sb = new System.Text.StringBuilder(); var count = 0; var more = 0;
var maxDepth = @@depth@@; var limit = @@limit@@;
var filter = @@filter@@;
var rootKey = @@root@@;
foreach (var sc in kScenes) sb.AppendLine("Scene: " + (sc.path == "" ? "(new, never saved)" : sc.path) + (sc.isDirty ? " (unsaved changes)" : ""));
sb.AppendLine("Each line: name #id (children). Use the #id with unity_inspect_object and unity_modify_scene.");
System.Action<UnityEngine.Transform, int> walk = null;
walk = (t, d) => {
  var hit = filter == "" || t.name.ToLowerInvariant().Contains(filter);
  if (hit) {
    if (count >= limit) more++;
    else {
      count++;
      var kids = t.childCount == 0 ? "" : " (" + t.childCount + (filter == "" && d >= maxDepth ? " children, not shown)" : " children)");
      sb.AppendLine((filter == "" ? new string(' ', d * 2) + t.name : PathOf(t)) + " #" + t.gameObject.GetInstanceID() + kids + (t.gameObject.activeSelf ? "" : " (inactive)"));
    }
  }
  if (d < (filter == "" ? maxDepth : 50)) foreach (UnityEngine.Transform ch in t) walk(ch, d + 1);
};
if (rootKey != "") {
  var start = Resolve(rootKey);
  if (start == null) return "No GameObject " + rootKey + " in the open scene.";
  walk(start.transform, 0);
} else foreach (var sc in kScenes) foreach (var r in sc.GetRootGameObjects()) walk(r.transform, 0);
if (count == 0) sb.AppendLine(filter == "" ? "(no objects)" : "No object's name contains that.");
if (more > 0) sb.AppendLine("… " + more + " more: narrow it with filter, root or depth.");
return sb.ToString();