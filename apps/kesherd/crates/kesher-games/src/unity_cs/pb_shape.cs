{ @@pb@@.ProBuilderMesh pb = null;
  @@make@@
  var go = pb.gameObject; go.name = @@name@@; UnityEditor.Undo.RegisterCreatedObjectUndo(go, "KesherAI: ProBuilder");
  go.transform.SetParent(root.transform, false);
  go.transform.localPosition = new UnityEngine.Vector3(@@x@@, @@y@@, @@z@@);
  go.transform.localRotation = UnityEngine.Quaternion.Euler(0f, @@yaw@@, 0f);
  var mr = go.GetComponent<UnityEngine.MeshRenderer>(); if (mr != null) mr.sharedMaterial = @@pb@@.BuiltinMaterials.defaultMaterial;
  if (go.GetComponent<UnityEngine.MeshCollider>() == null) UnityEditor.Undo.AddComponent<UnityEngine.MeshCollider>(go);
  go.isStatic = true; pb.ToMesh(); pb.Refresh(); made++; }