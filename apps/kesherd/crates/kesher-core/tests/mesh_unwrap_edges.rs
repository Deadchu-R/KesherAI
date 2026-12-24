//! Edge cases captured by running `unwrapBySeams` from `plugins/model-editor/ui/uv-unwrap.js` in Node.

use kesher_core::games::mesh::unwrap::{unwrap_by_seams, Seam};

const TRIANGLE: [f32; 9] = [0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 1.0, 0.0];
const QUAD: [f32; 12] = [0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 1.0, 0.0, 2.0, 1.0, 1.0];
const QUAD_INDEX: [u32; 6] = [0, 1, 2, 1, 3, 2];
const ALL_QUAD_EDGES: [Seam; 5] = [(0, 1), (1, 2), (0, 2), (1, 3), (2, 3)];

struct Expected {
    index: &'static [u32],
    remap: &'static [usize],
    uv: &'static [f32],
    islands: usize,
    cut: usize,
    seams: &'static [Seam],
    stretch: [f64; 2],
}

fn check(positions: &[f32], index: Option<&[u32]>, seams: &[Seam], expected: Expected) {
    let actual = unwrap_by_seams(positions, index, seams, None).unwrap();
    assert_eq!(actual.index, expected.index);
    assert_eq!(actual.remap, expected.remap);
    let expected_positions: Vec<_> = expected
        .remap
        .iter()
        .flat_map(|&corner| &positions[corner * 3..corner * 3 + 3])
        .copied()
        .collect();
    assert_eq!(actual.positions, expected_positions);
    assert_eq!(actual.islands, expected.islands);
    assert_eq!(actual.cut, expected.cut);
    assert_eq!(actual.seams, expected.seams);
    assert_eq!(actual.uv.len(), expected.uv.len());
    for (i, (&actual, &expected)) in actual.uv.iter().zip(expected.uv).enumerate() {
        // The packed UVs are positive f32 values. Allow one representable step for rounding.
        assert!(actual.to_bits().abs_diff(expected.to_bits()) <= 1, "UV {i}: {actual} != {expected}");
    }
    for (actual, expected) in [actual.stretch.mean, actual.stretch.worst]
        .into_iter()
        .zip(expected.stretch)
    {
        assert!((actual - expected).abs() <= 1e-10, "stretch: {actual} != {expected}");
    }
}

#[test]
fn empty_and_coincident_meshes_return_distinct_errors() {
    assert_eq!(
        unwrap_by_seams(&[], None, &[], None).err(),
        Some("Not a triangle mesh")
    );
    let coincident = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0];
    assert_eq!(
        unwrap_by_seams(&coincident, None, &[], None).err(),
        Some("The mesh has no usable triangle")
    );
}

#[test]
fn single_triangle() {
    check(
        &TRIANGLE,
        None,
        &[],
        Expected {
            index: &[0, 1, 2],
            remap: &[0, 1, 2],
            uv: &[
                0.13885325, 0.43557337, 0.99, 0.17786689, 0.01, 0.01,
            ],
            islands: 1,
            cut: 0,
            seams: &[],
            stretch: [1.0000000000000002, 1.0000000000000002],
        },
    );
}

#[test]
fn collinear_triangle() {
    check(
        &[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 2.0, 0.0, 0.0],
        None,
        &[],
        Expected {
            index: &[0, 1, 2],
            remap: &[0, 1, 2],
            uv: &[
                0.01, 0.01, 0.5, 0.01, 0.99, 0.01,
            ],
            islands: 1,
            cut: 0,
            seams: &[],
            stretch: [1.0, 1.0],
        },
    );
}

#[test]
fn mixed_degenerate_triangles() {
    check(
        &[
            0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 1.0, 0.0,
            4.0, 0.0, 0.0, 5.0, 0.0, 0.0, 6.0, 0.0, 0.0,
        ],
        Some(&[0, 0, 1, 0, 1, 2, 3, 4, 5]),
        &[],
        Expected {
            index: &[0, 1, 2, 3, 4, 5],
            remap: &[0, 1, 2, 3, 4, 5],
            uv: &[
                0.13885325, 0.43557337, 0.99, 0.17786689, 0.01, 0.01,
                0.01, 0.445_573_4, 0.45465252, 0.445_573_4, 0.89930505, 0.445_573_4,
            ],
            islands: 2,
            cut: 0,
            seams: &[],
            stretch: [1.0000000000000002, 1.0000000000000002],
        },
    );
}

#[test]
fn three_disjoint_islands() {
    check(
        &[
            0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 1.0, 0.0,
            4.0, 0.0, 0.0, 4.0, 2.0, 0.0, 5.0, 0.0, 0.0,
            8.0, 0.0, 0.0, 9.0, 0.0, 0.0, 8.0, 1.0, 0.0,
        ],
        None,
        &[],
        Expected {
            index: &[0, 1, 2, 3, 4, 5, 6, 7, 8],
            remap: &[0, 1, 2, 3, 4, 5, 6, 7, 8],
            uv: &[
                0.11612816, 0.3605175, 0.81716317, 0.14826119, 0.01, 0.01,
                0.11612816, 0.721035, 0.81716317, 0.508_778_7, 0.01, 0.37051752,
                0.26896498, 0.99, 0.52792996, 0.73103505, 0.01, 0.73103505,
            ],
            islands: 3,
            cut: 0,
            seams: &[],
            stretch: [1.0000000000000007, 1.0000000216477858],
        },
    );
}

#[test]
fn quad_with_no_seams() {
    check(
        &QUAD,
        Some(&QUAD_INDEX),
        &[],
        Expected {
            index: &[0, 1, 2, 1, 3, 2],
            remap: &[0, 1, 2, 3],
            uv: &[
                0.01, 0.40835527, 0.80671054, 0.556_381_5, 0.084_013_13, 0.01,
                0.99, 0.013486753,
            ],
            islands: 1,
            cut: 0,
            seams: &[],
            stretch: [1.0000000000000004, 1.000000015001699],
        },
    );
}

#[test]
fn quad_with_every_edge_marked_as_a_seam() {
    check(
        &QUAD,
        Some(&QUAD_INDEX),
        &ALL_QUAD_EDGES,
        Expected {
            index: &[0, 1, 2, 3, 4, 5],
            remap: &[0, 1, 2, 1, 3, 2],
            uv: &[
                0.12853834, 0.99, 0.911_549_4, 0.752_923_3, 0.01, 0.59849447,
                0.01, 0.01, 0.01, 0.588_494_5, 0.877_741_7, 0.29924724,
            ],
            islands: 2,
            cut: 0,
            seams: &[(0, 1), (1, 2), (0, 2), (1, 4), (2, 4)],
            stretch: [1.0000000000000004, 1.0000000070891644],
        },
    );
}

#[test]
fn closed_mesh_with_no_seams_is_cut_automatically() {
    check(
        &[0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
        Some(&[0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]),
        &[],
        Expected {
            index: &[0, 1, 2, 0, 2, 3, 2, 1, 3, 1, 0, 3],
            remap: &[0, 2, 1, 3],
            uv: &[
                0.75535214, 0.01, 0.99, 0.01, 0.01, 0.01,
                0.769_154_9, 0.01,
            ],
            islands: 1,
            cut: 1,
            seams: &[(1, 2)],
            stretch: [1.0, 1.0],
        },
    );
}

#[test]
fn long_thin_triangle_flattens_to_a_line() {
    check(
        &[0.0, 0.0, 0.0, 1e8, 0.0, 0.0, 3e7, 1e-4, 0.0],
        None,
        &[],
        Expected {
            index: &[0, 1, 2],
            remap: &[0, 1, 2],
            uv: &[
                0.01, 0.01, 0.99, 0.01, 0.304, 0.01,
            ],
            islands: 1,
            cut: 0,
            seams: &[],
            stretch: [1.0, 1.0],
        },
    );
}

#[test]
fn long_thin_triangle_with_nonzero_uv_area() {
    check(
        &[0.0, 0.0, 0.0, 1e8, 0.0, 0.0, 3e7, 1e3, 0.0],
        None,
        &[],
        Expected {
            index: &[0, 1, 2],
            remap: &[0, 1, 2],
            uv: &[0.01, 0.010_010_544, 0.99, 0.010_008_063, 0.304, 0.01],
            islands: 1,
            cut: 0,
            seams: &[],
            stretch: [1.0000004038357588, 1.0000004038357588],
        },
    );
}

#[test]
fn coordinates_near_f32_max() {
    check(
        &[-3.4e38, 0.0, 0.0, 3.4e38, 0.0, 0.0, 0.0, 3.4e38, 3.4e38],
        None,
        &[],
        Expected {
            index: &[0, 1, 2],
            remap: &[0, 1, 2],
            uv: &[0.01, 0.702_964_66, 0.99, 0.702_964_66, 0.5, 0.01],
            islands: 1,
            cut: 0,
            seams: &[],
            stretch: [1.0, 1.0],
        },
    );
}

#[test]
fn small_triangle_at_packing_size_floor() {
    check(
        &TRIANGLE.map(|x| x * 1e-15),
        None,
        &[],
        Expected {
            index: &[0, 1, 2],
            remap: &[0, 1, 2],
            uv: &[0.010_000_284, 0.010_000_938, 0.010_002_159_5, 0.010_000_369_5, 0.01, 0.01],
            islands: 1,
            cut: 0,
            seams: &[],
            stretch: [1.0, 1.0],
        },
    );
}

#[test]
fn subnormal_coordinates_use_collinear_fallback() {
    check(
        &TRIANGLE.map(|x| x * 1e-44),
        None,
        &[],
        Expected {
            index: &[0, 1, 2],
            remap: &[0, 1, 2],
            uv: &[
                0.01, 0.01, 0.5, 0.01, 0.99, 0.01,
            ],
            islands: 1,
            cut: 0,
            seams: &[],
            stretch: [1.0, 1.0],
        },
    );
}
