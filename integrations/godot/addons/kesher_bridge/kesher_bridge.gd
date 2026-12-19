@tool
extends EditorPlugin
## KesherAI Bridge: connects the Godot editor to KesherAI on this computer (never the other way round) and answers
## its commands. Every change goes through the editor's undo history, so Ctrl+Z takes it back.
## Before any command runs, both sides prove they know this KesherAI session's token (core godot-auth.ts): the addon
## sends a fresh nonce and HMAC-SHA256(token, "godot-hello:" + nonce), and runs nothing until KesherAI answers with
## HMAC-SHA256(token, "kesher-welcome:" + nonce). Another program on this computer posing as KesherAI gets nothing run.

const VERSION := "0.2.0"
const URL := "ws://127.0.0.1:7420/api/godot/ws"
const TOKEN_FILE := "KesherAI/godot_bridge_token"

var _ws := WebSocketPeer.new()
var _connected := false
var _retry := 0.0
var _nonce := ""
var _token := ""
var _trusted := false

func _enter_tree() -> void:
	set_process(true)
	_open()

func _exit_tree() -> void:
	_ws.close()

## This session's token, written by KesherAI in the user's data folder (empty when KesherAI has not written one yet).
func _read_token() -> String:
	var path := OS.get_data_dir().path_join(TOKEN_FILE)
	if not FileAccess.file_exists(path):
		return ""
	return FileAccess.get_file_as_string(path).strip_edges()

func _hmac(text: String) -> String:
	return Crypto.new().hmac_digest(HashingContext.HASH_SHA256, _token.to_utf8_buffer(), text.to_utf8_buffer()).hex_encode()

func _open() -> void:
	_trusted = false
	_token = _read_token()
	if _token == "":
		return
	_ws = WebSocketPeer.new()
	_ws.inbound_buffer_size = 16 * 1024 * 1024
	_ws.outbound_buffer_size = 16 * 1024 * 1024
	_ws.connect_to_url(URL)

func _process(delta: float) -> void:
	_ws.poll()
	var state := _ws.get_ready_state()
	if state == WebSocketPeer.STATE_OPEN:
		if not _connected:
			_connected = true
			_nonce = Crypto.new().generate_random_bytes(32).hex_encode()
			_send({"event": "hello", "nonce": _nonce, "auth": _hmac("godot-hello:" + _nonce), "project": ProjectSettings.get_setting("application/config/name", "Project"), "engine": Engine.get_version_info().string, "bridge": VERSION, "projectFile": ProjectSettings.globalize_path("res://project.godot"), "pid": OS.get_process_id(), "csharp": _has_csproj()})
		while _ws.get_available_packet_count() > 0:
			_on_message(_ws.get_packet().get_string_from_utf8())
	elif state == WebSocketPeer.STATE_CLOSED:
		_connected = false
		_retry += delta
		if _retry > 5.0:
			_retry = 0.0
			_open()

func _has_csproj() -> bool:
	for f in DirAccess.get_files_at("res://"):
		if f.ends_with(".csproj"):
			return true
	return false

func _send(msg: Dictionary) -> void:
	_ws.send_text(JSON.stringify(msg))

func _on_message(text: String) -> void:
	var msg = JSON.parse_string(text)
	if typeof(msg) != TYPE_DICTIONARY:
		return
	# Nothing runs until KesherAI proved it knows the token (compared in full; the nonce is new for each connection).
	if not _trusted:
		if msg.get("event", "") == "welcome" and _nonce != "" and String(msg.get("proof", "")) == _hmac("kesher-welcome:" + _nonce):
			_trusted = true
		else:
			_ws.close(4001, "not authenticated")
		return
	if not msg.has("id") or not msg.has("cmd"):
		return
	var out := {"id": msg.id}
	var r = _run(String(msg.cmd), msg)
	if typeof(r) == TYPE_DICTIONARY and r.has("error"):
		out["ok"] = false
		out["error"] = r.error
	else:
		out["ok"] = true
		out["result"] = r
	_send(out)

func _root() -> Node:
	return EditorInterface.get_edited_scene_root()

func _node(path: String) -> Node:
	var root := _root()
	if root == null:
		return null
	if path == "" or path == "." or path == root.name:
		return root
	return root.get_node_or_null(NodePath(path))

func _res(path: String) -> String:
	# Only files inside the project.
	if not path.begins_with("res://") or path.contains(".."):
		return ""
	return path

func _tree(n: Node, depth: int) -> Dictionary:
	var d := {"name": n.name, "type": n.get_class()}
	var s = n.get_script()
	if s:
		d["script"] = s.resource_path
	if depth > 0 and n.get_child_count() > 0:
		var kids := []
		for c in n.get_children():
			if c.owner == _root() or c == _root():
				kids.append(_tree(c, depth - 1))
		d["children"] = kids
	return d

func _value(v):
	match typeof(v):
		TYPE_VECTOR2, TYPE_VECTOR2I, TYPE_VECTOR3, TYPE_VECTOR3I, TYPE_COLOR, TYPE_RECT2, TYPE_TRANSFORM2D, TYPE_TRANSFORM3D, TYPE_QUATERNION, TYPE_BASIS:
			return var_to_str(v)
		TYPE_OBJECT:
			return v.resource_path if v is Resource and v.resource_path != "" else (v.get_class() if v else null)
		_:
			return v

func _parse(v, current):
	# Values come as JSON; Godot types are written like Vector2(1, 2) or Color(1, 0, 0, 1).
	if typeof(v) == TYPE_STRING and typeof(current) != TYPE_STRING and typeof(current) != TYPE_STRING_NAME:
		if v.begins_with("res://"):
			return load(v)
		var p = str_to_var(v)
		if p != null:
			return p
	if typeof(current) == TYPE_INT and typeof(v) == TYPE_FLOAT:
		return int(v)
	return v

func _run(cmd: String, a: Dictionary):
	var ur := get_undo_redo()
	match cmd:
		"ping":
			return "pong"
		"tree":
			var root := _root()
			if root == null:
				return {"scene": null}
			return {"scene": root.scene_file_path, "root": _tree(root, int(a.get("depth", 6)))}
		"get":
			var n := _node(String(a.get("path", "")))
			if n == null:
				return {"error": "No such node."}
			var props := {}
			for p in n.get_property_list():
				if p.usage & PROPERTY_USAGE_EDITOR and not String(p.name).begins_with("_"):
					props[p.name] = _value(n.get(p.name))
			return {"name": n.name, "type": n.get_class(), "properties": props}
		"class_info":
			# One engine class from ClassDB (read only): its parents and its own editor properties, methods and signals
			# (inherited ones too with "inherited"), names filtered by "filter", at most 150 of each.
			var c := String(a.get("class", ""))
			if not ClassDB.class_exists(c):
				return {"error": "Unknown class: " + c}
			var own := not bool(a.get("inherited", false))
			var f := String(a.get("filter", "")).to_lower()
			var chain := []
			var up := ClassDB.get_parent_class(c)
			while up != "":
				chain.append(String(up))
				up = ClassDB.get_parent_class(up)
			var props := []
			for x in ClassDB.class_get_property_list(c, own):
				if props.size() < 150 and x.usage & PROPERTY_USAGE_EDITOR and (f == "" or String(x.name).to_lower().contains(f)):
					props.append({"name": String(x.name), "type": type_string(x.type)})
			var methods := []
			for m in ClassDB.class_get_method_list(c, own):
				if methods.size() < 150 and not String(m.name).begins_with("_") and (f == "" or String(m.name).to_lower().contains(f)):
					var args := []
					for g in m.args:
						args.append({"name": String(g.name), "type": type_string(g.type)})
					methods.append({"name": String(m.name), "args": args, "returns": type_string(m["return"].type)})
			var sigs := []
			for sg in ClassDB.class_get_signal_list(c, own):
				if sigs.size() < 150 and (f == "" or String(sg.name).to_lower().contains(f)):
					sigs.append(String(sg.name))
			return {"class": c, "inherits": chain, "properties": props, "methods": methods, "signals": sigs}
		"add":
			var parent := _node(String(a.get("parent", "")))
			if parent == null:
				return {"error": "No such parent node."}
			var t := String(a.get("type", "Node"))
			var n: Node
			if t.begins_with("res://") and t.ends_with(".tscn"):
				n = load(t).instantiate()
			elif ClassDB.class_exists(t) and ClassDB.is_parent_class(t, "Node") and ClassDB.can_instantiate(t):
				n = ClassDB.instantiate(t)
			else:
				return {"error": "Unknown node type: " + t}
			n.name = String(a.get("name", t))
			ur.create_action("KesherAI: add " + n.name)
			ur.add_do_method(parent, "add_child", n, true)
			ur.add_do_method(n, "set_owner", _root())
			ur.add_do_reference(n)
			ur.add_undo_method(parent, "remove_child", n)
			ur.commit_action()
			return {"path": String(_root().get_path_to(n))}
		"set":
			var n := _node(String(a.get("path", "")))
			if n == null:
				return {"error": "No such node."}
			var prop := String(a.get("property", ""))
			if not prop in n:
				return {"error": "The node has no property " + prop}
			var old = n.get(prop)
			var raw = a.get("value")
			if typeof(raw) == TYPE_STRING and String(raw).begins_with("res://") and not ResourceLoader.exists(String(raw)):
				return {"error": "No such resource: " + String(raw)}
			var nv = _parse(raw, old)
			ur.create_action("KesherAI: set " + prop)
			ur.add_do_property(n, prop, nv)
			ur.add_undo_property(n, prop, old)
			ur.commit_action()
			return {"value": _value(n.get(prop))}
		"remove":
			var n := _node(String(a.get("path", "")))
			if n == null or n == _root():
				return {"error": "No such node (the root cannot be removed)."}
			var parent := n.get_parent()
			ur.create_action("KesherAI: remove " + n.name)
			ur.add_do_method(parent, "remove_child", n)
			ur.add_undo_method(parent, "add_child", n, true)
			ur.add_undo_method(n, "set_owner", _root())
			ur.add_undo_reference(n)
			ur.commit_action()
			return true
		"attach_script":
			var n := _node(String(a.get("path", "")))
			var sp := _res(String(a.get("script", "")))
			if n == null or sp == "":
				return {"error": "A node and a res:// script are needed."}
			var scr = load(sp)
			ur.create_action("KesherAI: attach script")
			ur.add_do_method(n, "set_script", scr)
			ur.add_undo_method(n, "set_script", n.get_script())
			ur.commit_action()
			return true
		"open":
			var p := _res(String(a.get("scene", "")))
			if p == "" or not FileAccess.file_exists(p):
				return {"error": "No such scene."}
			EditorInterface.open_scene_from_path(p)
			return true
		"new_scene":
			var p := _res(String(a.get("scene", "")))
			var t := String(a.get("root", "Node2D"))
			if p == "" or not p.ends_with(".tscn") or not ClassDB.class_exists(t):
				return {"error": "A res://….tscn path and a root type are needed."}
			if FileAccess.file_exists(p):
				return {"error": "That scene already exists."}
			var root: Node = ClassDB.instantiate(t)
			root.name = p.get_file().get_basename()
			var packed := PackedScene.new()
			packed.pack(root)
			DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(p.get_base_dir()))
			ResourceSaver.save(packed, p)
			root.free()
			EditorInterface.get_resource_filesystem().scan()
			EditorInterface.open_scene_from_path(p)
			return true
		"save":
			return EditorInterface.save_scene() == OK
		"read":
			var p := _res(String(a.get("file", "")))
			if p == "" or not FileAccess.file_exists(p):
				return {"error": "No such file."}
			return {"text": FileAccess.get_file_as_string(p)}
		"write":
			var p := _res(String(a.get("file", "")))
			if p == "":
				return {"error": "Files are written inside the project (res://) only."}
			DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(p.get_base_dir()))
			var f := FileAccess.open(p, FileAccess.WRITE)
			if f == null:
				return {"error": "Could not write the file."}
			f.store_string(String(a.get("text", "")))
			f.close()
			EditorInterface.get_resource_filesystem().update_file(p)
			EditorInterface.get_resource_filesystem().scan()
			return true
		"files":
			var out := []
			_list("res://", out, 0)
			return {"files": out}
		"run":
			if String(a.get("scene", "")) != "":
				EditorInterface.play_custom_scene(_res(String(a.scene)))
			elif a.get("current", false):
				EditorInterface.play_current_scene()
			else:
				EditorInterface.play_main_scene()
			return true
		"stop":
			EditorInterface.stop_playing_scene()
			return true
		"playing":
			return EditorInterface.is_playing_scene()
		"log":
			# The running game's log (file logging is on by default in Godot 4).
			var lp := "user://logs/godot.log"
			if not FileAccess.file_exists(lp):
				return {"text": ""}
			var t := FileAccess.get_file_as_string(lp)
			return {"text": t.substr(max(0, t.length() - 12000))}
		"screenshot":
			var vp: Viewport = EditorInterface.get_editor_viewport_3d(0) if String(a.get("view", "2d")) == "3d" else EditorInterface.get_editor_viewport_2d()
			var img := vp.get_texture().get_image()
			if img.get_width() > 1280:
				img.resize(1280, int(img.get_height() * 1280.0 / img.get_width()))
			return {"png": Marshalls.raw_to_base64(img.save_png_to_buffer())}
		"set_cells":
			# GridMap cells, one undo step: cells is [[x, y, z, item, orientation?], …]; item -1 clears a cell.
			var g := _node(String(a.get("path", "")))
			if g == null or not g is GridMap:
				return {"error": "The node is not a GridMap."}
			var cells: Array = a.get("cells", [])
			if cells.size() > 2000:
				return {"error": "At most 2000 cells at a time."}
			var lib: MeshLibrary = g.mesh_library
			ur.create_action("KesherAI: set GridMap cells")
			var done := 0
			for c in cells:
				if typeof(c) != TYPE_ARRAY or c.size() < 4:
					continue
				var pos := Vector3i(int(c[0]), int(c[1]), int(c[2]))
				var item := int(c[3])
				if item >= 0 and (lib == null or lib.get_item_list().find(item) == -1):
					return {"error": "The mesh library has no item " + str(item)}
				var ori := int(c[4]) if c.size() > 4 else 0
				ur.add_do_method(g, "set_cell_item", pos, item, ori)
				ur.add_undo_method(g, "set_cell_item", pos, g.get_cell_item(pos), g.get_cell_item_orientation(pos))
				done += 1
			ur.commit_action()
			return {"cells": done}
		"new_resource":
			# A new built-in resource (ParticleProcessMaterial, StandardMaterial3D, …) on a node's property, one undo step;
			# props sets its own properties, in the same value form as "set".
			var n := _node(String(a.get("path", "")))
			var prop := String(a.get("property", ""))
			var rt := String(a.get("type", ""))
			if n == null or not prop in n:
				return {"error": "No such node or property."}
			if not ClassDB.class_exists(rt) or not ClassDB.is_parent_class(rt, "Resource") or not ClassDB.can_instantiate(rt):
				return {"error": "Unknown resource type: " + rt}
			var res: Resource = ClassDB.instantiate(rt)
			var bad := []
			var rp: Dictionary = a.get("props", {})
			for k in rp:
				if k in res:
					res.set(k, _parse(rp[k], res.get(k)))
				else:
					bad.append(String(k))
			ur.create_action("KesherAI: new " + rt)
			ur.add_do_property(n, prop, res)
			ur.add_undo_property(n, prop, n.get(prop))
			ur.add_do_reference(res)
			ur.commit_action()
			return {"type": rt, "unknownProps": bad}
		"bake_navmesh":
			# Bakes a NavigationRegion2D or 3D's navigation mesh now (on this thread, so the result is ready).
			var r := _node(String(a.get("path", "")))
			if r == null or not (r is NavigationRegion3D or r is NavigationRegion2D):
				return {"error": "The node is not a NavigationRegion2D or 3D."}
			r.bake_navigation_mesh(false)
			return {"baked": true}
		"standin_moves":
			# Moves made in KesherAI's stand-in of this scene, while Godot is open: into the open scene (opened if it
			# is not), as one undo step, for her to save; a node that moved here too keeps its place here.
			var scene := String(a.get("scene", ""))
			if not scene.begins_with("res://") or not scene.ends_with(".tscn"):
				return {"error": "A scene inside the project (res://….tscn)."}
			if _root() == null or _root().scene_file_path != scene:
				EditorInterface.open_scene_from_path(scene)
			var root := _root()
			if root == null or root.scene_file_path != scene:
				return {"error": "The scene could not be opened in Godot."}
			var written := 0
			var missing := []
			var conflicts := []
			ur.create_action("KesherAI: moves from the stand-in")
			for c in a.get("changes", []):
				if typeof(c) != TYPE_DICTIONARY:
					continue
				var path := String(c.get("path", ""))
				var n := root.get_node_or_null(NodePath(path))
				if n == null or n.scene_file_path != "" and n != root and n.owner != root:
					missing.append(path)
					continue
				var from = c.get("from")
				if n is Node3D and typeof(c.get("transform")) == TYPE_DICTIONARY:
					var t: Dictionary = c.transform
					var now := _flat3(n.transform)
					if typeof(from) == TYPE_ARRAY and from.size() == 12 and not _same(now, from):
						conflicts.append(path)
						continue
					var nt := _transform3(t.get("basis", []), t.get("origin", []))
					ur.add_do_property(n, "transform", nt)
					ur.add_undo_property(n, "transform", n.transform)
					written += 1
				elif n is Node2D and typeof(c.get("position2d")) == TYPE_ARRAY:
					var p: Array = c.position2d
					if typeof(from) == TYPE_ARRAY and from.size() == 2 and not _same([n.position.x, n.position.y], from):
						conflicts.append(path)
						continue
					ur.add_do_property(n, "position", Vector2(float(p[0]), float(p[1])))
					ur.add_undo_property(n, "position", n.position)
					if c.has("rotation2d"):
						ur.add_do_property(n, "rotation", float(c.rotation2d))
						ur.add_undo_property(n, "rotation", n.rotation)
					if typeof(c.get("scale2d")) == TYPE_ARRAY:
						ur.add_do_property(n, "scale", Vector2(float(c.scale2d[0]), float(c.scale2d[1])))
						ur.add_undo_property(n, "scale", n.scale)
					written += 1
				else:
					missing.append(path)
			ur.commit_action()
			return {"written": written, "missing": missing, "conflicts": conflicts, "inEditor": true}
		_:
			return {"error": "Unknown command " + cmd}

func _list(dir: String, out: Array, depth: int) -> void:
	if depth > 8 or out.size() > 2000:
		return
	for f in DirAccess.get_files_at(dir):
		if f.get_extension() in ["gd", "cs", "tscn", "tres", "gdshader", "cfg", "json"]:
			out.append(dir.path_join(f))
	for d in DirAccess.get_directories_at(dir):
		if d.begins_with(".") or d == "addons" and dir == "res://":
			continue
		_list(dir.path_join(d), out, depth + 1)

## A Transform3D as the .tscn writes it: the basis by rows, then the origin.
func _flat3(t: Transform3D) -> Array:
	var b := t.basis
	return [b.x.x, b.y.x, b.z.x, b.x.y, b.y.y, b.z.y, b.x.z, b.y.z, b.z.z, t.origin.x, t.origin.y, t.origin.z]

## Back from those 12 numbers (rows of the basis, then the origin).
func _transform3(basis: Array, origin: Array) -> Transform3D:
	if basis.size() != 9 or origin.size() != 3:
		return Transform3D.IDENTITY
	var x := Vector3(float(basis[0]), float(basis[3]), float(basis[6]))
	var y := Vector3(float(basis[1]), float(basis[4]), float(basis[7]))
	var z := Vector3(float(basis[2]), float(basis[5]), float(basis[8]))
	return Transform3D(Basis(x, y, z), Vector3(float(origin[0]), float(origin[1]), float(origin[2])))

func _same(a: Array, b: Array) -> bool:
	if a.size() != b.size():
		return false
	for i in a.size():
		if absf(float(a[i]) - float(b[i])) > 0.001:
			return false
	return true
