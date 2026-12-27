@@prelude@@
var rp = UnityEngine.Rendering.GraphicsSettings.currentRenderPipeline;
var rpName = rp == null ? "" : rp.GetType().Name;
var kind = rp == null ? "builtin" : rpName.Contains("HDRenderPipeline") ? "hdrp" : rpName.Contains("Universal") ? "urp" : "";
if (kind == "") return "This project uses its own render pipeline (" + rpName + "), so no standard Lit shader fits: make the material with unity_script_eval for its shaders.";
var shaderName = kind == "urp" ? "Universal Render Pipeline/Lit" : kind == "hdrp" ? "HDRP/Lit" : "Standard";
var shader = UnityEngine.Shader.Find(shaderName);
if (shader == null) return "The shader " + shaderName + " is not in this project; nothing was made.";
var name = @@name@@; var folder = @@folder@@;
@@folders@@
var log = new System.Text.StringBuilder();
// Import settings first: a normal map as Normal map, grayscale maps linear, color maps sRGB.
System.Func<string, int, UnityEngine.Texture2D> Tex = (path, use) => {
  if (path == "") return null;
  UnityEditor.AssetDatabase.ImportAsset(path, UnityEditor.ImportAssetOptions.ForceSynchronousImport);
  var ti = UnityEditor.AssetImporter.GetAtPath(path) as UnityEditor.TextureImporter;
  if (ti != null) {
    var changed = false;
    if (use == 1 && ti.textureType != UnityEditor.TextureImporterType.NormalMap) { ti.textureType = UnityEditor.TextureImporterType.NormalMap; changed = true; }
    if (use != 1 && ti.textureType != UnityEditor.TextureImporterType.Default) { ti.textureType = UnityEditor.TextureImporterType.Default; changed = true; }
    if (use != 1 && ti.sRGBTexture != (use == 0)) { ti.sRGBTexture = use == 0; changed = true; }
    if (changed) ti.SaveAndReimport();
  }
  var t = UnityEditor.AssetDatabase.LoadAssetAtPath<UnityEngine.Texture2D>(path);
  if (t == null) log.AppendLine("skipped " + path + ": Unity did not load it as a texture");
  return t;
};
var albedo = Tex(@@albedo@@, 0); var normal = Tex(@@normal@@, 1);
var metal = Tex(@@metallic@@, 2); var rough = Tex(@@roughness@@, 2); var smooth = Tex(@@smoothness@@, 2); var ao = Tex(@@ao@@, 2);
// Any texture's pixels, through the GPU (works for compressed and non-readable textures).
System.Func<UnityEngine.Texture2D, int, int, UnityEngine.Color32[]> Pixels = (src, w, h) => {
  var rt = UnityEngine.RenderTexture.GetTemporary(w, h, 0, UnityEngine.RenderTextureFormat.ARGB32, UnityEngine.RenderTextureReadWrite.Linear);
  UnityEngine.Graphics.Blit(src, rt);
  var prev = UnityEngine.RenderTexture.active; UnityEngine.RenderTexture.active = rt;
  var tmp = new UnityEngine.Texture2D(w, h, UnityEngine.TextureFormat.RGBA32, false, true);
  tmp.ReadPixels(new UnityEngine.Rect(0, 0, w, h), 0, 0); tmp.Apply();
  UnityEngine.RenderTexture.active = prev; UnityEngine.RenderTexture.ReleaseTemporary(rt);
  var px = tmp.GetPixels32(); UnityEngine.Object.DestroyImmediate(tmp); return px;
};
UnityEngine.Texture2D packed = null;
var gloss = smooth ?? rough;
if (metal != null || gloss != null || (kind == "hdrp" && ao != null)) {
  int w = 0, h = 0;
  foreach (var t in new[] { metal, gloss, kind == "hdrp" ? ao : null }) if (t != null) { w = System.Math.Max(w, t.width); h = System.Math.Max(h, t.height); }
  w = System.Math.Min(w, 4096); h = System.Math.Min(h, 4096);
  var mp = metal != null ? Pixels(metal, w, h) : null; var gp = gloss != null ? Pixels(gloss, w, h) : null; var ap = kind == "hdrp" && ao != null ? Pixels(ao, w, h) : null;
  var outPx = new UnityEngine.Color32[w * h];
  for (var i = 0; i < outPx.Length; i++) {
    byte mv = mp != null ? mp[i].r : (byte)0;
    byte sv = gp != null ? (smooth != null ? gp[i].r : (byte)(255 - gp[i].r)) : (byte)128;
    byte av = ap != null ? ap[i].r : (byte)255;
    outPx[i] = kind == "hdrp" ? new UnityEngine.Color32(mv, av, 0, sv) : new UnityEngine.Color32(mv, mv, mv, sv);
  }
  var pt = new UnityEngine.Texture2D(w, h, UnityEngine.TextureFormat.RGBA32, true, true); pt.SetPixels32(outPx); pt.Apply();
  var packedPath = UnityEditor.AssetDatabase.GenerateUniqueAssetPath(folder + "/" + name + (kind == "hdrp" ? "_MaskMap.png" : "_MetallicSmoothness.png"));
  System.IO.File.WriteAllBytes(packedPath, pt.EncodeToPNG()); UnityEngine.Object.DestroyImmediate(pt);
  UnityEditor.AssetDatabase.ImportAsset(packedPath, UnityEditor.ImportAssetOptions.ForceSynchronousImport);
  var pi = UnityEditor.AssetImporter.GetAtPath(packedPath) as UnityEditor.TextureImporter;
  if (pi != null) { pi.sRGBTexture = false; pi.alphaSource = UnityEditor.TextureImporterAlphaSource.FromInput; pi.alphaIsTransparency = false; pi.SaveAndReimport(); }
  packed = UnityEditor.AssetDatabase.LoadAssetAtPath<UnityEngine.Texture2D>(packedPath);
  log.AppendLine("packed " + (kind == "hdrp" ? "mask map" : "metallic/smoothness map") + ": " + packedPath);
}
var mat = new UnityEngine.Material(shader); mat.name = name;
if (kind == "urp") {
  if (albedo != null) mat.SetTexture("_BaseMap", albedo);
  if (normal != null) { mat.SetTexture("_BumpMap", normal); mat.EnableKeyword("_NORMALMAP"); }
  if (packed != null) { mat.SetTexture("_MetallicGlossMap", packed); mat.EnableKeyword("_METALLICSPECGLOSSMAP"); mat.SetFloat("_Smoothness", 1f); }
  if (ao != null) { mat.SetTexture("_OcclusionMap", ao); mat.EnableKeyword("_OCCLUSIONMAP"); }
} else if (kind == "hdrp") {
  if (albedo != null) mat.SetTexture("_BaseColorMap", albedo);
  if (normal != null) { mat.SetTexture("_NormalMap", normal); mat.EnableKeyword("_NORMALMAP"); mat.EnableKeyword("_NORMALMAP_TANGENT_SPACE"); }
  if (packed != null) { mat.SetTexture("_MaskMap", packed); mat.EnableKeyword("_MASKMAP"); mat.SetFloat("_MetallicRemapMax", 1f); mat.SetFloat("_SmoothnessRemapMax", 1f); mat.SetFloat("_AORemapMax", 1f); }
  // HDRP's own keyword reset, when its editor code is here (it is internal in some versions).
  foreach (var asm in System.AppDomain.CurrentDomain.GetAssemblies()) {
    var hu = asm.GetType("UnityEditor.Rendering.HighDefinition.HDShaderUtils");
    var reset = hu == null ? null : hu.GetMethod("ResetMaterialKeywords", System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic, null, new[] { typeof(UnityEngine.Material) }, null);
    if (reset != null) { try { reset.Invoke(null, new object[] { mat }); } catch (System.Exception) { } break; }
  }
} else {
  if (albedo != null) mat.SetTexture("_MainTex", albedo);
  if (normal != null) { mat.SetTexture("_BumpMap", normal); mat.EnableKeyword("_NORMALMAP"); }
  if (packed != null) { mat.SetTexture("_MetallicGlossMap", packed); mat.EnableKeyword("_METALLICGLOSSMAP"); mat.SetFloat("_GlossMapScale", 1f); }
  if (ao != null) mat.SetTexture("_OcclusionMap", ao);
}
var matPath = UnityEditor.AssetDatabase.GenerateUniqueAssetPath(folder + "/" + name + ".mat");
UnityEditor.AssetDatabase.CreateAsset(mat, matPath);
UnityEditor.AssetDatabase.SaveAssets();
log.Insert(0, "Made " + matPath + " (" + shaderName + ", " + (kind == "builtin" ? "Built-in" : kind.ToUpperInvariant()) + " pipeline)\n");
var targets = new System.Collections.Generic.List<UnityEngine.GameObject>();
foreach (var k in new string[] { @@apply@@ }) { var g = Resolve(k); if (g == null) log.AppendLine("not put on " + k + ": no such GameObject in the open scene"); else targets.Add(g); }
@@selection@@
if (targets.Count > 0) {
  UnityEditor.Undo.IncrementCurrentGroup(); var group = UnityEditor.Undo.GetCurrentGroup(); UnityEditor.Undo.SetCurrentGroupName("KesherAI: material " + name);
  var count = 0;
  foreach (var g in targets) {
    foreach (var r in g.GetComponentsInChildren<UnityEngine.Renderer>(true)) {
      UnityEditor.Undo.RecordObject(r, "KesherAI: material");
      var mats = r.sharedMaterials;
      if (mats.Length == 0) r.sharedMaterial = mat; else { for (var i = 0; i < mats.Length; i++) mats[i] = mat; r.sharedMaterials = mats; }
      count++;
    }
    UnityEditor.SceneManagement.EditorSceneManager.MarkSceneDirty(g.scene);
    log.AppendLine("put on " + PathOf(g.transform));
  }
  UnityEditor.Undo.CollapseUndoOperations(group);
  log.AppendLine(count + " renderers changed (one Undo step; not saved yet: unity_scene save)" + (count == 0 ? ": none of these objects has a renderer" : ""));
}
return log.ToString();