## kesher_godot_ops.gd
## Self-contained headless SceneTree mutator for KesherAI.
##
## Usage:
##   godot --headless --path <project_dir> --script /abs/path/to/kesher_godot_ops.gd -- <request.json> <response.json>
##
## The request is a JSON object with a "commands" array. Each command is an
## object with an "op" field. Supported ops:
##   - create_scene: { op:"create_scene", path:"res://x.tscn", root:"Node2D" }
##   - add_node:     { op:"add_node", scene:"res://x.tscn", parent:".", name:"Child", type:"Sprite2D" }
##   - set_property: { op:"set_property", scene:"res://x.tscn", node:"Child", property:"position", value:{x:1,y:2} }
##   - attach_script:{ op:"attach_script", scene:"res://x.tscn", node:"Child", script:"res://a.gd" }
##   - save_scene:   { op:"save_scene", scene:"res://x.tscn" }
##
## Path confinement: every res:// path is resolved through ProjectSettings and
## must stay inside the project directory. ClassDB validation is required for
## every node type before instantiation.
##
## The response is a JSON object with "ok" (bool), "results" (array, one per
## command), and optional "error" when the whole batch is refused.

extends SceneTree

const _OPS := ["create_scene", "add_node", "set_property", "attach_script", "save_scene"]


func _init() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() < 2:
		_quit_with({"ok": false, "error": "Usage: kesher_godot_ops.gd -- <request.json> <response.json>"})
		return
	var req_path := args[0]
	var res_path := args[1]
	var req_text := _read_text(req_path)
	if req_text == "":
		_quit_with({"ok": false, "error": "Could not read request: " + req_path})
		return
	var parsed = JSON.parse_string(req_text)
	if parsed == null or typeof(parsed) != TYPE_DICTIONARY or not parsed.has("commands"):
		_quit_with({"ok": false, "error": "Request must be a JSON object with a 'commands' array"})
		return
	var commands = parsed["commands"]
	if typeof(commands) != TYPE_ARRAY:
		_quit_with({"ok": false, "error": "'commands' must be an array"})
		return
	var results: Array[Dictionary] = []
	var all_ok := true
	for i in range(commands.size()):
		var cmd = commands[i]
		if typeof(cmd) != TYPE_DICTIONARY or not cmd.has("op"):
			results.append({"ok": false, "error": "Command %d: missing 'op'" % i})
			all_ok = false
			continue
		var op = str(cmd["op"])
		if op not in _OPS:
			results.append({"ok": false, "error": "Unknown op: " + op})
			all_ok = false
			continue
		var r: Dictionary
		match op:
			"create_scene":
				r = _cmd_create_scene(cmd)
			"add_node":
				r = _cmd_add_node(cmd)
			"set_property":
				r = _cmd_set_property(cmd)
			"attach_script":
				r = _cmd_attach_script(cmd)
			"save_scene":
				r = _cmd_save_scene(cmd)
			_:
				r = {"ok": false, "error": "Unimplemented op: " + op}
		results.append(r)
		if not r.get("ok", false):
			all_ok = false
	var out := {"ok": all_ok, "results": results}
	var json_out := JSON.stringify(out, "\t")
	var f := FileAccess.open(res_path, FileAccess.WRITE)
	if f == null:
		push_error("Could not write response: " + res_path)
		quit(1)
		return
	f.store_string(json_out)
	f.close()
	quit(0 if all_ok else 1)


func _quit_with(resp: Dictionary) -> void:
	# Fallback when we cannot even write the response file.
	print(JSON.stringify(resp))
	quit(1)


func _read_text(path: String) -> String:
	if not FileAccess.file_exists(path):
		return ""
	var f := FileAccess.open(path, FileAccess.READ)
	if f == null:
		return ""
	var t := f.get_as_text()
	f.close()
	return t


## Resolves a res:// path and refuses anything that escapes the project dir.
func _safe_res_path(res_path: String) -> String:
	if not res_path.begins_with("res://"):
		return ""
	var global := ProjectSettings.globalize_path(res_path)
	var root := ProjectSettings.globalize_path("res://")
	# Normalise separators for comparison.
	global = global.replace("\\", "/")
	root = root.replace("\\", "/")
	if not root.ends_with("/"):
		root += "/"
	if not global.begins_with(root):
		return ""
	return res_path


func _load_packed(scene_path: String) -> PackedScene:
	var safe := _safe_res_path(scene_path)
	if safe == "":
		return null
	if not ResourceLoader.exists(safe):
		return null
	var res = ResourceLoader.load(safe)
	if res is PackedScene:
		return res as PackedScene
	return null


func _save_packed(packed: PackedScene, scene_path: String) -> Dictionary:
	var safe := _safe_res_path(scene_path)
	if safe == "":
		return {"ok": false, "error": "Path outside project: " + scene_path}
	var err := ResourceSaver.save(packed, safe)
	if err != OK:
		return {"ok": false, "error": "ResourceSaver.save failed (%d) for %s" % [err, safe]}
	return {"ok": true, "path": safe}


func _cmd_create_scene(cmd: Dictionary) -> Dictionary:
	var path = str(cmd.get("path", ""))
	var root_name = str(cmd.get("root", "Node"))
	if path == "":
		return {"ok": false, "error": "create_scene: missing 'path'"}
	if _safe_res_path(path) == "":
		return {"ok": false, "error": "create_scene: path outside project or not res://"}
	if not ClassDB.class_exists(root_name) or not ClassDB.can_instantiate(root_name):
		return {"ok": false, "error": "create_scene: invalid root class '%s'" % root_name}
	var root: Node = ClassDB.instantiate(root_name)
	if root == null:
		return {"ok": false, "error": "create_scene: could not instantiate '%s'" % root_name}
	root.name = "Root"
	var packed := PackedScene.new()
	var err := packed.pack(root)
	root.free()
	if err != OK:
		return {"ok": false, "error": "create_scene: pack failed (%d)" % err}
	return _save_packed(packed, path)


func _cmd_add_node(cmd: Dictionary) -> Dictionary:
	var scene_path = str(cmd.get("scene", ""))
	var parent_path = str(cmd.get("parent", "."))
	var node_name = str(cmd.get("name", ""))
	var node_type = str(cmd.get("type", "Node"))
	if scene_path == "" or node_name == "":
		return {"ok": false, "error": "add_node: missing 'scene' or 'name'"}
	if _safe_res_path(scene_path) == "":
		return {"ok": false, "error": "add_node: scene path outside project"}
	if not ClassDB.class_exists(node_type) or not ClassDB.can_instantiate(node_type):
		return {"ok": false, "error": "add_node: invalid node class '%s'" % node_type}
	var packed := _load_packed(scene_path)
	if packed == null:
		return {"ok": false, "error": "add_node: could not load scene '%s'" % scene_path}
	var state := packed.get_state()
	# Find parent index by path. "." means the root (index 0).
	var parent_idx := -1
	if parent_path == ".":
		parent_idx = 0
	else:
		for i in range(state.get_node_count()):
			if state.get_node_path(i) == NodePath(parent_path):
				parent_idx = i
				break
	if parent_idx < 0:
		return {"ok": false, "error": "add_node: parent not found: '%s'" % parent_path}
	# Add the new node at the end, parented to parent_idx.
	var idx := state.get_node_count()
	state.add_node(idx)
	state.set_node_type(idx, node_type)
	state.set_node_name(idx, node_name)
	state.set_node_parent(idx, parent_idx)
	# Re-pack from state.
	var new_packed := PackedScene.new()
	new_packed.set_state(state)
	return _save_packed(new_packed, scene_path)


func _cmd_set_property(cmd: Dictionary) -> Dictionary:
	var scene_path = str(cmd.get("scene", ""))
	var node_path = str(cmd.get("node", ""))
	var prop = str(cmd.get("property", ""))
	var value = cmd.get("value", null)
	if scene_path == "" or node_path == "" or prop == "":
		return {"ok": false, "error": "set_property: missing 'scene', 'node' or 'property'"}
	if _safe_res_path(scene_path) == "":
		return {"ok": false, "error": "set_property: scene path outside project"}
	var packed := _load_packed(scene_path)
	if packed == null:
		return {"ok": false, "error": "set_property: could not load scene '%s'" % scene_path}
	var instance := packed.instantiate()
	var target := instance.get_node_or_null(NodePath(node_path))
	if target == null:
		instance.free()
		return {"ok": false, "error": "set_property: node not found: '%s'" % node_path}
	if not target.get_property_list().any(func(p): return p["name"] == prop):
		instance.free()
		return {"ok": false, "error": "set_property: property '%s' not found on '%s'" % [prop, node_path]}
	target.set(prop, value)
	var new_packed := PackedScene.new()
	var err := new_packed.pack(instance)
	instance.free()
	if err != OK:
		return {"ok": false, "error": "set_property: pack failed (%d)" % err}
	return _save_packed(new_packed, scene_path)


func _cmd_attach_script(cmd: Dictionary) -> Dictionary:
	var scene_path = str(cmd.get("scene", ""))
	var node_path = str(cmd.get("node", ""))
	var script_path = str(cmd.get("script", ""))
	if scene_path == "" or node_path == "" or script_path == "":
		return {"ok": false, "error": "attach_script: missing 'scene', 'node' or 'script'"}
	if _safe_res_path(scene_path) == "" or _safe_res_path(script_path) == "":
		return {"ok": false, "error": "attach_script: path outside project"}
	if not ResourceLoader.exists(script_path):
		return {"ok": false, "error": "attach_script: script not found: '%s'" % script_path}
	var scr = ResourceLoader.load(script_path)
	if scr == null or not (scr is Script):
		return {"ok": false, "error": "attach_script: could not load script '%s'" % script_path}
	var packed := _load_packed(scene_path)
	if packed == null:
		return {"ok": false, "error": "attach_script: could not load scene '%s'" % scene_path}
	var instance := packed.instantiate()
	var target := instance.get_node_or_null(NodePath(node_path))
	if target == null:
		instance.free()
		return {"ok": false, "error": "attach_script: node not found: '%s'" % node_path}
	target.set_script(scr)
	var new_packed := PackedScene.new()
	var err := new_packed.pack(instance)
	instance.free()
	if err != OK:
		return {"ok": false, "error": "attach_script: pack failed (%d)" % err}
	return _save_packed(new_packed, scene_path)


func _cmd_save_scene(cmd: Dictionary) -> Dictionary:
	var scene_path = str(cmd.get("scene", ""))
	if scene_path == "":
		return {"ok": false, "error": "save_scene: missing 'scene'"}
	var packed := _load_packed(scene_path)
	if packed == null:
		return {"ok": false, "error": "save_scene: could not load scene '%s'" % scene_path}
	return _save_packed(packed, scene_path)