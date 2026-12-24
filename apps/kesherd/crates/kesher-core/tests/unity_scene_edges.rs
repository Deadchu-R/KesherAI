//! Edge cases for the Unity scene port, with expectations from `readUnityScene` and `sceneView`.

use std::collections::HashMap;

// Compile the private reader and its YAML helper here so the comparison can use raw scene text and prefab maps.
use kesher_core::api;
use api::Json;

#[allow(dead_code)]
#[path = "../src/unity/yaml.rs"]
mod yaml;
#[path = "../src/unity/scene.rs"]
mod scene;

const HIERARCHY: &str = r#"%YAML 1.1
--- !u!1 &10
GameObject:
  m_Name: "שלום: \"עולם\""
--- !u!4 &11
Transform:
  m_GameObject: {fileID: 10}
  m_LocalPosition: {x: 2, y: 0, z: 0}
  m_Father: {fileID: 900}
--- !u!1 &20
GameObject:
  m_Name: 'חדר ''אחד''
    קומה שנייה'
--- !u!4 &21
Transform:
  m_GameObject: {fileID: 20}
  m_LocalPosition: {x: 3, y: 0, z: 0}
  m_Father: {fileID: 31}
--- !u!1 &30
GameObject:
  m_Name: >-
    קומה
    שלישית
--- !u!4 &31
Transform:
  m_GameObject: {fileID: 30}
  m_LocalPosition: {x: 5, y: 0, z: 0}
  m_Father: {fileID: 21}
--- !u!33 &12
MeshFilter:
  m_GameObject: {fileID: 10}
  m_Mesh: {fileID: 10202, guid: 0000000000000000e000000000000000}
--- !u!33 &22
MeshFilter:
  m_GameObject: {fileID: 20}
  m_Mesh: {fileID: 10202, guid: 0000000000000000e000000000000000}
"#;

const GUID: &str = "11111111111111111111111111111111";
const PREFAB: &str = r#"%YAML 1.1
--- !u!1 &1
GameObject:
  m_Name: Source
--- !u!4 &2
Transform:
  m_GameObject: {fileID: 1}
  m_LocalPosition: {x: 0, y: 2, z: 0}
  m_Father: {fileID: 0}
--- !u!1 &3
GameObject:
  m_Name: Inner
--- !u!4 &4
Transform:
  m_GameObject: {fileID: 3}
  m_Father: {fileID: 2}
"#;

const INSTANCE: &str = r#"%YAML 1.1
--- !u!1001 &100
PrefabInstance:
  m_Modification:
    m_TransformParent: {fileID: 0}
    m_Modifications:
    - target: {fileID: 2, guid: 11111111111111111111111111111111}
      propertyPath: m_LocalPosition.x
      value: 7
    - target: {fileID: 2, guid: 11111111111111111111111111111111}
      propertyPath: m_LocalScale.y
      value: 2
    - target: {fileID: 1, guid: 11111111111111111111111111111111}
      propertyPath: m_Name
      value: "דלת:
        כניסה"
  m_SourcePrefab: {fileID: 100100000, guid: 11111111111111111111111111111111}
--- !u!4 &101 stripped
Transform:
  m_CorrespondingSourceObject: {fileID: 4, guid: 11111111111111111111111111111111}
  m_PrefabInstance: {fileID: 100}
--- !u!224 &102 stripped
RectTransform:
  m_PrefabInstance: {fileID: 999}
--- !u!1 &20
GameObject:
  m_Name: Child
--- !u!4 &21
Transform:
  m_GameObject: {fileID: 20}
  m_Father: {fileID: 101}
--- !u!1 &30
GameObject:
  m_Name: Detached
--- !u!4 &31
Transform:
  m_GameObject: {fileID: 30}
  m_Father: {fileID: 102}
"#;

const CUT: &str = r#"%YAML 1.1
--- !u!4 &10
Transform:
  m_GameObject: {fileID: 11}
--- !u!1 &11
GameObject:
  m_Name: "\u05e9\u05dc\u05d5\u05dd
    unfinished"#;

fn assert_scene(source: &str, prefabs: &HashMap<String, String>, expected: &str) {
    let objects = scene::read(source, prefabs).expect("Unity scene accepted by TypeScript");
    let mut result = vec![("objects".into(), Json::Arr(objects.iter().cloned().map(Json::Obj).collect()))];
    result.extend(scene::view(&objects));
    assert_eq!(Json::Obj(result), Json::parse(expected).expect("TypeScript result as JSON"));
}

#[test]
fn quoted_names_missing_parent_and_cycle() {
    assert_scene(HIERARCHY, &HashMap::new(), r#"{
      "objects":[
        {"id":"11","name":"שלום: \"עולם\"","parent":"900","position":[2,0,0],"rotation":[0,0,0,1],"scale":[1,1,1],"look":{"builtin":"cube"},"components":["MeshFilter"]},
        {"id":"21","name":"חדר 'אחד' קומה שנייה","parent":"31","position":[3,0,0],"rotation":[0,0,0,1],"scale":[1,1,1],"look":{"builtin":"cube"},"components":["MeshFilter"]},
        {"id":"31","name":"קומה שלישית","parent":"21","position":[5,0,0],"rotation":[0,0,0,1],"scale":[1,1,1]}
      ],
      "view":"3d","bounds":{"min":[1.5,-0.5,-0.5],"max":[2.5,0.5,0.5]}
    }"#);
}

#[test]
fn overrides_and_stripped_parents_of_unavailable_prefab() {
    assert_scene(INSTANCE, &HashMap::new(), r#"{
      "objects":[
        {"id":"21","name":"Child","parent":"2:100","position":[0,0,0],"rotation":[0,0,0,1],"scale":[1,1,1]},
        {"id":"31","name":"Detached","parent":"0","position":[0,0,0],"rotation":[0,0,0,1],"scale":[1,1,1]},
        {"id":"2:100","name":"דלת: כניסה","parent":"0","position":[7,0,0],"rotation":[0,0,0,1],"scale":[1,2,1],"prefab":true,"look":{"guid":"11111111111111111111111111111111"}}
      ],
      "view":"3d","bounds":{"min":[6.5,-0.5,-0.5],"max":[7.5,0.5,0.5]}
    }"#);
}

#[test]
fn overrides_and_stripped_parents_of_expanded_prefab() {
    let prefabs = HashMap::from([(GUID.to_string(), PREFAB.to_string())]);
    assert_scene(INSTANCE, &prefabs, r#"{
      "objects":[
        {"id":"21","name":"Child","parent":"100~4","position":[0,0,0],"rotation":[0,0,0,1],"scale":[1,1,1]},
        {"id":"31","name":"Detached","parent":"0","position":[0,0,0],"rotation":[0,0,0,1],"scale":[1,1,1]},
        {"id":"2:100","name":"דלת: כניסה","parent":"0","position":[7,2,0],"rotation":[0,0,0,1],"scale":[1,1,1],"prefab":true},
        {"id":"100~4","name":"Inner","parent":"2:100","position":[0,0,0],"rotation":[0,0,0,1],"scale":[1,1,1],"readOnly":"prefab"}
      ],
      "view":"3d","bounds":{"min":[6.5,1.5,-0.5],"max":[7.5,2.5,0.5]}
    }"#);
}

#[test]
fn fourth_axis_on_position_and_scale_overrides() {
    let source = r#"%YAML 1.1
--- !u!1001 &100
PrefabInstance:
  m_Modifications:
  - target: {fileID: 2}
    propertyPath: m_LocalPosition.w
    value: 7
  - target: {fileID: 2}
    propertyPath: m_LocalScale.w
    value: 0"#;
    assert_scene(source, &HashMap::new(), r#"{
      "objects":[{"id":"2:100","name":"Prefab 100","parent":"0","position":[0,0,0,7],"rotation":[0,0,0,1],"scale":[1,1,1,0],"prefab":true}],
      "view":"3d"
    }"#);
}

#[test]
fn truncated_scene_with_and_without_a_document_marker() {
    assert_scene(CUT, &HashMap::new(), r#"{
      "objects":[{"id":"10","name":"שלום unfinished","parent":"0","position":[0,0,0],"rotation":[0,0,0,1],"scale":[1,1,1]}],
      "view":"3d"
    }"#);
    // TypeScript throws its Force Text error when the file ends before the first document marker.
    assert!(scene::read("%YAML 1.1\n", &HashMap::new()).is_none());
}
