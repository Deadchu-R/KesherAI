//! The line protocol with the desktop app (`apps/desktop/src/native-overlay.ts`): tab-separated fields.
//!
//! In: `frame  mode  x  y  w  h  near  head  more  count` then `kind  id  title  executor  elapsed` per row.
//! `x y w h` are physical screen pixels.

/// One running agent.
#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub executor: String,
    pub elapsed: String,
}

/// What the window shows now. The app decides all of it; this program only draws.
#[derive(Debug, Clone, PartialEq)]
pub struct Frame {
    /// A small dot with the count instead of the card.
    pub dot: bool,
    pub rect: (i32, i32, i32, i32),
    /// The mouse is near: take clicks. Away: let them through.
    pub near: bool,
    pub head: String,
    pub more: u32,
    pub rows: Vec<Row>,
}

/// Reads one frame line; `None` for anything malformed.
pub fn parse(line: &str) -> Option<Frame> {
    let mut f = line.trim_end_matches(['\r', '\n']).split('\t');
    if f.next()? != "frame" {
        return None;
    }
    let dot = match f.next()? {
        "dot" => true,
        "full" => false,
        _ => return None,
    };
    let mut n = || f.next()?.parse::<i32>().ok();
    let rect = (n()?, n()?, n()?, n()?);
    if rect.2 <= 0 || rect.3 <= 0 {
        return None;
    }
    let near = f.next()? == "1";
    let head = f.next()?.to_owned();
    let more = f.next()?.parse().ok()?;
    let count: usize = f.next()?.parse().ok()?;
    if count > 16 {
        return None;
    }
    let mut rows = Vec::with_capacity(count);
    for _ in 0..count {
        let mut s = || f.next().map(str::to_owned);
        rows.push(Row { kind: s()?, id: s()?, title: s()?, executor: s()?, elapsed: s()? });
    }
    Some(Frame { dot, rect, near, head, more, rows })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_frame_with_rows() {
        let f = parse("frame\tfull\t10\t20\t360\t86\t1\tסוכן פועל\t2\t1\ttask\tt 1\tכותרת\tClaude\t3:05\n").unwrap();
        assert_eq!((f.dot, f.rect, f.near, f.more), (false, (10, 20, 360, 86), true, 2));
        assert_eq!(f.rows[0].id, "t 1");
        assert_eq!(f.rows[0].title, "כותרת");
    }

    #[test]
    fn refuses_broken_lines() {
        for bad in ["", "nope", "frame\tbig\t0\t0\t1\t1\t0\th\t0\t0", "frame\tdot\t0\t0\t0\t32\t0\th\t0\t0", "frame\tfull\t0\t0\t1\t1\t0\th\t0\t1\ttask"] {
            assert_eq!(parse(bad), None, "{bad}");
        }
    }
}
