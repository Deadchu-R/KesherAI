// Copyright KesherAI contributors. Licensed under the Apache License, Version 2.0.
// KesherAI copies this file into a project's Assets/Editor/ (unity_create_project, unity_build_and_preview).
// It needs no package: one editor script, so a fresh project has it on its first compile.

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using UnityEditor;
using UnityEditor.Compilation;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace KesherAI.Link
{
    /// <summary>
    /// KesherLink: tells KesherAI the editor's state the moment it changes (compiling, reloading, ready + the compile
    /// errors) and runs KesherAI's commands on the main thread (refresh, scene setup, save, screenshot, add package).
    /// It connects OUT to KesherAI's loopback port (127.0.0.1 only), given as <c>--kesher-port=</c> and
    /// <c>--kesher-token=</c> on the command line, or in <c>Temp/kesher_link.json</c> written by KesherAI for an editor
    /// opened another way. The first line it sends is the token; KesherAI drops a connection without it.
    /// It also writes <c>Temp/kesher_ready.json</c>, so KesherAI can follow the state with no connection.
    /// Protocol: one JSON object per line (see packages/core/src/unity-link.ts).
    /// </summary>
    [InitializeOnLoad]
    internal static class KesherLink
    {
        const string ErrorsKey = "KesherLink.errors";
        static TcpClient client;
        static NetworkStream stream;
        static Thread reader;
        static readonly ConcurrentQueue<string> inbox = new ConcurrentQueue<string>();
        static readonly object writeLock = new object();
        static readonly List<string> errors = new List<string>();
        static int port;
        static string token;
        static double nextTry;
        static bool readyQueued;
        /// <summary>A compile Unity starts after a refresh can begin a few frames later: no "ready" before this time.</summary>
        static double readyNotBefore;
        static UnityEditor.PackageManager.Requests.AddRequest packageRequest;
        static int packageCmdId;

        static KesherLink()
        {
            ReadEndpoint();
            var saved = SessionState.GetString(ErrorsKey, "");
            if (saved.Length > 0) errors.AddRange(saved.Split('\n').Where(x => x.Length > 0));
            AssemblyReloadEvents.beforeAssemblyReload += () => { Push("reloading"); Disconnect(); };
            CompilationPipeline.compilationStarted += _ => { errors.Clear(); SessionState.SetString(ErrorsKey, ""); Push("compiling"); };
            CompilationPipeline.assemblyCompilationFinished += OnAssemblyCompiled;
            EditorApplication.update += Tick;
            EditorApplication.quitting += Disconnect;
            QueueReady();
        }

        /// <summary>Reads the port and token from the command line, else from Temp/kesher_link.json.</summary>
        static void ReadEndpoint()
        {
            foreach (var a in Environment.GetCommandLineArgs())
            {
                if (a.StartsWith("--kesher-port=")) int.TryParse(a.Substring(14), out port);
                else if (a.StartsWith("--kesher-token=")) token = a.Substring(15);
            }
            if (port > 0 && !string.IsNullOrEmpty(token)) return;
            try
            {
                var file = Path.Combine("Temp", "kesher_link.json");
                if (!File.Exists(file)) return;
                var e = JsonUtility.FromJson<Endpoint>(File.ReadAllText(file));
                if (e != null && e.port > 0 && !string.IsNullOrEmpty(e.token)) { port = e.port; token = e.token; }
            }
            catch (Exception) { }
        }

        [Serializable] class Endpoint { public int port; public string token; }

        /// <summary>A command from KesherAI (flat fields: JsonUtility reads them).</summary>
        [Serializable]
        class Cmd
        {
            public string type; public int id; public string cmd;
            public string path; public string name; public string primitive; public string package;
            public string[] components; public float[] position; public float[] rotation; public int width; public int height;
        }

        static void OnAssemblyCompiled(string assembly, CompilerMessage[] messages)
        {
            foreach (var m in messages)
            {
                if (m.type != CompilerMessageType.Error || errors.Count >= 50) continue;
                var file = (m.file ?? "").Replace('\\', '/');
                var code = "";
                var text = m.message ?? "";
                var at = text.IndexOf("error CS", StringComparison.Ordinal);
                if (at >= 0) { var end = text.IndexOf(':', at); code = end > at ? text.Substring(at + 6, end - at - 6) : ""; text = end > at ? text.Substring(end + 1).Trim() : text; }
                errors.Add("{\"file\":" + Q(file) + ",\"line\":" + m.line + ",\"column\":" + m.column + ",\"severity\":\"error\",\"code\":" + Q(code) + ",\"message\":" + Q(text) + "}");
            }
            SessionState.SetString(ErrorsKey, string.Join("\n", errors));
        }

        /// <summary>Pushes "ready" once Unity has finished compiling and importing (checked again on the next frame until then).</summary>
        static void QueueReady()
        {
            if (readyQueued) return;
            readyQueued = true;
            EditorApplication.delayCall += CheckReady;
        }

        static void CheckReady()
        {
            if (EditorApplication.isCompiling || EditorApplication.isUpdating || EditorApplication.timeSinceStartup < readyNotBefore) { EditorApplication.delayCall += CheckReady; return; }
            readyQueued = false;
            Push("ready");
        }

        static string StateJson(string state) => "{\"type\":\"state\",\"state\":" + Q(state) + ",\"errors\":[" + string.Join(",", errors) + "]}";

        static void Push(string state)
        {
            try
            {
                Directory.CreateDirectory("Temp");
                var at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                File.WriteAllText(Path.Combine("Temp", "kesher_ready.json"), "{\"state\":" + Q(state) + ",\"at\":" + at + ",\"errors\":[" + string.Join(",", errors) + "]}");
            }
            catch (Exception) { }
            Send(StateJson(state));
        }

        static void Tick()
        {
            if (client == null && EditorApplication.timeSinceStartup >= nextTry)
            {
                nextTry = EditorApplication.timeSinceStartup + 2;
                if (port <= 0 || string.IsNullOrEmpty(token)) ReadEndpoint();
                if (port > 0 && !string.IsNullOrEmpty(token)) Connect();
            }
            while (inbox.TryDequeue(out var line)) Run(line);
            if (packageRequest != null && packageRequest.IsCompleted)
            {
                var r = packageRequest; packageRequest = null;
                if (r.Status == UnityEditor.PackageManager.StatusCode.Success) Reply(packageCmdId, Q("Added " + r.Result.packageId + ". Unity now compiles and reloads; wait for ready."));
                else Fail(packageCmdId, r.Error != null ? r.Error.message : "Unity could not add the package.");
                QueueReady();
            }
        }

        static void Connect()
        {
            try
            {
                var c = new TcpClient();
                if (!c.ConnectAsync("127.0.0.1", port).Wait(1000)) { c.Close(); return; }
                client = c;
                stream = c.GetStream();
                var project = Path.GetDirectoryName(Application.dataPath);
                Send("{\"type\":\"hello\",\"token\":" + Q(token) + ",\"project\":" + Q(project) + ",\"version\":" + Q(Application.unityVersion) + "}");
                var busy = EditorApplication.isCompiling || EditorApplication.isUpdating || readyQueued;
                Send(StateJson(busy ? "compiling" : "ready"));
                if (busy) QueueReady();
                var s = stream;
                reader = new Thread(() => ReadLoop(s)) { IsBackground = true, Name = "KesherLink" };
                reader.Start();
            }
            catch (Exception) { Disconnect(); }
        }

        static void ReadLoop(NetworkStream s)
        {
            try
            {
                using (var r = new StreamReader(s, new UTF8Encoding(false)))
                {
                    string line;
                    while ((line = r.ReadLine()) != null)
                    {
                        if (line.Length > 1024 * 1024) break;
                        inbox.Enqueue(line);
                    }
                }
            }
            catch (Exception) { }
            EditorApplication.delayCall += Disconnect;
        }

        static void Disconnect()
        {
            try { stream?.Close(); client?.Close(); } catch (Exception) { }
            stream = null; client = null;
        }

        static void Send(string json)
        {
            var s = stream;
            if (s == null) return;
            try
            {
                var bytes = Encoding.UTF8.GetBytes(json + "\n");
                lock (writeLock) s.Write(bytes, 0, bytes.Length);
            }
            catch (Exception) { Disconnect(); }
        }

        static void Reply(int id, string resultJson) => Send("{\"type\":\"result\",\"id\":" + id + ",\"ok\":true,\"result\":" + resultJson + "}");
        static void Fail(int id, string message) => Send("{\"type\":\"result\",\"id\":" + id + ",\"ok\":false,\"error\":" + Q(message) + "}");

        /// <summary>Runs one command on the main thread and answers it.</summary>
        static void Run(string line)
        {
            Cmd c;
            try { c = JsonUtility.FromJson<Cmd>(line); } catch (Exception) { return; }
            if (c == null || c.type != "cmd") return;
            try
            {
                switch (c.cmd)
                {
                    case "state": Reply(c.id, StateJson(EditorApplication.isCompiling ? "compiling" : "ready")); break;
                    case "refresh":
                        // Imports changed files now; a changed script starts a compile (no forced full recompile).
                        AssetDatabase.Refresh(ImportAssetOptions.ForceSynchronousImport);
                        readyNotBefore = EditorApplication.timeSinceStartup + 0.5;
                        Reply(c.id, "{\"compiling\":" + (EditorApplication.isCompiling ? "true" : "false") + "}");
                        QueueReady();
                        break;
                    case "ensure_scene": Reply(c.id, Q(EnsureScene(c.path))); break;
                    case "create_primitive": Reply(c.id, Q(CreatePrimitive(c))); break;
                    case "save_scene": Reply(c.id, Q(SaveScene(c.path))); break;
                    case "screenshot": Reply(c.id, Q(Screenshot(c.path, c.width, c.height))); break;
                    case "add_package":
                        if (packageRequest != null) { Fail(c.id, "A package is being added already."); break; }
                        packageCmdId = c.id;
                        packageRequest = UnityEditor.PackageManager.Client.Add(c.package);
                        break;
                    case "quit": Reply(c.id, Q("Closing Unity.")); EditorApplication.delayCall += () => EditorApplication.Exit(0); break;
                    default: Fail(c.id, "Unknown command " + c.cmd + "."); break;
                }
            }
            catch (Exception e) { Fail(c.id, e.GetType().Name + ": " + e.Message); }
        }

        /// <summary>A path inside the project (relative, no "..").</summary>
        static string Inside(string path, string fallback)
        {
            var p = string.IsNullOrEmpty(path) ? fallback : path.Replace('\\', '/');
            if (Path.IsPathRooted(p) || p.Split('/').Contains("..")) throw new ArgumentException("Use a path inside the project: " + p);
            return p;
        }

        /// <summary>Opens the given scene, else keeps an open saved scene, else the first build scene, else a new one with a camera and light.</summary>
        static string EnsureScene(string path)
        {
            if (!string.IsNullOrEmpty(path))
            {
                var p = Inside(path, "");
                if (File.Exists(p)) { EditorSceneManager.OpenScene(p); return "Opened " + p + "."; }
                var made = EditorSceneManager.NewScene(NewSceneSetup.DefaultGameObjects, NewSceneMode.Single);
                Directory.CreateDirectory(Path.GetDirectoryName(p));
                EditorSceneManager.SaveScene(made, p);
                return "Made a new scene " + p + ".";
            }
            var active = EditorSceneManager.GetActiveScene();
            if (!string.IsNullOrEmpty(active.path)) return "Using " + active.path + ".";
            var first = EditorBuildSettings.scenes.FirstOrDefault(s => s.enabled && File.Exists(s.path));
            if (first != null) { EditorSceneManager.OpenScene(first.path); return "Opened " + first.path + "."; }
            var guid = AssetDatabase.FindAssets("t:Scene", new[] { "Assets" }).FirstOrDefault();
            if (guid != null) { var sp = AssetDatabase.GUIDToAssetPath(guid); EditorSceneManager.OpenScene(sp); return "Opened " + sp + "."; }
            EditorSceneManager.NewScene(NewSceneSetup.DefaultGameObjects, NewSceneMode.Single);
            return "Made a new scene (camera and light).";
        }

        static Type FindComponent(string n)
        {
            var direct = Type.GetType("UnityEngine." + n + ", UnityEngine") ?? Type.GetType(n);
            if (direct != null && typeof(Component).IsAssignableFrom(direct)) return direct;
            foreach (var a in AppDomain.CurrentDomain.GetAssemblies())
            {
                Type[] ts;
                try { ts = a.GetTypes(); } catch (System.Reflection.ReflectionTypeLoadException e) { ts = e.Types; }
                foreach (var t in ts) if (t != null && (t.FullName == n || t.Name == n) && typeof(Component).IsAssignableFrom(t) && !t.IsAbstract) return t;
            }
            return null;
        }

        static string CreatePrimitive(Cmd c)
        {
            PrimitiveType kind;
            if (!Enum.TryParse(c.primitive ?? "Cube", true, out kind)) throw new ArgumentException("No primitive " + c.primitive + ".");
            var go = GameObject.CreatePrimitive(kind);
            if (!string.IsNullOrEmpty(c.name)) go.name = c.name;
            if (c.position != null && c.position.Length == 3) go.transform.position = new Vector3(c.position[0], c.position[1], c.position[2]);
            if (c.rotation != null && c.rotation.Length == 3) go.transform.eulerAngles = new Vector3(c.rotation[0], c.rotation[1], c.rotation[2]);
            var log = new StringBuilder("Made " + go.name);
            foreach (var n in c.components ?? new string[0])
            {
                var t = FindComponent(n);
                if (t == null) log.Append("; no component " + n + " (does it compile?)");
                else { go.AddComponent(t); log.Append("; added " + n); }
            }
            EditorSceneManager.MarkSceneDirty(go.scene);
            return log.ToString() + ".";
        }

        static string SaveScene(string path)
        {
            var scene = EditorSceneManager.GetActiveScene();
            var target = Inside(path, string.IsNullOrEmpty(scene.path) ? "Assets/Scenes/Main.unity" : scene.path);
            Directory.CreateDirectory(Path.GetDirectoryName(target));
            if (!EditorSceneManager.SaveScene(scene, target)) throw new Exception("Unity did not save the scene.");
            return "Saved the scene to " + target + ".";
        }

        /// <summary>Renders the Scene view's camera (else the main camera, else a temporary one framing the scene) into a PNG.</summary>
        static string Screenshot(string path, int width, int height)
        {
            var target = Inside(path, "Temp/kesher-shot.png");
            width = Mathf.Clamp(width <= 0 ? 1280 : width, 64, 4096);
            height = Mathf.Clamp(height <= 0 ? 720 : height, 64, 4096);
            Camera cam = SceneView.lastActiveSceneView != null ? SceneView.lastActiveSceneView.camera : null;
            if (cam == null) cam = Camera.main;
            GameObject temp = null;
            if (cam == null)
            {
                temp = new GameObject("KesherShotCamera") { hideFlags = HideFlags.HideAndDontSave };
                cam = temp.AddComponent<Camera>();
                var bounds = new Bounds(Vector3.zero, Vector3.one);
                foreach (var r in UnityEngine.Object.FindObjectsByType<Renderer>(FindObjectsSortMode.None)) bounds.Encapsulate(r.bounds);
                var size = Mathf.Max(bounds.extents.magnitude, 1f);
                cam.transform.position = bounds.center + new Vector3(1f, 0.8f, -1f).normalized * size * 2.5f;
                cam.transform.LookAt(bounds.center);
            }
            var rt = new RenderTexture(width, height, 24, RenderTextureFormat.ARGB32);
            var oldTarget = cam.targetTexture;
            var oldActive = RenderTexture.active;
            try
            {
                cam.targetTexture = rt;
                cam.Render();
                RenderTexture.active = rt;
                var tex = new Texture2D(width, height, TextureFormat.RGB24, false);
                tex.ReadPixels(new Rect(0, 0, width, height), 0, 0);
                tex.Apply();
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                File.WriteAllBytes(target, tex.EncodeToPNG());
                UnityEngine.Object.DestroyImmediate(tex);
            }
            finally
            {
                cam.targetTexture = oldTarget;
                RenderTexture.active = oldActive;
                rt.Release();
                UnityEngine.Object.DestroyImmediate(rt);
                if (temp != null) UnityEngine.Object.DestroyImmediate(temp);
            }
            return target;
        }

        /// <summary>A JSON string literal.</summary>
        static string Q(string s)
        {
            var b = new StringBuilder("\"");
            foreach (var ch in s ?? "")
            {
                if (ch == '"') b.Append("\\\"");
                else if (ch == '\\') b.Append("\\\\");
                else if (ch == '\n') b.Append("\\n");
                else if (ch == '\r') b.Append("\\r");
                else if (ch == '\t') b.Append("\\t");
                else if (ch < 0x20) b.Append("\\u").Append(((int)ch).ToString("x4"));
                else b.Append(ch);
            }
            return b.Append('"').ToString();
        }
    }
}
