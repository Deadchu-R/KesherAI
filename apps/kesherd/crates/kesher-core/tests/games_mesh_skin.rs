use kesher_core::games::mesh::skin::{
    mirror_bones, mirror_name, remove_bone, set_bone_parent, skin_weights, Bone,
};

fn bone(id: &str, parent: Option<&str>, head: [f64; 3]) -> Bone {
    let [x, y, z] = head;
    Bone {
        id: id.to_string(),
        head,
        tail: [x, y, z + 2.0],
        parent: parent.map(str::to_string),
        radius: 1.0,
        falloff: 1.0,
        anim: Vec::new(),
        parent_last: false,
    }
}

#[test]
fn mirror_name_swaps_side_tokens() {
    for (left, right) in [
        ("arm.l", "arm.r"),
        ("arm_L", "arm_R"),
        ("Left-arm", "Right-arm"),
        ("arm left tip", "arm right tip"),
        ("יד_שמאל", "יד_ימין"),
    ] {
        assert_eq!(mirror_name(left), right);
        assert_eq!(mirror_name(right), left);
    }

    assert_eq!(mirror_name("bright"), "bright.mirror");
}

#[test]
fn set_bone_parent_accepts_existing_parents_and_rejects_invalid_links() {
    let bones = [
        bone("tip", Some("arm"), [0.0; 3]),
        bone("arm", Some("root"), [0.0; 3]),
        bone("root", None, [0.0; 3]),
    ];

    let reparented = set_bone_parent(&bones, 0, Some("root")).expect("existing parent");
    assert_eq!(reparented[0].parent.as_deref(), Some("root"));
    assert!(reparented[0].parent_last);
    assert!(set_bone_parent(&bones, 0, Some("missing")).is_none());
    assert!(set_bone_parent(&bones, 0, Some("tip")).is_none());
    assert!(set_bone_parent(&bones, 2, Some("tip")).is_none());
}

#[test]
fn remove_bone_moves_its_children_to_its_parent() {
    let bones = [
        bone("root", None, [0.0; 3]),
        bone("arm", Some("root"), [0.0; 3]),
        bone("hand", Some("arm"), [0.0; 3]),
        bone("finger", Some("hand"), [0.0; 3]),
    ];

    let remaining = remove_bone(&bones, 1);
    let ids: Vec<_> = remaining.iter().map(|b| b.id.as_str()).collect();
    assert_eq!(ids, ["root", "hand", "finger"]);
    assert_eq!(remaining[1].parent.as_deref(), Some("root"));
    assert_eq!(remaining[2].parent.as_deref(), Some("hand"));
}

#[test]
fn mirror_bones_reflects_across_an_offset_plane_and_counts_copies() {
    let mut arm = bone("arm.l", Some("root"), [3.0, 1.0, 4.0]);
    arm.tail[1] = 2.0;
    let bones = [
        bone("root", None, [0.0, 5.0, 0.0]),
        arm,
        bone("hand.l", Some("arm.l"), [3.0, 2.0, 6.0]),
    ];

    let (mirrored, added) = mirror_bones(&bones, 1, 5.0);
    assert_eq!(added, 2);
    let ids: Vec<_> = mirrored.iter().map(|b| b.id.as_str()).collect();
    assert_eq!(ids, ["root", "arm.l", "hand.l", "arm.r", "hand.r"]);
    assert_eq!(mirrored[3].head, [3.0, 9.0, 4.0]);
    assert_eq!(mirrored[3].tail, [3.0, 8.0, 6.0]);
    assert_eq!(mirrored[3].parent.as_deref(), Some("root"));
    assert_eq!(mirrored[4].parent.as_deref(), Some("arm.r"));
}

#[test]
fn skin_weights_normalizes_each_vertex() {
    let bones = [
        bone("arm.l", None, [0.0, 0.0, 0.0]),
        bone("arm.r", None, [2.0, 0.0, 0.0]),
    ];
    let positions = [0.0, 0.0, 1.0, 0.5, 0.0, 1.0, 2.0, 0.0, 1.0];

    let skin = skin_weights(&bones, &positions);
    assert_eq!(skin.vertices, 3);
    assert_eq!(skin.fallback, 0);
    assert_eq!(skin.weights.len(), skin.vertices * 4);
    for weights in skin.weights.chunks_exact(4) {
        let sum: f32 = weights.iter().sum();
        assert!((sum - 1.0).abs() < 1e-6, "weights: {weights:?}");
    }
    assert_eq!(&skin.joints[4..6], &[0, 1]);
    assert!(skin.weights[4] > skin.weights[5]);
    assert!(skin.weights[5] > 0.0);
}
