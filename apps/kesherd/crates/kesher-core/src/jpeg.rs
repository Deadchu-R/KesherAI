//! Baseline JPEG encoding with standard luminance tables and full-resolution color planes.

const ZIGZAG: [usize; 64] = [
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
    13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52,
    45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

const QUANT50: [u8; 64] = [
    16, 11, 10, 16, 24, 40, 51, 61,
    12, 12, 14, 19, 26, 58, 60, 55,
    14, 13, 16, 24, 40, 57, 69, 56,
    14, 17, 22, 29, 51, 87, 80, 62,
    18, 22, 37, 56, 68, 109, 103, 77,
    24, 35, 55, 64, 81, 104, 113, 92,
    49, 64, 78, 87, 103, 121, 120, 101,
    72, 92, 95, 98, 112, 100, 103, 99,
];

/// Standard luminance Huffman counts by code length and symbols in code order.
pub struct JpegTables {
    pub dc_bits: [u8; 16],
    pub dc_vals: [u8; 12],
    pub ac_bits: [u8; 16],
    pub ac_vals: [u8; 162],
}

/// The tables used for all three channels of the JPEG.
pub const JPEG_TABLES: JpegTables = JpegTables {
    dc_bits: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0],
    dc_vals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    ac_bits: [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d],
    ac_vals: [
        0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61,
        0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52,
        0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25,
        0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45,
        0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64,
        0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83,
        0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99,
        0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6,
        0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3,
        0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8,
        0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
    ],
};

// The TypeScript 1-D DCT basis, [frequency][sample]. Keep the JavaScript cosine results so
// platform libm differences cannot move coefficients across a quantization boundary.
#[rustfmt::skip]
const BASIS: [[f64; 8]; 8] = [
    [0.3535533905932738; 8],
    [0.4903926402016152, 0.4157348061512726, 0.27778511650980114, 0.09754516100806417, -0.0975451610080641, -0.277785116509801, -0.4157348061512727, -0.4903926402016152],
    [0.46193976625564337, 0.19134171618254492, -0.19134171618254486, -0.46193976625564337, -0.4619397662556434, -0.19134171618254517, 0.191341716182545, 0.46193976625564326],
    [0.4157348061512726, -0.0975451610080641, -0.4903926402016152, -0.2777851165098011, 0.2777851165098009, 0.4903926402016152, 0.09754516100806439, -0.41573480615127256],
    [0.3535533905932738, -0.35355339059327373, -0.35355339059327384, 0.3535533905932737, 0.35355339059327384, -0.35355339059327334, -0.35355339059327356, 0.3535533905932733],
    [0.27778511650980114, -0.4903926402016152, 0.09754516100806415, 0.4157348061512728, -0.41573480615127256, -0.09754516100806401, 0.4903926402016153, -0.27778511650980076],
    [0.19134171618254492, -0.4619397662556434, 0.46193976625564326, -0.19134171618254495, -0.19134171618254528, 0.46193976625564337, -0.4619397662556432, 0.19134171618254478],
    [0.09754516100806417, -0.2777851165098011, 0.4157348061512728, -0.4903926402016153, 0.4903926402016152, -0.4157348061512725, 0.27778511650980076, -0.09754516100806429],
];

type Code = (u32, u32);
type CodeTable = [Code; 256];

fn code_table(counts: &[u8; 16], symbols: &[u8]) -> CodeTable {
    let mut table = [(0, 0); 256];
    let mut code = 0;
    let mut symbols = symbols.iter();
    for (index, &count) in counts.iter().enumerate() {
        for &symbol in symbols.by_ref().take(usize::from(count)) {
            table[usize::from(symbol)] = (code, index as u32 + 1);
            code += 1;
        }
        code <<= 1;
    }
    table
}

fn js_round(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

fn quant_table(quality: f64) -> [f64; 64] {
    let quality = js_round(quality).clamp(1.0, 100.0);
    let scale = if quality < 50.0 {
        5000.0 / quality
    } else {
        200.0 - quality * 2.0
    };
    QUANT50.map(|value| ((f64::from(value) * scale + 50.0) / 100.0).floor().clamp(1.0, 255.0))
}

struct BitWriter<'a> {
    bytes: &'a mut Vec<u8>,
    acc: u32,
    pending: u32,
}

impl BitWriter<'_> {
    fn put(&mut self, (code, length): Code) {
        self.acc = (self.acc << length) | (code & ((1 << length) - 1));
        self.pending += length;
        while self.pending >= 8 {
            self.pending -= 8;
            let byte = (self.acc >> self.pending) as u8;
            self.bytes.push(byte);
            if byte == 0xff {
                self.bytes.push(0);
            }
        }
        self.acc &= (1 << self.pending) - 1;
    }

    fn finish(&mut self) {
        if self.pending != 0 {
            self.put((0x7f, 8 - self.pending));
        }
    }
}

fn category(value: i32) -> Code {
    let size = u32::BITS - value.unsigned_abs().leading_zeros();
    let bits = if value < 0 {
        (value - 1) as u32 & ((1 << size) - 1)
    } else {
        value as u32
    };
    (bits, size)
}

fn segment(bytes: &mut Vec<u8>, marker: u8, body: &[u8]) {
    bytes.extend([0xff, marker]);
    bytes.extend(((body.len() + 2) as u16).to_be_bytes());
    bytes.extend(body);
}

fn color_planes(
    width: usize,
    height: usize,
    data: &[u8],
    bx: usize,
    by: usize,
) -> [[f32; 64]; 3] {
    let mut planes = [[0.0; 64]; 3];
    for y in 0..8 {
        for x in 0..8 {
            let offset = ((by + y).min(height - 1) * width + (bx + x).min(width - 1)) * 4;
            let [r, g, b] = match data.get(offset..offset + 3) {
                Some(rgb) => [f64::from(rgb[0]), f64::from(rgb[1]), f64::from(rgb[2])],
                None => [f64::NAN; 3],
            };
            let index = y * 8 + x;
            planes[0][index] = (0.299 * r + 0.587 * g + 0.114 * b - 128.0) as f32;
            planes[1][index] = (-0.168736 * r - 0.331264 * g + 0.5 * b) as f32;
            planes[2][index] = (0.5 * r - 0.418688 * g - 0.081312 * b) as f32;
        }
    }
    planes
}

fn coefficients(plane: &[f32; 64], quant: &[f64; 64]) -> [f64; 64] {
    // The TypeScript stores the row transform in a Float32Array before the column transform.
    let mut rows = [[0.0_f32; 8]; 8];
    for (row, samples) in rows.iter_mut().zip(plane.as_chunks::<8>().0) {
        for (value, basis) in row.iter_mut().zip(&BASIS) {
            let sum = samples.iter().zip(basis).fold(0.0, |sum, (&sample, weight)| {
                sum + f64::from(sample) * weight
            });
            *value = sum as f32;
        }
    }
    let mut result = [0.0; 64];
    for (v, basis) in BASIS.iter().enumerate() {
        for u in 0..8 {
            let sum = rows.iter().zip(basis).fold(0.0, |sum, (row, weight)| {
                sum + f64::from(row[u]) * weight
            });
            let index = v * 8 + u;
            result[index] = js_round(sum / quant[index]);
        }
    }
    result
}

fn write_block(
    writer: &mut BitWriter<'_>,
    block: &[f64; 64],
    prev_dc: &mut f64,
    dc: &CodeTable,
    ac: &CodeTable,
) {
    // JavaScript's bit operations treat NaN as zero for incomplete pixel data.
    let diff = (block[0] - *prev_dc) as i32;
    *prev_dc = block[0];
    let (bits, size) = category(diff);
    writer.put(dc[size as usize]);
    writer.put((bits, size));

    let mut run = 0;
    for &index in &ZIGZAG[1..] {
        let value = block[index] as i32;
        if value == 0 {
            run += 1;
            continue;
        }
        while run > 15 {
            writer.put(ac[0xf0]);
            run -= 16;
        }
        let (bits, size) = category(value);
        writer.put(ac[(run << 4) | size as usize]);
        writer.put((bits, size));
        run = 0;
    }
    if run != 0 {
        writer.put(ac[0]);
    }
}

/// Encodes row-major RGBA pixels as a baseline JPEG. Alpha bytes are ignored.
/// Quality rounds to an integer and clamps to 1–100. Passing None uses 72.
pub fn encode_jpeg(width: usize, height: usize, data: &[u8], quality: Option<f64>) -> Vec<u8> {
    let quant = quant_table(quality.unwrap_or(72.0));
    let tables = JPEG_TABLES;
    let dc = code_table(&tables.dc_bits, &tables.dc_vals);
    let ac = code_table(&tables.ac_bits, &tables.ac_vals);
    let mut bytes = vec![0xff, 0xd8];
    let mut dqt = [0; 65];
    for (value, index) in dqt[1..].iter_mut().zip(ZIGZAG) {
        *value = quant[index] as u8;
    }
    segment(&mut bytes, 0xdb, &dqt);

    let [h_hi, h_lo] = (height as u16).to_be_bytes();
    let [w_hi, w_lo] = (width as u16).to_be_bytes();
    segment(&mut bytes, 0xc0, &[8, h_hi, h_lo, w_hi, w_lo, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]);
    for (class, counts, symbols) in [
        (0, &tables.dc_bits, tables.dc_vals.as_slice()),
        (0x10, &tables.ac_bits, tables.ac_vals.as_slice()),
    ] {
        let mut body = vec![class];
        body.extend(counts);
        body.extend(symbols);
        segment(&mut bytes, 0xc4, &body);
    }
    segment(&mut bytes, 0xda, &[3, 1, 0, 2, 0, 3, 0, 0, 63, 0]);

    let mut writer = BitWriter { bytes: &mut bytes, acc: 0, pending: 0 };
    let mut prev_dc = [0.0; 3];
    for by in (0..height).step_by(8) {
        for bx in (0..width).step_by(8) {
            let planes = color_planes(width, height, data, bx, by);
            for (plane, prev) in planes.iter().zip(&mut prev_dc) {
                write_block(&mut writer, &coefficients(plane, &quant), prev, &dc, &ac);
            }
        }
    }
    writer.finish();
    bytes.extend([0xff, 0xd9]);
    bytes
}
