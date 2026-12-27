@@prelude@@
var sb = new System.Text.StringBuilder(); var n = 0; var more = 0;
foreach (var sc in kScenes) foreach (var r in sc.GetRootGameObjects()) foreach (var pb in r.GetComponentsInChildren<@@pb@@.ProBuilderMesh>(true)) {
  if (n >= 60) { more++; continue; }
  var b = pb.GetComponent<UnityEngine.MeshRenderer>() != null ? pb.GetComponent<UnityEngine.MeshRenderer>().bounds.size : UnityEngine.Vector3.zero;
  sb.AppendLine(PathOf(pb.transform) + " #" + pb.gameObject.GetInstanceID() + ": " + pb.faceCount + " faces, " + pb.vertexCount + " vertices, size " + b.x.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture) + " x " + b.y.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture) + " x " + b.z.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture) + " m");
  n++;
}
if (more > 0) sb.AppendLine("… and " + more + " more.");
return n == 0 ? "No ProBuilder objects in the open scenes." : sb.ToString();