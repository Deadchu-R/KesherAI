//! Game engine helpers. [`unity_checks`] looks over a Unity project with Unity closed (K140), [`unreal_checks`]
//! over an Unreal project with the editor closed (K144),
//! [`unreal_install`] finds engines and plugins and puts plugins into projects (K142), [`godot`]
//! runs, checks and edits Godot projects (K145), [`mesh_b`] changes 3D models (K148; [`mesh`] is what it shares).

pub mod godot;
pub mod mesh;
pub mod mesh_b;
pub mod unity_checks;
pub mod unreal_checks;
pub mod unreal_install;
