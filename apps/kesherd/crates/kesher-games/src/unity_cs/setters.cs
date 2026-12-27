System.Func<UnityEditor.SerializedProperty, double, string> SetNum = (p, d) => {
  switch (p.propertyType) {
    case UnityEditor.SerializedPropertyType.Integer: case UnityEditor.SerializedPropertyType.LayerMask: case UnityEditor.SerializedPropertyType.Character: case UnityEditor.SerializedPropertyType.ArraySize: p.intValue = (int)d; return "";
    case UnityEditor.SerializedPropertyType.Float: p.floatValue = (float)d; return "";
    case UnityEditor.SerializedPropertyType.Boolean: p.boolValue = d != 0; return "";
    case UnityEditor.SerializedPropertyType.Enum: if (d < 0 || d >= p.enumNames.Length) return p.propertyPath + " has " + p.enumNames.Length + " options"; p.enumValueIndex = (int)d; return "";
    default: return p.propertyPath + " is " + p.propertyType + ", not a number";
  }
};
System.Func<UnityEditor.SerializedProperty, bool, string> SetBool = (p, b) => {
  if (p.propertyType != UnityEditor.SerializedPropertyType.Boolean) return p.propertyPath + " is " + p.propertyType + ", not true/false";
  p.boolValue = b; return "";
};
System.Func<UnityEditor.SerializedProperty, float[], string> SetVec = (p, v) => {
  var n = v.Length;
  switch (p.propertyType) {
    case UnityEditor.SerializedPropertyType.Vector2: if (n != 2) break; p.vector2Value = new UnityEngine.Vector2(v[0], v[1]); return "";
    case UnityEditor.SerializedPropertyType.Vector3: if (n != 3) break; p.vector3Value = new UnityEngine.Vector3(v[0], v[1], v[2]); return "";
    case UnityEditor.SerializedPropertyType.Vector4: if (n != 4) break; p.vector4Value = new UnityEngine.Vector4(v[0], v[1], v[2], v[3]); return "";
    case UnityEditor.SerializedPropertyType.Vector2Int: if (n != 2) break; p.vector2IntValue = new UnityEngine.Vector2Int((int)v[0], (int)v[1]); return "";
    case UnityEditor.SerializedPropertyType.Vector3Int: if (n != 3) break; p.vector3IntValue = new UnityEngine.Vector3Int((int)v[0], (int)v[1], (int)v[2]); return "";
    case UnityEditor.SerializedPropertyType.Color: if (n < 3) break; p.colorValue = new UnityEngine.Color(v[0], v[1], v[2], n == 4 ? v[3] : 1f); return "";
    case UnityEditor.SerializedPropertyType.Rect: if (n != 4) break; p.rectValue = new UnityEngine.Rect(v[0], v[1], v[2], v[3]); return "";
    case UnityEditor.SerializedPropertyType.Quaternion: if (n == 3) { p.quaternionValue = UnityEngine.Quaternion.Euler(v[0], v[1], v[2]); return ""; } if (n == 4) { p.quaternionValue = new UnityEngine.Quaternion(v[0], v[1], v[2], v[3]); return ""; } break;
    default: return p.propertyPath + " is " + p.propertyType + ", not a list of numbers";
  }
  return p.propertyPath + " (" + p.propertyType + ") does not take " + n + " numbers";
};
System.Func<UnityEditor.SerializedProperty, string, string> SetStr = (p, s) => {
  switch (p.propertyType) {
    case UnityEditor.SerializedPropertyType.String: p.stringValue = s; return "";
    case UnityEditor.SerializedPropertyType.Enum: {
      for (var i = 0; i < p.enumNames.Length; i++) if (string.Equals(p.enumNames[i], s, System.StringComparison.OrdinalIgnoreCase) || string.Equals(p.enumDisplayNames[i], s, System.StringComparison.OrdinalIgnoreCase)) { p.enumValueIndex = i; return ""; }
      return p.propertyPath + " has no option " + s + " (options: " + string.Join(", ", p.enumNames) + ")";
    }
    case UnityEditor.SerializedPropertyType.ObjectReference: {
      if (s == "" || s == "None") { p.objectReferenceValue = null; return ""; }
      // The field's type, from Unity's "PPtr<$Type>".
      var want = p.type.StartsWith("PPtr<$") ? p.type.Substring(6, p.type.Length - 7) : "";
      System.Func<System.Type, bool> Fits = t => { for (; t != null; t = t.BaseType) if (t.Name == want) return true; return want == ""; };
      UnityEngine.Object pick = null;
      if (s.StartsWith("Assets/") || s.StartsWith("Packages/")) {
        foreach (var a in UnityEditor.AssetDatabase.LoadAllAssetsAtPath(s)) if (a != null && Fits(a.GetType())) { pick = a; break; }
        if (pick == null && UnityEditor.AssetDatabase.LoadMainAssetAtPath(s) == null) return "there is no asset " + s;
      } else {
        var o = Resolve(s);
        if (o == null) return "no GameObject " + s + " in the open scene";
        if (want == "GameObject" || want == "") pick = o;
        else foreach (var cc in o.GetComponents<UnityEngine.Component>()) if (cc != null && Fits(cc.GetType())) { pick = cc; break; }
      }
      if (pick == null) return s + " has nothing of type " + want + " for " + p.propertyPath;
      p.objectReferenceValue = pick; return p.objectReferenceValue == pick ? "" : s + " does not fit " + p.propertyPath;
    }
    default: return p.propertyPath + " is " + p.propertyType + ", not text";
  }
};