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
fn hostile_input_does_not_panic_or_recurse() {
    // Parents that loop, one that is its own parent, and a long chain.
    let mut s = String::from("%YAML 1.1\n--- !u!4 &1\nTransform:\n  m_Father: {fileID: 2}\n--- !u!4 &2\nTransform:\n  m_Father: {fileID: 1}\n--- !u!4 &3\nTransform:\n  m_Father: {fileID: 3}\n");
    for i in 10..5010 {
        s.push_str(&format!("--- !u!224 &{i}\nRectTransform:\n  m_Father: {{fileID: {}}}\n  m_Children:\n  - {{fileID: {}}}\n", i - 1, i + 1));
    }
    let o = read_unity_scene(&s).unwrap();
    assert_eq!(o.len(), 3 + 5000);
    let _ = scene_view(&o);
    assert_eq!(world_places(&o).len(), o.len());
    // Odd and truncated text.
    for t in ["%YAML\n--- !u!", "%YAML\n--- !u!4 &\n", "%YAML\n--- !u!4 &-\nTransform:\n  m_LocalPosition: {x: -, y: 1e}\n", "%YAML\n--- !u!1001 &5\nPrefabInstance:\n    m_Modifications:\n    - target: {fileID: 1}\n      propertyPath: m_LocalPosition.w\n      value: \"\\u12\\\n"] {
        let _ = read_unity_scene(t);
    }
}
