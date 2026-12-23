@@prelude@@
var go = Resolve(@@key@@);
if (go == null) return "No GameObject " + @@key@@ + " in the open scene (see unity_scene hierarchy).";
var only = @@component@@; var cap = @@limit@@;
var sb = new System.Text.StringBuilder();
var tr = go.transform;
sb.AppendLine(PathOf(tr) + " #" + go.GetInstanceID() + (go.activeSelf ? "" : " (inactive)") + (go.activeInHierarchy || !go.activeSelf ? "" : " (a parent is inactive)") + ", tag " + go.tag + ", layer " + UnityEngine.LayerMask.LayerToName(go.layer) + (go.isStatic ? ", static" : "") + ", " + tr.childCount + " children");
sb.AppendLine("Transform: local position " + tr.localPosition + ", rotation " + tr.localEulerAngles + ", scale " + tr.localScale + "; world position " + tr.position);
@@val@@
var comps = go.GetComponents<UnityEngine.Component>();
var found = false;
foreach (var c in comps) {
  if (c == null) { if (only == "") sb.AppendLine("- Missing script"); continue; }
  var n = c.GetType().Name;
  if (only != "" && n != only && c.GetType().FullName != only) continue;
  if (only == "" && c is UnityEngine.Transform && !(c is UnityEngine.RectTransform)) continue;
  found = true;
  var bh = c as UnityEngine.Behaviour;
  sb.AppendLine("- " + n + (bh != null && !bh.enabled ? " (disabled)" : ""));
  var so = new UnityEditor.SerializedObject(c); var p = so.GetIterator(); var shown = 0; var rest = 0; var enter = true;
  while (p.NextVisible(enter)) {
    enter = false;
    if (p.propertyPath == "m_Script" || p.depth > 1) continue;
    // Open small structs one level (a field's x/y/z); lists only show their size.
    enter = p.depth == 0 && p.hasVisibleChildren && p.propertyType == UnityEditor.SerializedPropertyType.Generic && !p.isArray;
    if (shown >= cap) { rest++; continue; }
    sb.AppendLine("    " + p.propertyPath + " = " + Val(p)); shown++;
  }
  if (rest > 0) sb.AppendLine("    … " + rest + " more fields: unity_inspect_object with component '" + n + "' and a higher limit.");
}
if (only != "" && !found) sb.AppendLine("It has no component " + only + ". It has: " + string.Join(", ", System.Array.ConvertAll(comps, x => x == null ? "Missing script" : x.GetType().Name)));
return sb.ToString();