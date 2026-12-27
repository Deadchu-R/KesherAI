var sb = new System.Text.StringBuilder();
var playing = UnityEditor.EditorApplication.isPlaying;
sb.AppendLine(playing ? "Play Mode: on" : "Play Mode: off (numbers are for the Editor view; play for real ones)");
var dt = UnityEngine.Time.unscaledDeltaTime;
if (playing && dt > 0) sb.AppendLine("Frame: " + (dt * 1000f).ToString("0.0") + " ms (" + (1f / dt).ToString("0") + " FPS)");
sb.AppendLine("Batches: " + UnityEditor.UnityStats.batches + ", SetPass calls: " + UnityEditor.UnityStats.setPassCalls + ", draw calls: " + UnityEditor.UnityStats.drawCalls);
sb.AppendLine("Triangles: " + UnityEditor.UnityStats.triangles + ", vertices: " + UnityEditor.UnityStats.vertices);
sb.AppendLine("Shadow casters: " + UnityEditor.UnityStats.shadowCasters + ", render textures: " + UnityEditor.UnityStats.renderTextureCount);
long mb = 1024 * 1024;
sb.AppendLine("Memory: allocated " + (UnityEngine.Profiling.Profiler.GetTotalAllocatedMemoryLong() / mb) + " MB, reserved " + (UnityEngine.Profiling.Profiler.GetTotalReservedMemoryLong() / mb) + " MB, managed (GC) " + (UnityEngine.Profiling.Profiler.GetMonoUsedSizeLong() / mb) + " MB of " + (UnityEngine.Profiling.Profiler.GetMonoHeapSizeLong() / mb) + " MB, graphics driver " + (UnityEngine.Profiling.Profiler.GetAllocatedMemoryForGraphicsDriver() / mb) + " MB");
long tex = 0; foreach (var t in UnityEngine.Resources.FindObjectsOfTypeAll<UnityEngine.Texture>()) tex += UnityEngine.Profiling.Profiler.GetRuntimeMemorySizeLong(t);
long mesh = 0; foreach (var m in UnityEngine.Resources.FindObjectsOfTypeAll<UnityEngine.Mesh>()) mesh += UnityEngine.Profiling.Profiler.GetRuntimeMemorySizeLong(m);
sb.AppendLine("Textures: " + (tex / mb) + " MB, meshes: " + (mesh / mb) + " MB");
var all = UnityEngine.Object.FindObjectsByType<UnityEngine.GameObject>(UnityEngine.FindObjectsSortMode.None);
var renderers = UnityEngine.Object.FindObjectsByType<UnityEngine.Renderer>(UnityEngine.FindObjectsSortMode.None);
var behaviours = UnityEngine.Object.FindObjectsByType<UnityEngine.MonoBehaviour>(UnityEngine.FindObjectsSortMode.None);
sb.AppendLine("Objects: " + all.Length + " GameObjects, " + renderers.Length + " renderers, " + behaviours.Length + " scripts, " + UnityEngine.Object.FindObjectsByType<UnityEngine.Light>(UnityEngine.FindObjectsSortMode.None).Length + " lights");
var heavy = new System.Collections.Generic.List<System.Tuple<int, string>>();
foreach (var r in renderers) { var f = r.GetComponent<UnityEngine.MeshFilter>(); if (f != null && f.sharedMesh != null && f.sharedMesh.isReadable) heavy.Add(System.Tuple.Create(f.sharedMesh.triangles.Length / 3, r.name)); }
heavy.Sort((a, b) => b.Item1.CompareTo(a.Item1));
if (heavy.Count > 0) { sb.Append("Most triangles:"); for (var i = 0; i < System.Math.Min(5, heavy.Count); i++) sb.Append(" " + heavy[i].Item2 + " (" + heavy[i].Item1 + ")"); sb.AppendLine(); }
return sb.ToString();