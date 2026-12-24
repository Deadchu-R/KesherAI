//! Additional JSON request cases with expected outputs from TypeScript's `applyBpOps`.

use kesher_core::games::bp_ops::apply_bp_ops;
use kesher_core::json::Value;

fn json(input: &str) -> Value {
    Value::parse(input).expect("valid test JSON")
}

fn apply(doc: &Value, ops: &str) -> (Value, Value) {
    let Value::Arr(ops) = json(ops) else { panic!("expected an operation array") };
    let (doc, results) = apply_bp_ops(doc, "EventGraph", &ops, &json("{}"));
    (doc, Value::Arr(results))
}

#[test]
fn errors_preserve_the_graph() {
    let doc = json(r#"{
        "name":"BP_Edges","variables":[],"graphs":[{"name":"EventGraph","kind":"event","nodes":[
            {"id":"values","title":"values","class":"K2Node_CallFunction","x":0,"y":0,"pins":[
                {"name":"items","dir":"in","type":"int[]","label":"Items"},
                {"name":"count","dir":"in","type":"int64"},
                {"name":"ratio","dir":"in","type":"double"},
                {"name":"flag","dir":"in","type":"bool"},
                {"name":"execute","dir":"in","type":"exec"},
                {"name":"then","dir":"out","type":"exec"}
            ]}
        ]}]
    }"#);
    let (output, results) = apply(&doc, r#"[
        {"op":"add","type":"missing"},
        {"op":"set","node":"values","pin":"items","value":"bad"},
        {"op":"set","node":"values","pin":"count","value":"bad"},
        {"op":"set","node":"values","pin":"ratio","value":"bad"},
        {"op":"set","node":"values","pin":"flag","value":"bad"},
        {"op":"set","node":"values","pin":"execute","value":"bad"},
        {"op":"connect","from":{"node":"values","pin":"then"},"to":{"node":"values","pin":"execute"}},
        {"op":"connect","from":{},"to":{"node":null}}
    ]"#);
    assert_eq!(output, doc);
    assert_eq!(results, json(r#"[
        {"op":"add","ok":false,"error":"Unknown node type missing"},
        {"op":"set","ok":false,"error":"Items: A list has no value to type: wire one in"},
        {"op":"set","ok":false,"error":"count: Type a whole number"},
        {"op":"set","ok":false,"error":"ratio: Type a number"},
        {"op":"set","ok":false,"error":"flag: Type true or false"},
        {"op":"set","ok":false,"error":"execute: An execution pin has no value"},
        {"op":"connect","ok":false,"error":"A node does not connect to itself"},
        {"op":"connect","ok":false,"error":"Pin not found: undefined.undefined → null.undefined"}
    ]"#));
}

fn array<'a>(value: &'a Value, member: &str) -> &'a [Value] {
    let Some(Value::Arr(items)) = value.get(member) else { panic!("expected array {member}") };
    items
}

fn nodes(doc: &Value) -> &[Value] {
    array(&array(doc, "graphs")[0], "nodes")
}

#[test]
fn pin_compatibility_matches_typescript() {
    let parents = json(r#"{"BP_Enemy":"Character"}"#);
    for (from, to, ok, why) in [
        ("exec", "int", false, "Exec ≠ value"),
        ("exec", "exec", true, ""),
        ("wildcard[]", "int", false, "A list into a single value"),
        ("int", "wildcard[]", false, "A single value into a list"),
        ("wildcard[]", "wildcard", true, ""),
        ("int[]", "int", false, "int[] ≠ int"),
        ("int", "int", true, ""),
        ("int", "real", true, "int → real"),
        ("byte:EMode", "byte:EState", false, "EMode ≠ EState"),
        ("enum:EMode", "enum:EState", false, "EMode ≠ EState"),
        ("enum", "enum:EState", true, ""),
        ("struct:Vector", "string", true, "Vector → string"),
        ("bool", "string", true, "bool → string"),
        ("string", "name", true, "string → name"),
        ("string", "text", true, "string → text"),
        ("name", "text", true, "name → text"),
        ("text", "name", false, "text ≠ name"),
        ("struct", "struct:Vector", true, ""),
        ("struct:Vector", "struct:Rotator", false, "Vector ≠ Rotator"),
        ("interface:IX", "interface:IY", true, ""),
        ("softobject:Pawn", "interface:IX", true, "checked by Unreal"),
        ("object", "softobject:Pawn", true, "object → softobject"),
        ("object:Pawn", "softobject:Actor", true, "object → softobject"),
        ("class:Pawn", "class:Actor", true, ""),
        ("object:/Script/Engine.Actor", "object:Pawn", false, "Actor is not a Pawn"),
        ("object:Unknown", "object:Pawn", true, "checked by Unreal"),
        ("object:Unknown", "softobject:Pawn", true, "object → softobject"),
        ("object:BP_Enemy_C", "object:Pawn", true, ""),
        ("name", "Name", true, ""),
        ("custom", "custom:Detail", true, ""),
        ("custom:A", "custom:B", false, "custom:A ≠ custom:B"),
    ] {
        assert_eq!(kesher_core::games::bp_ops::pins_fit(from, to, &parents), (ok, why.to_string()), "{from} to {to}");
    }
}

#[test]
fn connecting_wildcards_and_replacing_wires() {
    let doc = json(r#"{"variables":[],"graphs":[{"name":"EventGraph","kind":"event","nodes":[
        {"id":"source","pins":[{"name":"Items","dir":"out","type":"int[]"},{"name":"Number","dir":"out","type":"int"},{"name":"Fire","dir":"out","type":"exec"}]},
        {"id":"loop","pins":[{"name":"Array","dir":"in","type":"wildcard[]","label":"Input Array","default":"unused"},{"name":"Element","dir":"out","type":"wildcard"},{"name":"Other","dir":"out","type":"wildcard[]"}]},
        {"id":"left","pins":[{"name":"Value","dir":"in","type":"real","default":"42"},{"name":"Run","dir":"in","type":"exec","default":"unused"}]},
        {"id":"right","pins":[{"name":"Value","dir":"in","type":"int"},{"name":"Run","dir":"in","type":"exec"}]},
        {"id":"generic","pins":[{"name":"Any","dir":"out","type":"wildcard"},{"name":"Other","dir":"in","type":"wildcard[]"}]}
    ]}]}"#);
    let (output, results) = apply(&doc, r#"[
        {"op":"connect","from":{"node":"source","pin":"Items"},"to":{"node":"loop","pin":"input ARRAY"}},
        {"op":"connect","from":{"node":"loop","pin":"Element"},"to":{"node":"left","pin":"Value"}},
        {"op":"connect","from":{"node":"source","pin":"Number"},"to":{"node":"left","pin":"Value"}},
        {"op":"connect","from":{"node":"source","pin":"Number"},"to":{"node":"right","pin":"Value"}},
        {"op":"connect","from":{"node":"source","pin":"exec"},"to":{"node":"left","pin":"execute"}},
        {"op":"connect","from":{"node":"source","pin":"out"},"to":{"node":"right","pin":"in"}},
        {"op":"connect","from":{"node":"generic","pin":"Any"},"to":{"node":"right","pin":"Value"}},
        {"op":"connect","from":{"node":"source","pin":"Fire"},"to":{"node":"right","pin":"Value"}},
        {"op":"disconnect","node":"source","pin":"Number","link":"right:Value"},
        {"op":"disconnect","node":"source","pin":"Number","link":"left:Value"}
    ]"#);
    assert_eq!(results, json(r#"[
        {"op":"connect","ok":true},{"op":"connect","ok":true},{"op":"connect","ok":true},
        {"op":"connect","ok":true},{"op":"connect","ok":true},{"op":"connect","ok":true},
        {"op":"connect","ok":true},
        {"op":"connect","ok":false,"error":"These pins cannot be connected: Fire → Value (Exec ≠ value)"},
        {"op":"disconnect","ok":false,"error":"That wire was not found"},{"op":"disconnect","ok":true}
    ]"#));
    let pins: Vec<_> = nodes(&output).iter().map(|node| node.get("pins").unwrap().clone()).collect();
    assert_eq!(Value::Arr(pins), json(r#"[
        [{"name":"Items","dir":"out","type":"int[]","links":["loop:Array"]},{"name":"Number","dir":"out","type":"int"},{"name":"Fire","dir":"out","type":"exec","links":["right:Run"]}],
        [{"name":"Array","dir":"in","type":"int[]","label":"Input Array","links":["source:Items"]},{"name":"Element","dir":"out","type":"int"},{"name":"Other","dir":"out","type":"int[]"}],
        [{"name":"Value","dir":"in","type":"real"},{"name":"Run","dir":"in","type":"exec"}],
        [{"name":"Value","dir":"in","type":"int","links":["generic:Any"]},{"name":"Run","dir":"in","type":"exec","links":["source:Fire"]}],
        [{"name":"Any","dir":"out","type":"int","links":["right:Value"]},{"name":"Other","dir":"in","type":"int[]"}]
    ]"#));
}

#[test]
fn disconnect_preserves_other_wires_as_stored() {
    let doc = json(r#"{"variables":[],"graphs":[{"name":"EventGraph","kind":"event","nodes":[
        {"id":"source","pins":[{"name":"V","dir":"out","type":"int","links":["a:V","a:V","b:V","wire"]}]},
        {"id":"a","pins":[{"name":"V","dir":"in","type":"int","links":["source:V"]}]},
        {"id":"b","pins":[{"name":"V","dir":"in","type":"int","links":["source:V"]}]},
        {"id":"wir","pins":[{"name":"wire","dir":"in","type":"int","links":["source:V"]}]}
    ]}]}"#);
    let (output, results) = apply(&doc, r#"[
        {"op":"disconnect","node":"source","pin":"V","link":"b:V"},
        {"op":"disconnect","node":"source","pin":"V","link":"wire"}
    ]"#);
    assert_eq!(results, json(r#"[{"op":"disconnect","ok":true},{"op":"disconnect","ok":true}]"#));
    let pins: Vec<_> = nodes(&output).iter().map(|node| array(node, "pins")[0].clone()).collect();
    assert_eq!(Value::Arr(pins), json(r#"[
        {"name":"V","dir":"out","type":"int","links":["a:V","a:V"]},
        {"name":"V","dir":"in","type":"int","links":["source:V"]},
        {"name":"V","dir":"in","type":"int"},
        {"name":"wire","dir":"in","type":"int"}
    ]"#));
}

#[test]
fn wildcard_pairs_and_exec_fan_in() {
    let doc = json(r#"{"variables":[],"graphs":[{"name":"EventGraph","kind":"event","nodes":[
        {"id":"one","pins":[{"name":"data","dir":"out","type":"wildcard[]"},{"name":"Go","dir":"out","type":"exec"}]},
        {"id":"two","pins":[{"name":"data","dir":"in","type":"wildcard"},{"name":"Go","dir":"out","type":"exec"}]},
        {"id":"dest","pins":[{"name":"Run","dir":"in","type":"exec"}]}
    ]}]}"#);
    let (output, results) = apply(&doc, r#"[
        {"op":"connect","from":{"node":"one","pin":"data"},"to":{"node":"two","pin":"data"}},
        {"op":"connect","from":{"node":"one","pin":"Go"},"to":{"node":"dest","pin":"Run"}},
        {"op":"connect","from":{"node":"two","pin":"Go"},"to":{"node":"dest","pin":"Run"}},
        {"op":"connect","from":{"node":"two","pin":"Go"},"to":{"node":"dest","pin":"Run"}}
    ]"#);
    assert_eq!(results, json(r#"[
        {"op":"connect","ok":true},{"op":"connect","ok":true},{"op":"connect","ok":true},{"op":"connect","ok":true}
    ]"#));
    let pins: Vec<_> = nodes(&output).iter().map(|node| node.get("pins").unwrap().clone()).collect();
    assert_eq!(Value::Arr(pins), json(r#"[
        [{"name":"data","dir":"out","type":"wildcard[]","links":["two:data"]},{"name":"Go","dir":"out","type":"exec","links":["dest:Run"]}],
        [{"name":"data","dir":"in","type":"wildcard","links":["one:data"]},{"name":"Go","dir":"out","type":"exec","links":["dest:Run"]}],
        [{"name":"Run","dir":"in","type":"exec","links":["one:Go","two:Go"]}]
    ]"#));
}

#[test]
fn duplicate_timeline_and_latent_collapse_are_rejected() {
    let doc = json(r#"{"variables":[],"graphs":[{"name":"EventGraph","kind":"event","nodes":[{"id":"new-2","pins":[]}]}]}"#);
    let (output, results) = apply(&doc, r#"[
        {"op":"add","type":"timeline","id":"new-2","ref":"track"},
        {"op":"add","type":"timeline"},
        {"op":"collapse","nodes":["track"],"name":"Track"},
        {"op":"add","type":"call","function":"KismetSystemLibrary:Delay","id":"delay"},
        {"op":"collapse","nodes":["delay"],"name":"Latent"}
    ]"#);
    assert_eq!(results, json(r#"[
        {"op":"add","ok":true,"node":"new-3"},
        {"op":"add","ok":false,"error":"A timeline named Timeline already exists"},
        {"op":"collapse","ok":false,"error":"These nodes cannot go into a function (an event, the function's entry, or a latent node like Delay is among them)"},
        {"op":"add","ok":true,"node":"delay"},
        {"op":"collapse","ok":false,"error":"These nodes cannot go into a function (an event, the function's entry, or a latent node like Delay is among them)"}
    ]"#));
    assert_eq!(array(&output, "graphs").len(), 1);
    assert_eq!(nodes(&output).len(), 3);
}

#[test]
fn collapse_guards_and_cross_graph_adds() {
    let doc = json(r#"{"variables":[],"graphs":[
        {"name":"EventGraph","kind":"event","nodes":[
            {"id":"n0","class":"K2Node_Event","pins":[]},
            {"id":"n1","class":"K2Node_FunctionEntry","pins":[]},
            {"id":"n2","class":"K2Node_FunctionResult","pins":[]},
            {"id":"n3","class":"K2Node_Tunnel","pins":[]},
            {"id":"n4","class":"K2Node_Timeline","pins":[]}
        ]},
        {"name":"Other","kind":"event","nodes":[
            {"id":"ev","title":"Event BeginPlay","class":"K2Node_Event","pins":[{"name":"then","dir":"out","type":"exec"}]},
            {"id":"track","title":"Track","class":"K2Node_Timeline","pins":[]}
        ]}
    ]}"#);
    let (output, results) = apply(&doc, r#"[
        {"op":"collapse","name":"Blocked","nodes":["n0"]},
        {"op":"collapse","name":"Blocked","nodes":["n1"]},
        {"op":"collapse","name":"Blocked","nodes":["n2"]},
        {"op":"collapse","name":"Blocked","nodes":["n3"]},
        {"op":"collapse","name":"Blocked","nodes":["n4"]},
        {"op":"add","type":"event","event":"ReceiveBeginPlay","ref":"existing"},
        {"op":"move","node":"existing","x":7},
        {"op":"add","type":"timeline","name":"Track"}
    ]"#);
    assert_eq!(output, doc);
    let Value::Arr(results) = results else { panic!("expected results") };
    let blocked = json(r#"{"op":"collapse","ok":false,"error":"These nodes cannot go into a function (an event, the function's entry, or a latent node like Delay is among them)"}"#);
    assert_eq!(&results[..5], &[blocked.clone(), blocked.clone(), blocked.clone(), blocked.clone(), blocked]);
    assert_eq!(&results[5..], &[
        json(r#"{"op":"add","ok":true,"node":"ev"}"#),
        json(r#"{"op":"move","ok":false,"error":"Node not found"}"#),
        json(r#"{"op":"add","ok":false,"error":"A timeline named Track already exists"}"#),
    ]);
}

#[test]
fn comment_and_coordinate_limits() {
    let doc = json(r#"{"variables":[],"graphs":[{"name":"EventGraph","kind":"event","nodes":[]}]}"#);
    let full = "x".repeat(298);
    let split = "x".repeat(299);
    let (output, results) = apply(&doc, &format!(r##"[
        {{"op":"add","type":"comment_box","id":"box","text":"{full}😀z","width":1,"height":9000,"color":"#abc"}}
    ]"##));
    assert_eq!(results, json(r#"[{"op":"add","ok":true,"node":"box"}]"#));
    assert_eq!(nodes(&output), &[json(&format!(r##"{{
        "id":"box","title":"{full}😀","comment":"{full}😀","class":"EdGraphNode_Comment",
        "x":0,"y":0,"width":64,"height":8000,"color":"#abc","pins":[]
    }}"##))]);

    let (output, results) = apply(&output, &format!(r#"[
        {{"op":"resize","node":"box","width":9000,"height":1}},
        {{"op":"comment","node":"box","text":"{split}😀"}},
        {{"op":"move","node":"box","x":"0.49999999999999994","y":"4503599627370497"}}
    ]"#));
    assert_eq!(results, json(r#"[{"op":"resize","ok":true},{"op":"comment","ok":true},{"op":"move","ok":true}]"#));
    // Compare after parsing the TypeScript JSON with kesherd's own surrogate handling.
    assert_eq!(nodes(&output), &[json(&format!(r##"{{
        "id":"box","title":"{split}\ud83d","comment":"{split}\ud83d","class":"EdGraphNode_Comment",
        "x":0,"y":4503599627370497,"width":8000,"height":64,"color":"#abc","pins":[]
    }}"##))]);
}

#[test]
fn numeric_and_boolean_defaults() {
    let doc = json(r#"{"variables":[],"graphs":[{"name":"EventGraph","kind":"event","nodes":[
        {"id":"n","pins":[{"name":"v","dir":"in","type":"real"},{"name":"i","dir":"in","type":"int"},{"name":"b","dir":"in","type":"bool"}]}
    ]}]}"#);
    let (output, results) = apply(&doc, r#"[
        {"op":"set","node":"n","pin":"v","value":"0x+1"},
        {"op":"set","node":"n","pin":"v","value":"0b1"},
        {"op":"set","node":"n","pin":"v","value":"0o7"},
        {"op":"set","node":"n","pin":"v","value":"Infinity"},
        {"op":"set","node":"n","pin":"v","value":"0x10000000000000000"},
        {"op":"set","node":"n","pin":"i","value":" -004 "},
        {"op":"set","node":"n","pin":"b","value":"TRUE"}
    ]"#);
    assert_eq!(results, json(r#"[
        {"op":"set","ok":false,"error":"v: Type a number"},
        {"op":"set","ok":true},{"op":"set","ok":true},
        {"op":"set","ok":false,"error":"v: Type a number"},
        {"op":"set","ok":true},{"op":"set","ok":true},{"op":"set","ok":true}
    ]"#));
    assert_eq!(array(&nodes(&output)[0], "pins"), &[
        json(r#"{"name":"v","dir":"in","type":"real","default":"0x10000000000000000"}"#),
        json(r#"{"name":"i","dir":"in","type":"int","default":" -004 "}"#),
        json(r#"{"name":"b","dir":"in","type":"bool","default":"true"}"#),
    ]);
}

#[test]
fn json_round_trip_and_numeric_coercion() {
    let doc = json(r#"{"name":"BP_Edges","variables":[],"graphs":[{"name":"EventGraph","kind":"event","nodes":[
        {"id":"n","pins":[{"name":"v","dir":"in","type":"real"}],"extra":{"z":1e1,"2":-0,"1":1.0}}
    ]}]}"#);
    let (output, results) = apply(&doc, r#"[{"op":"set","node":"n","pin":"v","value":1e1}]"#);
    assert_eq!(results, json(r#"[{"op":"set","ok":true}]"#));
    assert_eq!(nodes(&output), &[json(r#"{"id":"n","pins":[{"name":"v","dir":"in","type":"real","default":"10"}],"extra":{"1":1,"2":0,"z":10}}"#)]);
}

#[test]
fn numeric_coordinates_round_at_binary64_boundaries() {
    let doc = json(r#"{"variables":[],"graphs":[{"name":"EventGraph","kind":"event","nodes":[]}]}"#);
    let (output, _) = apply(&doc, r#"[
        {"op":"add","type":"comment_box","id":"box","x":"0x20000000000001","y":"0x20000000000003"}
    ]"#);
    assert_eq!(nodes(&output), &[json(r#"{"id":"box","title":"Comment","comment":"Comment","class":"EdGraphNode_Comment",
        "x":9007199254740992,"y":9007199254740996,"width":400,"height":200,"pins":[]}"#)]);
    let (output, _) = apply(&output, r#"[{"op":"move","node":"box","x":"-0.5000000000000001","y":"-0.49999999999999994"}]"#);
    assert_eq!(nodes(&output)[0].get("x"), Some(&json("-1")));
    assert_eq!(nodes(&output)[0].get("y"), Some(&json("0")));
    let (output, _) = apply(&output, &format!(r#"[{{"op":"move","node":"box","x":"0x{}","y":"0x{}"}}]"#, "f".repeat(256), "f".repeat(257)));
    assert_eq!(nodes(&output)[0].get("x"), Some(&Value::Null));
    assert_eq!(nodes(&output)[0].get("y"), Some(&Value::Null));
}

#[test]
fn palette_templates_match_typescript() {
    // The fixture generator captures the palette's classes and pins from bpNodeTemplate.
    let palette = json(include_str!("../src/games/bp_common.json"));
    let doc = json(r#"{"variables":[],"graphs":[{"name":"EventGraph","kind":"event","nodes":[]}]}"#);
    for template in array(&palette, "nodes") {
        let kind = template.get("type").and_then(Value::as_str).unwrap();
        let title = match kind {
            "comment_box" => continue, // Covered by comment_and_coordinate_limits.
            "custom_event" => "NewEvent",
            "timeline" => "Timeline",
            _ => template.get("title").and_then(Value::as_str).unwrap(),
        };
        let mut op = vec![("op".into(), Value::text("add")), ("type".into(), Value::text(kind)), ("name".into(), Value::text(title))];
        for member in ["function", "event", "macro"] {
            if let Some(value) = template.get(member) {
                op.push((member.into(), value.clone()));
            }
        }
        let (output, results) = apply(&doc, &Value::Arr(vec![Value::Obj(op)]).write());
        assert_eq!(results, json(r#"[{"op":"add","ok":true,"node":"new-1"}]"#), "{kind}: {title}");
        let added = &nodes(&output)[0];
        assert_eq!(added.get("title").and_then(Value::as_str), Some(title));
        for member in ["class", "pins", "function"] {
            assert_eq!(added.get(member), template.get(member), "{kind}: {title} ({member})");
        }
    }
}

#[test]
fn explicit_pins_default_cast_and_array_variables() {
    let doc = json(r#"{"variables":[{"name":"Direct","type":"int[]"},{"name":"Marked","type":"object:Pawn","ptype":"object:Pawn[]"}],
        "graphs":[{"name":"EventGraph","kind":"event","nodes":[]}]}"#);
    let (output, results) = apply(&doc, r#"[
        {"op":"add","type":"cast"},
        {"op":"add","type":"event","event":"ReceiveTick","pins":[]},
        {"op":"add","type":"macro","macro":"ForEachLoop","pins":[null,{"dir":"out"},{"name":"Out","dir":"out","type":null,"label":7,"default":null}]},
        {"op":"add","type":"get","variable":"Direct"},
        {"op":"add","type":"set","variable":"Marked"}
    ]"#);
    assert_eq!(results, json(r#"[
        {"op":"add","ok":true,"node":"new-1"},{"op":"add","ok":true,"node":"new-3"},
        {"op":"add","ok":true,"node":"new-5"},{"op":"add","ok":true,"node":"new-7"},{"op":"add","ok":true,"node":"new-9"}
    ]"#));
    let Value::Arr(expected) = json(r#"[
        {"id":"new-1","title":"Cast To Actor","class":"K2Node_DynamicCast","x":0,"y":0,"pins":[{"name":"execute","dir":"in","type":"exec"},{"name":"Object","dir":"in","type":"object:Object"},{"name":"then","dir":"out","type":"exec"},{"name":"CastFailed","dir":"out","type":"exec","label":"Cast Failed"},{"name":"AsActor","dir":"out","type":"object:Actor","label":"As Actor"}]},
        {"id":"new-3","title":"Event Tick","class":"K2Node_Event","x":0,"y":0,"pins":[]},
        {"id":"new-5","title":"For Each Loop","class":"K2Node_MacroInstance","x":0,"y":0,"pins":[{"name":"Out","dir":"out","type":"wildcard","label":"7","default":"null"}]},
        {"id":"new-7","title":"Direct","class":"K2Node_VariableGet","x":0,"y":0,"pins":[{"name":"Direct","dir":"out","type":"int[]"}],"variable":"Direct"},
        {"id":"new-9","title":"Set Marked","class":"K2Node_VariableSet","x":0,"y":0,"pins":[{"name":"execute","dir":"in","type":"exec"},{"name":"Marked","dir":"in","type":"object:Pawn[]"},{"name":"then","dir":"out","type":"exec"},{"name":"Output_Get","dir":"out","type":"object:Pawn[]"}],"variable":"Marked"}
    ]"#) else { panic!("expected nodes") };
    assert_eq!(nodes(&output), expected);
}

#[test]
fn collapse_rewrites_duplicate_parameter_names() {
    let doc = json(r#"{"variables":[],"graphs":[{"name":"EventGraph","kind":"event","nodes":[
        {"id":"src","class":"K2Node_CallFunction","x":0,"y":0,"pins":[{"name":"X","dir":"out","type":"int","links":["a:V","b:V"]}]},
        {"id":"a","class":"K2Node_CallFunction","x":-1,"y":2,"pins":[{"name":"V","dir":"in","type":"int","links":["src:X"]},{"name":"V","dir":"out","type":"int","links":["sink:A"]}]},
        {"id":"b","class":"K2Node_CallFunction","x":2,"y":-1,"pins":[{"name":"V","dir":"in","type":"int","links":["src:X"]},{"name":"V","dir":"out","type":"int","links":["sink:B"]}]},
        {"id":"sink","class":"K2Node_CallFunction","x":0,"y":0,"pins":[{"name":"A","dir":"in","type":"int","links":["a:V"]},{"name":"B","dir":"in","type":"int","links":["b:V"]}]}
    ]}]}"#);
    let (output, results) = apply(&doc, r#"[{"op":"collapse","name":"  UseBoth  ","nodes":["b","a"]}]"#);
    assert_eq!(results, json(r#"[{"op":"collapse","ok":true,"node":"new-7"}]"#));
    assert_eq!(output, json(r#"{"variables":[],"graphs":[
        {"name":"EventGraph","kind":"event","nodes":[
            {"id":"src","class":"K2Node_CallFunction","x":0,"y":0,"pins":[{"name":"X","dir":"out","type":"int","links":["new-7:V","new-7:V_2"]}]},
            {"id":"sink","class":"K2Node_CallFunction","x":0,"y":0,"pins":[{"name":"A","dir":"in","type":"int","links":["new-7:V"]},{"name":"B","dir":"in","type":"int","links":["new-7:V"]}]},
            {"id":"new-7","title":"Use Both","class":"K2Node_CallFunction","function":"UseBoth","x":1,"y":1,"pins":[{"name":"V","dir":"in","type":"int","links":["src:X","sink:A","sink:B"]},{"name":"V_2","dir":"in","type":"int","links":["src:X"]}]}
        ]},
        {"name":"UseBoth","kind":"function","nodes":[
            {"id":"new-5","title":"UseBoth","class":"K2Node_FunctionEntry","x":-301,"y":-1,"pins":[{"name":"V","dir":"out","type":"int","links":["a:V"]},{"name":"V_2","dir":"out","type":"int","links":["b:V"]}]},
            {"id":"a","class":"K2Node_CallFunction","x":-1,"y":2,"pins":[{"name":"V","dir":"in","type":"int","links":["new-5:V"]},{"name":"V","dir":"out","type":"int","links":["new-6:V"]}]},
            {"id":"b","class":"K2Node_CallFunction","x":2,"y":-1,"pins":[{"name":"V","dir":"in","type":"int","links":["new-5:V_2"]},{"name":"V","dir":"out","type":"int","links":["new-6:V_2"]}]},
            {"id":"new-6","title":"Return Node","class":"K2Node_FunctionResult","x":302,"y":-1,"pins":[{"name":"V","dir":"in","type":"int","links":["a:V"]},{"name":"V_2","dir":"in","type":"int","links":["b:V"]}]}
        ]}
    ]}"#));
}
