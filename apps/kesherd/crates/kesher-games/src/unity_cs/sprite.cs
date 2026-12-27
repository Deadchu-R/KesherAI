var path = @@path@@;
@@folders@@
UnityEditor.AssetDatabase.ImportAsset(path, UnityEditor.ImportAssetOptions.ForceSynchronousImport);
var ti = UnityEditor.AssetImporter.GetAtPath(path) as UnityEditor.TextureImporter;
if (ti == null) return "Unity did not import " + path + " as a picture.";
ti.textureType = UnityEditor.TextureImporterType.Sprite;
ti.spriteImportMode = UnityEditor.SpriteImportMode.Single;
ti.spritePixelsPerUnit = @@ppu@@;
ti.filterMode = UnityEngine.FilterMode.@@filter_mode@@;
ti.textureCompression = UnityEditor.TextureImporterCompression.@@compression_mode@@;
ti.alphaIsTransparency = true;
ti.mipmapEnabled = false;
int w, h; ti.GetSourceTextureWidthAndHeight(out w, out h);
// Keep the full size (Unity's default limit is 2048).
var size = 32; while (size < System.Math.Max(w, h) && size < 16384) size *= 2;
ti.maxTextureSize = size;
ti.SaveAndReimport();
var sp = UnityEditor.AssetDatabase.LoadAssetAtPath<UnityEngine.Sprite>(path);
if (sp == null) return "Imported " + path + ", but Unity made no sprite from it.";
return "Imported " + path + " as a sprite: " + w + "x" + h + " px, @@ppu@@ pixels per unit (" + (w / @@ppu@@f) + " x " + (h / @@ppu@@f) + " units), @@filter@@ filter, @@compression@@ compression. Use it with a SpriteRenderer (unity_modify_scene set_property SpriteRenderer m_Sprite = this path).";