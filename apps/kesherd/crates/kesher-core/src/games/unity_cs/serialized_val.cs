System.Func<UnityEditor.SerializedProperty, string> Val = p => {
  switch (p.propertyType) {
    case UnityEditor.SerializedPropertyType.Integer: case UnityEditor.SerializedPropertyType.LayerMask: case UnityEditor.SerializedPropertyType.Character: return p.intValue.ToString();
    case UnityEditor.SerializedPropertyType.Boolean: return p.boolValue ? "true" : "false";
    case UnityEditor.SerializedPropertyType.Float: return p.floatValue.ToString("0.###");
    case UnityEditor.SerializedPropertyType.String: { var s = p.stringValue ?? ""; return "\"" + (s.Length > 80 ? s.Substring(0, 80) + "…" : s) + "\""; }
    case UnityEditor.SerializedPropertyType.Color: return p.colorValue.ToString();
    case UnityEditor.SerializedPropertyType.ObjectReference: { var o = p.objectReferenceValue; if (o == null) return "None"; var ap = UnityEditor.AssetDatabase.GetAssetPath(o); return o.name + " (" + o.GetType().Name + (ap != "" ? ", " + ap : "") + ")"; }
    case UnityEditor.SerializedPropertyType.Enum: return p.enumValueIndex >= 0 && p.enumValueIndex < p.enumNames.Length ? p.enumNames[p.enumValueIndex] : p.intValue.ToString();
    case UnityEditor.SerializedPropertyType.Vector2: return p.vector2Value.ToString();
    case UnityEditor.SerializedPropertyType.Vector3: return p.vector3Value.ToString();
    case UnityEditor.SerializedPropertyType.Vector4: return p.vector4Value.ToString();
    case UnityEditor.SerializedPropertyType.Vector2Int: return p.vector2IntValue.ToString();
    case UnityEditor.SerializedPropertyType.Vector3Int: return p.vector3IntValue.ToString();
    case UnityEditor.SerializedPropertyType.Rect: return p.rectValue.ToString();
    case UnityEditor.SerializedPropertyType.Bounds: return p.boundsValue.ToString();
    case UnityEditor.SerializedPropertyType.Quaternion: return "euler " + p.quaternionValue.eulerAngles;
    default: return p.isArray ? "list of " + p.arraySize : "(" + p.type + ")";
  }
};