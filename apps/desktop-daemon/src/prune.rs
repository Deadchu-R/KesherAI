//! UI tree pruning before a tree goes over the wire (same rules as `pruneUiTree` in desktop-bridge.ts).

#[derive(Debug, Clone, Default, PartialEq)]
pub struct UiNode {
    pub id: String,
    pub role: String,
    pub name: Option<String>,
    pub text: Option<String>,
    /// x, y, width, height in screen pixels.
    pub bounds: Option<[i32; 4]>,
    pub enabled: Option<bool>,
    pub focusable: bool,
    pub clickable: bool,
    pub offscreen: bool,
    pub children: Vec<UiNode>,
}

#[derive(Debug, Clone, Copy)]
pub struct PruneOptions {
    pub max_depth: usize,
    pub max_nodes: usize,
    pub max_text: usize,
}

impl Default for PruneOptions {
    fn default() -> Self {
        PruneOptions { max_depth: 24, max_nodes: 400, max_text: 120 }
    }
}

const INTERACTIVE: &[&str] =
    &["button", "link", "edit", "textbox", "checkbox", "radio", "combobox", "menuitem", "tab", "listitem", "slider", "treeitem"];

fn clip(s: &Option<String>, max: usize) -> Option<String> {
    let t = s.as_deref()?.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.is_empty() {
        return None;
    }
    if t.chars().count() > max {
        let mut out: String = t.chars().take(max.saturating_sub(1)).collect();
        out.push('…');
        Some(out)
    } else {
        Some(t)
    }
}

fn has_text(s: &Option<String>) -> bool {
    s.as_deref().map_or(false, |v| !v.trim().is_empty())
}

fn interesting(n: &UiNode) -> bool {
    n.clickable || n.focusable || INTERACTIVE.contains(&n.role.to_ascii_lowercase().as_str()) || has_text(&n.name) || has_text(&n.text)
}

fn hidden(n: &UiNode) -> bool {
    n.offscreen || n.bounds.map_or(false, |b| b[2] <= 0 || b[3] <= 0)
}

fn count(n: &UiNode) -> usize {
    1 + n.children.iter().map(count).sum::<usize>()
}

fn walk(n: &UiNode, depth: usize, o: &PruneOptions, kept: &mut usize) -> Vec<UiNode> {
    if hidden(n) || depth > o.max_depth {
        return Vec::new();
    }
    let mut kids = Vec::new();
    for c in &n.children {
        kids.extend(walk(c, depth + 1, o, kept));
    }
    if !interesting(n) || *kept >= o.max_nodes {
        return kids;
    }
    *kept += 1;
    let name = clip(&n.name, o.max_text);
    let text = clip(&n.text, o.max_text).filter(|t| Some(t) != name.as_ref());
    vec![UiNode {
        id: n.id.clone(),
        role: n.role.clone(),
        name,
        text,
        bounds: n.bounds,
        enabled: if n.enabled == Some(false) { Some(false) } else { None },
        focusable: n.focusable,
        clickable: n.clickable,
        offscreen: false,
        children: kids,
    }]
}

/// Returns the pruned tree (None if nothing is left), how many nodes were kept and how many dropped.
pub fn prune(root: &UiNode, o: &PruneOptions) -> (Option<UiNode>, usize, usize) {
    let mut kept = 0;
    let mut top = walk(root, 0, o, &mut kept);
    let tree = match top.len() {
        0 => None,
        1 => top.pop(),
        _ => {
            kept += 1;
            Some(UiNode { id: root.id.clone(), role: root.role.clone(), children: top, ..Default::default() })
        }
    };
    (tree, kept, count(root).saturating_sub(kept))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(id: &str, role: &str, name: Option<&str>) -> UiNode {
        UiNode { id: id.into(), role: role.into(), name: name.map(Into::into), ..Default::default() }
    }

    #[test]
    fn drops_hidden_and_lifts_wrappers() {
        let mut save = node("b1", "button", Some("Save"));
        save.bounds = Some([0, 0, 40, 20]);
        let mut pane = node("p1", "pane", None);
        pane.children = vec![save];
        let mut gone = node("b2", "button", Some("Hidden"));
        gone.bounds = Some([0, 0, 0, 0]);
        let mut long = node("t1", "text", None);
        long.text = Some("x".repeat(300));
        let mut root = node("w", "window", Some("Notes"));
        root.children = vec![pane, gone, long];
        let (tree, kept, dropped) = prune(&root, &PruneOptions { max_depth: 10, max_nodes: 50, max_text: 20 });
        let tree = tree.unwrap();
        let ids: Vec<&str> = tree.children.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, vec!["b1", "t1"]);
        assert_eq!(tree.children[1].text.as_ref().unwrap().chars().count(), 20);
        assert_eq!((kept, dropped), (3, 2));
    }

    #[test]
    fn caps_nodes() {
        let mut root = node("r", "pane", None);
        root.children = (0..10).map(|i| node(&format!("b{i}"), "button", Some("B"))).collect();
        let (tree, kept, _) = prune(&root, &PruneOptions { max_depth: 5, max_nodes: 4, max_text: 50 });
        assert_eq!(tree.unwrap().children.len(), 4);
        assert_eq!(kept, 5);
    }
}
