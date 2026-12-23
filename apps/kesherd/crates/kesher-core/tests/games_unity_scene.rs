//! The Unity scene reader: the scenes and expectations of `packages/core/src/unity-scene.test.ts`, plus the view,
//! the world places and hostile input.

use kesher_core::games::unity_scene::{read_unity_scene, scene_view, world_places, Builtin, CanvasMode, UnityLook, UnityObject, ViewKind};

const SCENE: &str = "%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1 &100
GameObject:
  m_ObjectHideFlags: 0
  m_PrefabInstance: {fileID: 0}
  m_Component:
  - component: {fileID: 101}
  m_Name: Crate
--- !u!4 &101
Transform:
  m_GameObject: {fileID: 100}
  m_LocalRotation: {x: 0, y: 0.70710677, z: 0, w: 0.70710677}
  m_LocalPosition: {x: 2, y: 0, z: -1.5}
  m_LocalScale: {x: 1, y: 1, z: 1}
  m_Father: {fileID: 0}
--- !u!1 &200
GameObject:
  m_PrefabInstance: {fileID: 900}
  m_Name: Door
--- !u!4 &201 stripped
Transform:
  m_GameObject: {fileID: 200}
  m_LocalPosition: {x: 0, y: 1, z: 0}
  m_Father: {fileID: 101}
";

const MORE: &str = "%YAML 1.1
--- !u!1 &100
GameObject:
  m_Component:
  - component: {fileID: 101}
  - component: {fileID: 102}
  - component: {fileID: 103}
  - component: {fileID: 104}
  m_Name: Crate
--- !u!4 &101
Transform:
  m_GameObject: {fileID: 100}
  m_LocalRotation: {x: 0, y: 0.70710677, z: 0, w: 0.70710677}
  m_LocalPosition: {x: 2, y: 0, z: -1.5}
  m_LocalScale: {x: 1, y: 1, z: 1}
  m_Father: {fileID: 0}
--- !u!65 &103
BoxCollider:
  m_GameObject: {fileID: 100}
--- !u!114 &104
MonoBehaviour:
  m_GameObject: {fileID: 100}
  m_Script: {fileID: 11500000, guid: abcdefabcdefabcdefabcdefabcdefab, type: 3}
--- !u!33 &102
MeshFilter:
  m_GameObject: {fileID: 100}
  m_Mesh: {fileID: 10202, guid: 0000000000000000e000000000000000, type: 0}
--- !u!1001 &900
PrefabInstance:
  m_Modification:
    m_TransformParent: {fileID: 101}
    m_Modifications:
    - target: {fileID: -8679921383154817045, guid: 0123456789abcdef0123456789abcdef, type: 3}
      propertyPath: m_LocalPosition.x
      value: 4
      objectReference: {fileID: 0}
    - target: {fileID: -8679921383154817045, guid: 0123456789abcdef0123456789abcdef, type: 3}
      propertyPath: m_LocalRotation.w
      value: 1
      objectReference: {fileID: 0}
    - target: {fileID: 919132149155446097, guid: 0123456789abcdef0123456789abcdef, type: 3}
      propertyPath: m_Name
      value: Chair
      objectReference: {fileID: 0}
  m_SourcePrefab: {fileID: 100100000, guid: 0123456789abcdef0123456789abcdef, type: 3}
--- !u!4 &950 stripped
Transform:
  m_CorrespondingSourceObject: {fileID: -8679921383154817045, guid: 0123456789abcdef0123456789abcdef, type: 3}
  m_PrefabInstance: {fileID: 900}
--- !u!1 &300
GameObject:
  m_Name: Cushion
--- !u!4 &301
Transform:
  m_GameObject: {fileID: 300}
  m_LocalPosition: {x: 0, y: 0.5, z: 0}
  m_Father: {fileID: 950}
";

fn by_name<'a>(o: &'a [UnityObject], name: &str) -> &'a UnityObject {
    o.iter().find(|x| x.name == name).unwrap_or_else(|| panic!("no object {name}"))
}

#[test]
fn a_unity_scenes_objects_names_parents_local_position_rotation_scale() {
    let o = read_unity_scene(SCENE).unwrap();
    let rows: Vec<(&str, &str, &str)> = o.iter().map(|x| (x.id.as_str(), x.name.as_str(), x.parent.as_str())).collect();
    assert_eq!(rows, vec![("101", "Crate", "0")]);
    assert_eq!(o[0].position, [2.0, 0.0, -1.5]);
    assert_eq!(o[0].rotation, [0.0, 0.70710677, 0.0, 0.70710677]);
    let err = read_unity_scene("binary").unwrap_err();
    assert!(err.to_string().contains("Force Text"));
}

#[test]
fn looks_builtin_meshes_placed_models_with_their_overridden_place_and_what_hangs_under_them() {
    let o = read_unity_scene(MORE).unwrap();
    let crate_ = by_name(&o, "Crate");
    assert_eq!(crate_.look, Some(UnityLook::Builtin(Builtin::Cube)));
    assert_eq!(crate_.components, ["MeshFilter", "BoxCollider", "script:abcdefabcdefabcdefabcdefabcdefab"]);
    let chair = by_name(&o, "Chair");
    assert_eq!(chair.id, "-8679921383154817045:900");
    assert_eq!(chair.parent, "101");
    assert_eq!(chair.position, [4.0, 0.0, 0.0]);
    assert!(chair.prefab);
    assert_eq!(chair.look, Some(UnityLook::Guid("0123456789abcdef0123456789abcdef".into())));
    assert_eq!(by_name(&o, "Cushion").parent, chair.id);
}

#[test]
fn the_view_and_the_world_places() {
    let o = read_unity_scene(MORE).unwrap();
    let v = scene_view(&o);
    assert_eq!(v.view, ViewKind::ThreeD);
    assert!(v.bounds.is_some());
    let w = world_places(&o);
    let crate_ = &w["101"];
    assert_eq!(crate_.position, [2.0, 0.0, -1.5]);
    // What `worldPlaces` in the TypeScript answers for this scene (not exactly 90: the file has 8 digits).
    assert!((crate_.yaw - 89.999_998_187_142_32).abs() < 1e-9, "{}", crate_.yaw);
    // The cushion hangs under the chair, which hangs under the crate: parents apply.
    let cushion = &w[&by_name(&o, "Cushion").id];
    assert!((cushion.position[1] - 0.5).abs() < 1e-9);
}

const UI: &str = "%YAML 1.1
--- !u!1 &10
GameObject:
  m_Component:
  - component: {fileID: 11}
  - component: {fileID: 12}
  m_Name: Canvas
--- !u!224 &11
RectTransform:
  m_GameObject: {fileID: 10}
  m_Children:
  - {fileID: 21}
  m_Father: {fileID: 0}
  m_SizeDelta: {x: 0, y: 0}
--- !u!223 &12
Canvas:
  m_GameObject: {fileID: 10}
  m_RenderMode: 0
--- !u!1 &20
GameObject:
  m_Component:
  - component: {fileID: 21}
  - component: {fileID: 22}
  m_Name: Label
--- !u!224 &21
RectTransform:
  m_GameObject: {fileID: 20}
  m_Father: {fileID: 11}
  m_AnchoredPosition: {x: 5, y: 7}
  m_SizeDelta: {x: 200, y: 50}
--- !u!114 &22
MonoBehaviour:
  m_GameObject: {fileID: 20}
  m_Enabled: 1
  m_text: \"Hi <b>there</b>\"
  m_fontSize: 24
";

#[test]
fn a_ui_canvas_is_laid_out_and_its_text_read() {
    let o = read_unity_scene(UI).unwrap();
    let canvas = by_name(&o, "Canvas");
    let ui = canvas.ui.as_ref().unwrap();
    assert_eq!(ui.canvas, Some(CanvasMode::Screen));
    assert_eq!(ui.size, [1920.0, 1080.0]);
    let label = by_name(&o, "Label");
    let lu = label.ui.as_ref().unwrap();
    assert_eq!(lu.size, [200.0, 50.0]);
    assert_eq!(lu.pos_text(), "Hi there");
    assert_eq!(lu.text.as_ref().unwrap().size, 24.0);
    assert_eq!(label.position[0], 5.0);
    assert_eq!(scene_view(&o).view, ViewKind::TwoD);
}

trait PosText {
    fn pos_text(&self) -> String;
}

impl PosText for kesher_core::games::unity_scene::UnityUi {
    fn pos_text(&self) -> String {
        self.text.as_ref().map(|t| t.value.clone()).unwrap_or_default()
    }
}

#[test]
fn a_deep_hierarchy_does_not_panic_or_recurse() {
    let mut s = String::from("%YAML 1.1\n");
    for i in 10..5010 {
        s.push_str(&format!("--- !u!224 &{i}\nRectTransform:\n  m_Father: {{fileID: {}}}\n  m_Children:\n  - {{fileID: {}}}\n", i - 1, i + 1));
    }
    let o = read_unity_scene(&s).unwrap();
    assert_eq!(o.len(), 5000);
    let _ = scene_view(&o);
    assert_eq!(world_places(&o).len(), o.len());
}

#[test]
fn damaged_documents_and_cyclic_parents_return_errors() {
    for t in [
        "%YAML\n# --- !u!4 &1\n",
        "%YAML\n--- !u!",
        "%YAML\n--- !u!4 &\n",
        "%YAML\n--- !u!4 &-\nTransform:\n",
        "%YAML\n--- !u!4 &1garbage\nTransform:\n",
        "%YAML\n--- !u!4 &1\nmissing root mapping\n",
        "%YAML\n--- !u!4 &1\nTransform:\n--- !u!4 &2\n",
        "%YAML\n--- !u!4 &1\nTransform:\n--- !u!4 &1\nTransform:\n",
        "%YAML\n--- !u!4 &1\nTransform:\n  m_Father: {fileID: 1}\n",
        "%YAML\n--- !u!4 &1\nTransform:\n  m_Father: {fileID: 2}\n--- !u!4 &2\nTransform:\n  m_Father: {fileID: 1}\n",
    ] {
        assert!(read_unity_scene(t).is_err(), "{t:?}");
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Golden: what tools/identity/fixtures/unity-scene.ts wrote from the TypeScript (placed prefabs expanded).
// ---------------------------------------------------------------------------------------------------------------

use std::collections::HashMap;

use kesher_core::games::unity_prefabs::prefab_sources;
use kesher_core::games::unity_scene::{read_unity_scene_with, HAlign, ReadOnly, SpriteRect, VAlign};
use kesher_core::json::Value;

fn obj(members: Vec<(&str, Option<Value>)>) -> Value {
    Value::Obj(members.into_iter().filter_map(|(k, v)| v.map(|v| (k.to_string(), v))).collect())
}

fn nums(v: &[f64]) -> Value {
    Value::Arr(v.iter().map(|&x| Value::number(x)).collect())
}

fn yes(b: bool) -> Option<Value> {
    b.then_some(Value::Bool(true))
}

fn rect_members(r: &SpriteRect) -> Value {
    obj(vec![("rect", r.rect.map(|x| nums(&x))), ("pivot", r.pivot.map(|x| nums(&x))), ("ppu", r.ppu.map(Value::number))])
}

/// The object with the TypeScript's member names. Tilemaps and SpriteShapes are not in these scenes.
fn object_value(o: &UnityObject) -> Value {
    assert!(o.tilemap.is_none() && o.shape.is_none() && o.model.is_none());
    let look = o.look.as_ref().map(|l| match l {
        UnityLook::Builtin(b) => obj(vec![("builtin", Some(Value::text(format!("{b:?}").to_lowercase())))]),
        UnityLook::Guid(g) => obj(vec![("guid", Some(Value::text(g)))]),
    });
    let ui = o.ui.as_ref().map(|u| {
        let text = u.text.as_ref().map(|t| {
            let align = match t.align {
                HAlign::Left => "left",
                HAlign::Center => "center",
                HAlign::Right => "right",
            };
            let valign = match t.valign {
                VAlign::Top => "top",
                VAlign::Middle => "middle",
                VAlign::Bottom => "bottom",
            };
            obj(vec![
                ("value", Some(Value::text(&t.value))),
                ("size", Some(Value::number(t.size))),
                ("color", Some(nums(&t.color))),
                ("align", Some(Value::text(align))),
                ("valign", Some(Value::text(valign))),
                ("auto", yes(t.auto)),
                ("min", t.min.map(Value::number)),
                ("max", t.max.map(Value::number)),
                ("noWrap", yes(t.no_wrap)),
            ])
        });
        obj(vec![
            ("size", Some(nums(&u.size))),
            ("pivot", Some(nums(&u.pivot))),
            ("order", Some(Value::number(u.order as f64))),
            ("canvas", u.canvas.map(|c| Value::text(if c == CanvasMode::Screen { "screen" } else { "world" }))),
            ("color", u.color.map(|c| nums(&c))),
            ("image", u.image.as_ref().map(Value::text)),
            ("text", text),
        ])
    });
    let sprite_info = o.sprite_info.as_ref().map(|s| {
        let mut members = vec![("fileID", Some(Value::text(&s.file_id))), ("color", Some(nums(&s.color))), ("flip", Some(Value::Arr(s.flip.iter().map(|&b| Value::Bool(b)).collect()))), ("sort", Some(nums(&s.sort))), ("size", s.size.map(|x| nums(&x)))];
        if let Value::Obj(rect) = rect_members(&s.rect) {
            assert!(rect.is_empty(), "the reader does not fill the sprite's rect");
        }
        members.retain(|(_, v)| v.is_some());
        obj(members)
    });
    let read_only = o.read_only.map(|r| {
        Value::text(match r {
            ReadOnly::Ui => "ui",
            ReadOnly::Prefab => "prefab",
            ReadOnly::Tilemap => "tilemap",
        })
    });
    obj(vec![
        ("id", Some(Value::text(&o.id))),
        ("name", Some(Value::text(&o.name))),
        ("parent", Some(Value::text(&o.parent))),
        ("position", Some(nums(&o.position))),
        ("rotation", Some(nums(&o.rotation))),
        ("scale", Some(nums(&o.scale))),
        ("prefab", yes(o.prefab)),
        ("look", look),
        ("components", (!o.components.is_empty()).then(|| Value::Arr(o.components.iter().map(Value::text).collect()))),
        ("sprite", o.sprite.as_ref().map(Value::text)),
        ("spriteInfo", sprite_info),
        ("active", (!o.active).then_some(Value::Bool(false))),
        ("readOnly", read_only),
        ("ui", ui),
    ])
}

/// Member order is not compared.
fn sorted(v: &Value) -> Value {
    match v {
        Value::Obj(m) => {
            let mut m: Vec<(String, Value)> = m.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
            m.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(m)
        }
        Value::Arr(a) => Value::Arr(a.iter().map(sorted).collect()),
        other => other.clone(),
    }
}

#[test]
fn golden_scenes_with_expanded_prefabs_match_the_typescript() {
    let mut wrong = Vec::new();
    for line in include_str!("fixtures/games-unity-scene.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let text = |k: &str| case.get(k).and_then(Value::as_str).unwrap_or_default();
        if text("fn") == "sources" {
            assert_eq!(&Value::Arr(prefab_sources(text("text")).into_iter().map(Value::text).collect()), case.get("out").unwrap());
            continue;
        }
        let Some(Value::Obj(files)) = case.get("prefabs") else { panic!("prefabs") };
        let prefabs: HashMap<String, String> = files.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect();
        let objects = read_unity_scene_with(text("text"), &prefabs).unwrap();
        let have = Value::Arr(objects.iter().map(object_value).collect());
        let want = case.get("objects").unwrap();
        if sorted(&have) != sorted(want) {
            wrong.push(format!("{}\n  rust {}\n  ts   {}", text("name"), have.write(), want.write()));
        }
        let world = world_places(&objects);
        let Some(Value::Obj(places)) = case.get("world") else { panic!("world") };
        assert_eq!(world.len(), places.len(), "{}", text("name"));
        for (id, p) in places {
            let w = &world[id];
            let have = obj(vec![("position", Some(nums(&w.position))), ("yaw", Some(Value::number(w.yaw))), ("scale", Some(nums(&w.scale)))]);
            assert_eq!(sorted(&have), sorted(p), "{} {id}", text("name"));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}
