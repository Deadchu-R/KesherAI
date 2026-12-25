import glob, json, os, runpy, sys
import numpy as np, trimesh
a = json.loads(sys.argv[1])
p3 = os.path.join(a["code"], "P3-SAM")
demo = os.path.join(p3, "demo")
out = a["out"]
os.makedirs(out, exist_ok=True)
for extra in (os.path.join(a["code"], "XPart", "partgen"), p3, demo):
    if os.path.isdir(extra) and extra not in sys.path:
        sys.path.insert(0, extra)
try:
    from models import sonata
    _load = sonata.load
    def load(*args, **kw):
        kw["download_root"] = a["sonata"]
        try:
            import flash_attn  # noqa: F401
        except ImportError:
            cc = dict(kw.get("custom_config") or {})
            cc.update(enable_flash=False, enc_patch_size=[1024] * 5)
            kw["custom_config"] = cc
        return _load(*args, **kw)
    sonata.load = load
except Exception as e:
    print("sonata not adjusted:", e)
sys.argv = ["auto_mask.py", "--mesh_path", a["mesh"], "--output_path", out, "--parallel", "0", "--post_process", "0", "--clean_mesh", "0", "--save_mid_res", "1", "--show_info", "0", "--show_time_info", "1"]
if a.get("ckpt"):
    sys.argv += ["--ckpt_path", a["ckpt"]]
# Lighter than the demo's defaults (100 000 points, 400 prompts), which filled a 24 GB card and spilled into the
# computer's memory (found on the PC: ten minutes on a small chair). Only the flags this auto_mask.py knows.
src = open(os.path.join(demo, "auto_mask.py"), encoding="utf-8").read()
for flag, value in (("--point_num", "30000"), ("--prompt_num", "200"), ("--prompt_bs", "8")):
    if flag in src:
        sys.argv += [flag, value]
# mesh_sam() sets point_num = 100000 and prompt_num = 400 itself, whatever the flags say: a copy with those two lines
# lowered runs instead (beside it, so its imports work), and is removed after.
import re
light, n1 = re.subn(r"\bpoint_num\s*=\s*100000\b", "point_num = 30000", src)
light, n2 = re.subn(r"\bprompt_num\s*=\s*400\b", "prompt_num = 200", light)
# Said in the log, so a run on the PC shows whether the lighter settings took.
print(f"kesher: lighter run (points lowered in {n1} place(s), prompts in {n2})", flush=True)
script = os.path.join(demo, "auto_mask_kesher.py")
open(script, "w", encoding="utf-8").write(light)
os.chdir(demo)
try:
    runpy.run_path(script, run_name="__main__")
finally:
    try:
        os.remove(script)
    except OSError:
        pass
# auto_mask.py writes the face ids only with its in-between results on (save_mid_res), as several stages: the final one
# (after post-processing when it ran) is the answer, not the original or the filtered ones.
ids = glob.glob(os.path.join(out, "**", "*face_ids.npy"), recursive=True)
best = [f for k in ("final_post_face_ids", "final_face_ids") for f in ids if os.path.basename(f).endswith(k + ".npy")]
if not ids:
    raise SystemExit("P3-SAM wrote no face ids")
labels = np.load((best or sorted(ids))[0])
mesh = trimesh.load(a["mesh"], force="mesh")
c = mesh.triangles_center
n = min(len(c), len(labels))
json.dump({"faces": [[round(float(x), 5) for x in c[i]] + [int(labels[i])] for i in range(n)]}, open(os.path.join(out, "parts.json"), "w"))
print("DONE", n)
