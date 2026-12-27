//! The GLB reading and writing the mesh tools share (skin.js's `readGlb` / `writeGlb` and model-glb-edit.ts): the JSON
//! stays a [`Value`], so members keep the order the TypeScript gives them.

use kesher_core::engines::js;
use kesher_core::json::Value;

/// Largest GLB these tools read.
pub const MAX_GLB_BYTES: u64 = 64 * 1024 * 1024;

const MAGIC: u32 = 0x4654_6c67;
const CHUNK_JSON: u32 = 0x4e4f_534a;
const CHUNK_BIN: u32 = 0x004e_4942;

/// An empty list to borrow.
const NONE: &[Value] = &[];

/// The member as a list (empty when it is not one).
pub fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    match value.get(key) {
        Some(Value::Arr(items)) => items,
        _ => NONE,
    }
}

/// The member as a number.
pub fn num(value: &Value, key: &str) -> Option<f64> {
    value.get(key).and_then(Value::as_f64)
}

/// The member as an array index.
pub fn at(value: &Value, key: &str) -> Option<usize> {
    num(value, key).filter(|n| *n >= 0.0 && n.fract() == 0.0).map(|n| n as usize)
}

/// Item `i` of a list member.
pub fn item<'a>(value: &'a Value, key: &str, i: usize) -> Option<&'a Value> {
    list(value, key).get(i)
}

/// The member for changing.
pub fn get_mut<'a>(value: &'a mut Value, key: &str) -> Option<&'a mut Value> {
    match value {
        Value::Obj(members) => members.iter_mut().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

/// `value[key] = new`: an existing member keeps its place.
pub fn set(value: &mut Value, key: &str, new: Value) {
    if let Value::Obj(members) = value {
        match members.iter_mut().find(|(k, _)| k == key) {
            Some(member) => member.1 = new,
            None => members.push((key.to_string(), new)),
        }
    }
}

/// `delete value[key]`.
pub fn remove(value: &mut Value, key: &str) {
    if let Value::Obj(members) = value {
        members.retain(|(k, _)| k != key);
    }
}

/// `value[key] ??= new`, then the list itself.
pub fn list_mut<'a>(value: &'a mut Value, key: &str) -> &'a mut Vec<Value> {
    if !matches!(value.get(key), Some(Value::Arr(_))) {
        set(value, key, Value::Arr(Vec::new()));
    }
    match get_mut(value, key) {
        Some(Value::Arr(items)) => items,
        _ => unreachable!("the document is an object"),
    }
}

/// An object from its members.
pub fn obj<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// A whole number as a value.
pub fn int(n: usize) -> Value {
    Value::number(n as f64)
}

/// A list of numbers as a value.
pub fn numbers(items: &[f64]) -> Value {
    Value::Arr(items.iter().map(|&x| Value::number(x)).collect())
}

/// A GLB's JSON and binary chunk.
pub struct Glb {
    /// The JSON.
    pub json: Value,
    /// The binary chunk.
    pub bin: Vec<u8>,
}

fn word(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}

/// Splits a GLB; `None` for anything that is not a well-formed GLB 2.
pub fn read_glb(glb: &[u8]) -> Option<Glb> {
    if glb.len() < 20 || word(glb, 0) != MAGIC || word(glb, 4) != 2 || word(glb, 8) as usize > glb.len() {
        return None;
    }
    let total = word(glb, 8) as usize;
    let (mut json, mut bin) = (None, Vec::new());
    let mut at = 12;
    while at + 8 <= total {
        let (len, kind) = (word(glb, at) as usize, word(glb, at + 4));
        let end = at + 8 + len;
        if end > glb.len() {
            return None;
        }
        if kind == CHUNK_JSON && json.is_none() {
            let text = String::from_utf8_lossy(&glb[at + 8..end]);
            let mut value = js::normal(&Value::parse(text.strip_prefix('\u{feff}').unwrap_or(&text))?);
            for key in ["extensionsUsed", "extensionsRequired"] {
                if value.get(key).is_some_and(|v| js::truthy(v) && !matches!(v, Value::Arr(_))) {
                    set(&mut value, key, Value::Arr(Vec::new()));
                }
            }
            json = Some(value);
        } else if kind == CHUNK_BIN && bin.is_empty() {
            bin = glb[at + 8..end].to_vec();
        }
        at = end;
    }
    json.filter(js::truthy).map(|json| Glb { json, bin })
}

fn pad4(n: usize) -> usize {
    (n + 3) & !3
}

/// Puts a GLB together.
pub fn write_glb(json: &Value, bin: &[u8]) -> Vec<u8> {
    let text = json.write();
    let (j_len, b_len) = (pad4(text.len()), pad4(bin.len()));
    let total = 20 + j_len + if bin.is_empty() { 0 } else { 8 + b_len };
    let mut out = Vec::with_capacity(total);
    for w in [MAGIC, 2, total as u32, j_len as u32, CHUNK_JSON] {
        out.extend_from_slice(&w.to_le_bytes());
    }
    out.extend_from_slice(text.as_bytes());
    out.resize(20 + j_len, 0x20);
    if !bin.is_empty() {
        out.extend_from_slice(&(b_len as u32).to_le_bytes());
        out.extend_from_slice(&CHUNK_BIN.to_le_bytes());
        out.extend_from_slice(bin);
        out.resize(total, 0);
    }
    out
}

/// Where an accessor's elements lie: start, stride, count and numbers per element.
struct Span {
    base: f64,
    stride: f64,
    count: usize,
    width: usize,
    size: usize,
}

fn span(json: &Value, bin: &[u8], at: Option<usize>, float: bool) -> Result<Span, &'static str> {
    let acc = at.and_then(|i| item(json, "accessors", i)).filter(|a| a.get("bufferView").is_some()).ok_or("an accessor is missing")?;
    let view = self::at(acc, "bufferView").and_then(|i| item(json, "bufferViews", i));
    let width = match acc.get("type").and_then(Value::as_str) {
        Some("SCALAR") => Some(1),
        Some("VEC2") => Some(2),
        Some("VEC3") => Some(3),
        _ => None,
    };
    let kind = num(acc, "componentType").unwrap_or(0.0);
    let size = match kind {
        k if k == 5120.0 || k == 5121.0 => Some(1),
        k if k == 5122.0 || k == 5123.0 => Some(2),
        k if k == 5125.0 || k == 5126.0 => Some(4),
        _ => None,
    };
    let (Some(view), Some(width), Some(size)) = (view, width, size) else { return Err("an accessor has a kind this tool does not read") };
    if if float { kind != 5126.0 } else { ![5121.0, 5123.0, 5125.0].contains(&kind) } {
        return Err("an accessor has an unsupported number type");
    }
    let element = (width * size) as f64;
    let stride = num(view, "byteStride").unwrap_or(element);
    let count = num(acc, "count").unwrap_or(f64::NAN);
    if stride.fract() != 0.0 || stride < element || count.fract() != 0.0 {
        return Err("an accessor has an unusable stride or count");
    }
    let base = num(view, "byteOffset").unwrap_or(0.0) + num(acc, "byteOffset").unwrap_or(0.0);
    if count < 1.0 || !base.is_finite() || base < 0.0 || base + (count - 1.0) * stride + element > bin.len() as f64 {
        return Err("an accessor runs past the file");
    }
    Ok(Span { base, stride, count: count as usize, width, size })
}

fn offsets(s: &Span) -> impl Iterator<Item = usize> + '_ {
    (0..s.count).flat_map(move |i| (0..s.width).map(move |c| s.base as usize + i * s.stride as usize + c * s.size))
}

/// A float accessor as a plain list, or why it cannot be read.
pub fn read_floats(json: &Value, bin: &[u8], at: Option<usize>) -> Result<Vec<f32>, &'static str> {
    let s = span(json, bin, at, true)?;
    Ok(offsets(&s).map(|o| f32::from_bits(word(bin, o))).collect())
}

/// An unsigned index accessor as a plain list, or why it cannot be read.
pub fn read_indices(json: &Value, bin: &[u8], at: Option<usize>) -> Result<Vec<u32>, &'static str> {
    let s = span(json, bin, at, false)?;
    Ok(offsets(&s)
        .map(|o| match s.size {
            4 => word(bin, o),
            2 => u32::from(u16::from_le_bytes([bin[o], bin[o + 1]])),
            _ => u32::from(bin[o]),
        })
        .collect())
}

/// The bytes of a float list.
pub fn float_bytes(data: &[f32]) -> Vec<u8> {
    data.iter().flat_map(|v| v.to_le_bytes()).collect()
}

/// `Math.min` and `Math.max` of each of x, y, z, as JavaScript does them (a NaN stays).
pub fn box_of(positions: &[f32]) -> ([f64; 3], [f64; 3]) {
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for (i, &v) in positions.iter().enumerate() {
        let (a, v) = (i % 3, f64::from(v));
        if v.is_nan() || v < lo[a] {
            lo[a] = v;
        }
        if v.is_nan() || v > hi[a] {
            hi[a] = v;
        }
    }
    (lo, hi)
}

/// Appends new accessors to a GLB's binary chunk, then builds the grown chunk.
pub struct Writer {
    /// The glTF JSON (accessors and buffer views are appended).
    pub json: Value,
    bin: Vec<u8>,
    original: usize,
}

impl Writer {
    /// Starts after the file's own data.
    pub fn new(glb: Glb) -> Writer {
        let Glb { mut json, mut bin } = glb;
        list_mut(&mut json, "accessors");
        list_mut(&mut json, "bufferViews");
        if !matches!(json.get("buffers"), Some(Value::Arr(_))) {
            set(&mut json, "buffers", Value::Arr(vec![obj([("byteLength", int(0))])]));
        }
        let original = bin.len();
        bin.resize(pad4(original), 0);
        Writer { json, bin, original }
    }

    /// The file's own data.
    pub fn bin(&self) -> &[u8] {
        &self.bin[..self.original]
    }

    /// Adds data as a new buffer view and accessor; returns the accessor's number.
    pub fn push(&mut self, data: &[u8], target: Option<u32>, component: u32, count: usize, kind: &str, extra: Vec<(&str, Value)>) -> usize {
        let mut view = vec![("buffer".to_string(), int(0)), ("byteOffset".to_string(), int(self.bin.len())), ("byteLength".to_string(), int(data.len()))];
        if let Some(target) = target {
            view.push(("target".to_string(), int(target as usize)));
        }
        let views = list_mut(&mut self.json, "bufferViews");
        views.push(Value::Obj(view));
        let mut accessor = obj([("bufferView", int(views.len() - 1)), ("componentType", int(component as usize)), ("count", int(count)), ("type", Value::text(kind))]);
        for (k, v) in extra {
            set(&mut accessor, k, v);
        }
        self.bin.extend_from_slice(data);
        self.bin.resize(pad4(self.bin.len()), 0);
        let accessors = list_mut(&mut self.json, "accessors");
        accessors.push(accessor);
        accessors.len() - 1
    }

    /// Positions with their box.
    pub fn positions(&mut self, positions: &[f32]) -> usize {
        let (lo, hi) = box_of(positions);
        self.push(&float_bytes(positions), Some(34962), 5126, positions.len() / 3, "VEC3", vec![("min", numbers(&lo)), ("max", numbers(&hi))])
    }

    /// Writes a mesh as a primitive's attributes and indices.
    pub fn set_prim(&mut self, prim: &mut Value, positions: &[f32], normals: Option<&[f32]>, uv: Option<&[f32]>, index: &[u32]) {
        let n = positions.len() / 3;
        let mut attributes = vec![("POSITION".to_string(), int(self.positions(positions)))];
        if let Some(normals) = normals {
            attributes.push(("NORMAL".to_string(), int(self.push(&float_bytes(normals), Some(34962), 5126, n, "VEC3", Vec::new()))));
        }
        if let Some(uv) = uv {
            attributes.push(("TEXCOORD_0".to_string(), int(self.push(&float_bytes(uv), Some(34962), 5126, n, "VEC2", Vec::new()))));
        }
        set(prim, "attributes", Value::Obj(attributes));
        let bytes: Vec<u8> = index.iter().flat_map(|v| v.to_le_bytes()).collect();
        let at = self.push(&bytes, Some(34963), 5125, index.len(), "SCALAR", Vec::new());
        set(prim, "indices", int(at));
    }

    /// The finished file.
    pub fn finish(mut self) -> Vec<u8> {
        let length = int(self.bin.len());
        if let Some(Value::Arr(buffers)) = get_mut(&mut self.json, "buffers") {
            if let Some(first) = buffers.first_mut() {
                set(first, "byteLength", length);
            }
        }
        write_glb(&self.json, &self.bin)
    }
}

/// The node's name is `name`, or its mesh's is.
pub fn named(json: &Value, node: &Value, name: &str) -> bool {
    let mesh_name = at(node, "mesh").and_then(|m| item(json, "meshes", m)).and_then(|m| m.get("name")).and_then(Value::as_str);
    node.get("name").and_then(Value::as_str) == Some(name) || mesh_name == Some(name)
}

/// The mesh numbers a node or mesh name (or every mesh when `None` or empty) points at, in node order.
pub fn pick_meshes(json: &Value, mesh: Option<&str>) -> Vec<usize> {
    let mut out = Vec::new();
    for node in list(json, "nodes") {
        if let Some(m) = at(node, "mesh") {
            if mesh.filter(|s| !s.is_empty()).is_none_or(|s| named(json, node, s)) && !out.contains(&m) {
                out.push(m);
            }
        }
    }
    out
}

/// The nodes some animation channel moves.
pub fn animated(json: &Value) -> Vec<usize> {
    list(json, "animations").iter().flat_map(|a| list(a, "channels")).filter_map(|c| c.get("target").and_then(|t| at(t, "node"))).collect()
}

/// The mesh's name for a message.
pub fn mesh_label(json: &Value, m: usize) -> String {
    item(json, "meshes", m).and_then(|x| x.get("name")).and_then(Value::as_str).map_or_else(|| format!("mesh {m}"), str::to_string)
}

/// The primitives of mesh `m`.
pub fn prims(json: &Value, m: usize) -> Vec<Value> {
    item(json, "meshes", m).map(|x| list(x, "primitives").to_vec()).unwrap_or_default()
}

/// Puts primitive `p` of mesh `m` back.
pub fn put_prim(json: &mut Value, m: usize, p: usize, prim: Value) {
    let Some(Value::Arr(meshes)) = get_mut(json, "meshes") else { return };
    let Some(Value::Arr(prims)) = meshes.get_mut(m).and_then(|x| get_mut(x, "primitives")) else { return };
    if let Some(slot) = prims.get_mut(p) {
        *slot = prim;
    }
}

/// A plain triangle primitive.
pub struct PlainMesh {
    /// x, y, z per corner.
    pub positions: Vec<f32>,
    /// Triangle corners.
    pub index: Option<Vec<u32>>,
    /// u, v per corner.
    pub uv: Option<Vec<f32>>,
    /// x, y, z per corner.
    pub normals: Option<Vec<f32>>,
}

/// The accessor a primitive's attribute names.
pub fn attribute(prim: &Value, name: &str) -> Option<usize> {
    prim.get("attributes").and_then(|a| at(a, name))
}

/// Whether the primitive has the attribute at all.
pub fn has_attribute(prim: &Value, name: &str) -> bool {
    prim.get("attributes").is_some_and(|a| a.get(name).is_some())
}

/// The primitive has morph targets.
pub fn morphs(prim: &Value) -> bool {
    !list(prim, "targets").is_empty()
}

/// The primitive draws triangles.
pub fn triangles(prim: &Value) -> bool {
    num(prim, "mode").unwrap_or(4.0) == 4.0
}

fn shaped(json: &Value, accessor: Option<usize>, kind: &str) -> bool {
    accessor.and_then(|a| item(json, "accessors", a)).and_then(|a| a.get("type")).and_then(Value::as_str) == Some(kind)
}

/// Reads a plain triangle primitive, or says why it is left alone.
pub fn read_plain_prim(json: &Value, bin: &[u8], prim: &Value) -> Result<PlainMesh, &'static str> {
    if !triangles(prim) {
        return Err("not a triangle mesh");
    }
    if has_attribute(prim, "JOINTS_0") || morphs(prim) {
        return Err("skinned or morphing meshes are not changed");
    }
    let positions = read_floats(json, bin, attribute(prim, "POSITION"));
    let index = prim.get("indices").map(|_| read_indices(json, bin, at(prim, "indices")));
    let uv = has_attribute(prim, "TEXCOORD_0").then(|| read_floats(json, bin, attribute(prim, "TEXCOORD_0")));
    let normals = has_attribute(prim, "NORMAL").then(|| read_floats(json, bin, attribute(prim, "NORMAL")));
    let (positions, index, uv, normals) = (positions?, index.transpose()?, uv.transpose()?, normals.transpose()?);
    let n = positions.len() as f64 / 3.0;
    if !shaped(json, attribute(prim, "POSITION"), "VEC3")
        || (uv.is_some() && !shaped(json, attribute(prim, "TEXCOORD_0"), "VEC2"))
        || (normals.is_some() && !shaped(json, attribute(prim, "NORMAL"), "VEC3"))
    {
        return Err("unusual attribute shape");
    }
    if uv.as_ref().is_some_and(|u| u.len() as f64 / 2.0 != n) || normals.as_ref().is_some_and(|x| x.len() as f64 / 3.0 != n) {
        return Err("an attribute does not fit the corners");
    }
    Ok(PlainMesh { positions, index, uv, normals })
}
