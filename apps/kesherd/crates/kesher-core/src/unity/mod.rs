//! Reading a Unity project without Unity, for `GET /api/unity/scene` (K69): the Rust twin of
//! packages/core/src/unity-scene.ts, unity-prefabs.ts and the reading half of routes/unity-scene.ts. Change both sides
//! together. Whatever cannot be answered exactly as the app would is declined (`None`), and the app answers itself.

pub(crate) mod project;
pub(crate) mod scene;
pub(crate) mod yaml;

#[cfg(test)]
mod tests {
    use std::path::Path;

    use crate::api::Json;

    /// The project and its answer as the app writes it: packages/core/src/kesherd-port-unity.test.ts checks the app
    /// against the same file (`UPDATE_GOLDEN=1` writes it).
    #[test]
    fn the_golden_scene_reads_as_the_app_does() {
        let golden = Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("unity").join("golden");
        let Some(Json::Obj(mut answer)) = super::project::scene_of(&golden, "Assets/Scenes/main.unity") else { panic!("declined") };
        for (key, value) in &mut answer {
            if key == "mtime" {
                *value = Json::number(0.0);
            }
        }
        let expected = std::fs::read_to_string(golden.join("expected.json")).unwrap();
        assert_eq!(Json::Obj(answer).write(), expected.trim_end());
    }
}
