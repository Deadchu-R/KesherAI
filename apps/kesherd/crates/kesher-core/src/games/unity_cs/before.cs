@@prelude@@
@@val@@
System.Func<UnityEngine.GameObject, string, string, string> Prop = (o, type, path) => {
  UnityEngine.Object target = null;
  if (type == "GameObject") target = o;
  else foreach (var c in o.GetComponents<UnityEngine.Component>()) if (c != null && (c.GetType().Name == type || c.GetType().FullName == type)) { target = c; break; }
  if (target == null) return "(no " + type + ")";
  var p = new UnityEditor.SerializedObject(target).FindProperty(path);
  return p == null ? "(no such property)" : Val(p);
};
var sb = new System.Text.StringBuilder();
UnityEngine.GameObject go; UnityEngine.Transform tr;
@@reads@@
return sb.ToString();