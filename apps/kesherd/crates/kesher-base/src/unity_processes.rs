//! The running Unity editors, read from their command lines: the games tools and the PC watch route both use it.

use crate::json::Value;

/// The running Unity editors.
#[derive(Debug, Default, PartialEq)]
pub struct Processes {
    /// The projects named by `-projectPath`.
    pub projects: Vec<String>,
    /// An editor runs that named none.
    pub unnamed: bool,
}

impl Processes {
    /// As JSON.
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![("projects".into(), Value::Arr(self.projects.iter().cloned().map(Value::Str).collect())), ("unnamed".into(), Value::Bool(self.unnamed))])
    }
}

fn project_argument(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    lower.match_indices("-projectpath").find_map(|(at, flag)| {
        let rest = &line[at + flag.len()..];
        let value = match rest.strip_prefix('=') {
            Some(v) => v,
            None => Some(rest.trim_start()).filter(|v| v.len() < rest.len())?,
        };
        if let Some(quoted) = value.strip_prefix('"') {
            if let Some(end) = quoted.find('"').filter(|&e| e > 0) {
                return Some(quoted[..end].to_string());
            }
        }
        value.split_whitespace().next().filter(|_| !value.starts_with(char::is_whitespace)).map(str::to_string)
    })
}

/// Reads the editors' command lines, one per process.
pub fn parse_processes(lines: &[&str]) -> Processes {
    let mut out = Processes::default();
    for line in lines {
        match project_argument(line) {
            Some(p) => out.projects.push(p),
            None => out.unnamed = true,
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_input_has_no_projects_and_is_not_unnamed() {
        let got = parse_processes(&[]);
        assert_eq!(got, Processes { projects: vec![], unnamed: false });
    }

    #[test]
    fn project_path_flag() {
        let got = parse_processes(&["Unity.exe -projectPath C:\\Games\\Foo"]);
        assert_eq!(
            got,
            Processes { projects: vec!["C:\\Games\\Foo".to_string()], unnamed: false }
        );
    }

    #[test]
    fn lower_case_flag_with_equals() {
        let got = parse_processes(&["Unity.exe -projectpath=D:/X"]);
        assert_eq!(
            got,
            Processes { projects: vec!["D:/X".to_string()], unnamed: false }
        );
    }

    #[test]
    fn quoted_path_with_spaces() {
        let got = parse_processes(&["Unity.exe -projectPath \"C:\\My Game\""]);
        assert_eq!(
            got,
            Processes { projects: vec!["C:\\My Game".to_string()], unnamed: false }
        );
    }

    #[test]
    fn line_without_flag_sets_unnamed() {
        let got = parse_processes(&["Unity.exe -batchmode"]);
        assert_eq!(got, Processes { projects: vec![], unnamed: true });
    }

    #[test]
    fn two_lines_give_two_projects_in_order() {
        let got = parse_processes(&[
            "Unity.exe -projectPath C:\\Games\\First",
            "Unity.exe -projectPath D:\\Games\\Second",
        ]);
        assert_eq!(
            got,
            Processes {
                projects: vec!["C:\\Games\\First".to_string(), "D:\\Games\\Second".to_string()],
                unnamed: false,
            }
        );
    }

    #[test]
    fn flag_at_end_of_line_counts_as_unnamed() {
        let got = parse_processes(&["Unity.exe -projectPath"]);
        assert_eq!(got, Processes { projects: vec![], unnamed: true });
    }

    #[test]
    fn to_value_has_projects_and_unnamed_keys() {
        let got = Processes { projects: vec!["C:\\Games\\Foo".to_string()], unnamed: true }.to_value();
        let Value::Obj(members) = &got else {
            panic!("to_value should be an object");
        };
        let keys: Vec<&str> = members.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(keys, vec!["projects", "unnamed"]);
        assert_eq!(got.get("projects"), Some(&Value::Arr(vec![Value::Str("C:\\Games\\Foo".to_string())])));
        assert_eq!(got.get("unnamed"), Some(&Value::Bool(true)));
    }

    #[test]
    fn to_value_of_empty_is_empty_array_and_false() {
        let got = Processes::default().to_value();
        assert_eq!(got.get("projects"), Some(&Value::Arr(vec![])));
        assert_eq!(got.get("unnamed"), Some(&Value::Bool(false)));
    }
}
