package dev.kesherai.tv.core

/**
 * A small QR code maker for short links (ISO/IEC 18004): byte mode, error correction M, versions 1 to 6
 * (up to 106 bytes). The result is indexed [row][column]; true is a dark module.
 */
object Qr {
    /** Per version: data codewords per block, error correction codewords per block, number of blocks. */
    private val BLOCKS = arrayOf(
        intArrayOf(16, 10, 1), intArrayOf(28, 16, 1), intArrayOf(44, 26, 1),
        intArrayOf(32, 18, 2), intArrayOf(43, 24, 2), intArrayOf(27, 16, 4),
    )

    fun encode(text: String, forcedMask: Int? = null): Array<BooleanArray> {
        val bytes = text.toByteArray(Charsets.UTF_8)
        val version = BLOCKS.indices.firstOrNull { bytes.size + 2 <= BLOCKS[it][0] * BLOCKS[it][2] }?.plus(1)
            ?: throw IllegalArgumentException("too long for a QR code")
        val codewords = codewords(bytes, version)
        val size = version * 4 + 17
        val dark = Array(size) { BooleanArray(size) }
        val fixed = Array(size) { BooleanArray(size) }
        drawFixed(version, dark, fixed)
        drawData(codewords, dark, fixed)
        val mask = forcedMask ?: (0..7).minByOrNull { penalty(masked(dark, fixed, it)) }!!
        return masked(dark, fixed, mask)
    }

    private fun codewords(bytes: ByteArray, version: Int): IntArray {
        val (dataPerBlock, eccPerBlock, blocks) = BLOCKS[version - 1]
        val bits = StringBuilder("0100")
        fun add(value: Int, length: Int) {
            for (i in length - 1 downTo 0) bits.append(if (value shr i and 1 == 1) '1' else '0')
        }
        add(bytes.size, 8)
        bytes.forEach { add(it.toInt() and 0xff, 8) }
        val capacity = dataPerBlock * blocks * 8
        repeat(minOf(4, capacity - bits.length)) { bits.append('0') }
        while (bits.length % 8 != 0) bits.append('0')
        var pad = 0xec
        while (bits.length < capacity) {
            add(pad, 8)
            pad = if (pad == 0xec) 0x11 else 0xec
        }
        val data = bits.chunked(8).map { it.toInt(2) }.chunked(dataPerBlock)
        val ecc = data.map { remainder(it, eccPerBlock) }
        val out = ArrayList<Int>()
        for (i in 0 until dataPerBlock) data.forEach { out.add(it[i]) }
        for (i in 0 until eccPerBlock) ecc.forEach { out.add(it[i]) }
        return out.toIntArray()
    }

    private fun multiply(x: Int, y: Int): Int {
        var z = 0
        for (i in 7 downTo 0) {
            z = (z shl 1) xor ((z ushr 7) * 0x11d)
            z = z xor ((y ushr i and 1) * x)
        }
        return z
    }

    /** Reed-Solomon error correction codewords. */
    private fun remainder(data: List<Int>, degree: Int): IntArray {
        val divisor = IntArray(degree).also { it[degree - 1] = 1 }
        var root = 1
        repeat(degree) {
            for (j in 0 until degree) {
                divisor[j] = multiply(divisor[j], root)
                if (j + 1 < degree) divisor[j] = divisor[j] xor divisor[j + 1]
            }
            root = multiply(root, 2)
        }
        val result = IntArray(degree)
        for (value in data) {
            val factor = value xor result[0]
            System.arraycopy(result, 1, result, 0, degree - 1)
            result[degree - 1] = 0
            for (j in 0 until degree) result[j] = result[j] xor multiply(divisor[j], factor)
        }
        return result
    }

    private fun drawFixed(version: Int, dark: Array<BooleanArray>, fixed: Array<BooleanArray>) {
        val size = dark.size
        fun set(row: Int, col: Int, value: Boolean) {
            if (row !in 0 until size || col !in 0 until size) return
            dark[row][col] = value
            fixed[row][col] = true
        }
        for (i in 0 until size) {
            set(6, i, i % 2 == 0)
            set(i, 6, i % 2 == 0)
        }
        for ((row, col) in listOf(3 to 3, 3 to size - 4, size - 4 to 3)) {
            for (dr in -4..4) for (dc in -4..4) {
                val ring = maxOf(Math.abs(dr), Math.abs(dc))
                set(row + dr, col + dc, ring != 2 && ring != 4)
            }
        }
        if (version > 1) {
            val at = size - 7
            for (dr in -2..2) for (dc in -2..2) set(at + dr, at + dc, maxOf(Math.abs(dr), Math.abs(dc)) != 1)
        }
        // Reserve the format areas; drawFormat fills them per mask.
        drawFormat(0, ::set, size)
    }

    private fun drawFormat(mask: Int, set: (Int, Int, Boolean) -> Unit, size: Int) {
        var rest = mask // Error correction level M is 00.
        repeat(10) { rest = (rest shl 1) xor ((rest ushr 9) * 0x537) }
        val bits = ((mask shl 10) or rest) xor 0x5412
        fun bit(i: Int) = bits ushr i and 1 == 1
        for (i in 0..5) set(i, 8, bit(i))
        set(7, 8, bit(6))
        set(8, 8, bit(7))
        set(8, 7, bit(8))
        for (i in 9..14) set(8, 14 - i, bit(i))
        for (i in 0..7) set(8, size - 1 - i, bit(i))
        for (i in 8..14) set(size - 15 + i, 8, bit(i))
        set(size - 8, 8, true)
    }

    private fun drawData(codewords: IntArray, dark: Array<BooleanArray>, fixed: Array<BooleanArray>) {
        val size = dark.size
        var bit = 0
        var right = size - 1
        while (right >= 1) {
            if (right == 6) right = 5
            val upward = (right + 1) and 2 == 0
            for (step in 0 until size) {
                for (side in 0..1) {
                    val col = right - side
                    val row = if (upward) size - 1 - step else step
                    if (!fixed[row][col] && bit < codewords.size * 8) {
                        dark[row][col] = codewords[bit / 8] ushr (7 - bit % 8) and 1 == 1
                        bit++
                    }
                }
            }
            right -= 2
        }
    }

    private fun masked(dark: Array<BooleanArray>, fixed: Array<BooleanArray>, mask: Int): Array<BooleanArray> {
        val size = dark.size
        val out = Array(size) { dark[it].copyOf() }
        for (r in 0 until size) for (c in 0 until size) {
            if (fixed[r][c]) continue
            val flip = when (mask) {
                0 -> (r + c) % 2
                1 -> r % 2
                2 -> c % 3
                3 -> (r + c) % 3
                4 -> (r / 2 + c / 3) % 2
                5 -> r * c % 2 + r * c % 3
                6 -> (r * c % 2 + r * c % 3) % 2
                else -> ((r + c) % 2 + r * c % 3) % 2
            } == 0
            if (flip) out[r][c] = !out[r][c]
        }
        drawFormat(mask, { r, c, v -> out[r][c] = v }, size)
        return out
    }

    /** How hard a pattern is to scan; the mask with the lowest value is used. */
    private fun penalty(grid: Array<BooleanArray>): Int {
        val size = grid.size
        var score = 0
        val lines = ArrayList<String>()
        for (r in 0 until size) lines.add(String(CharArray(size) { if (grid[r][it]) '1' else '0' }))
        for (c in 0 until size) lines.add(String(CharArray(size) { if (grid[it][c]) '1' else '0' }))
        for (line in lines) {
            var run = 1
            for (i in 1..size) {
                if (i < size && line[i] == line[i - 1]) {
                    run++
                } else {
                    if (run >= 5) score += run - 2
                    run = 1
                }
            }
            for (i in 0..size - 11) {
                if (line.startsWith("10111010000", i) || line.startsWith("00001011101", i)) score += 40
            }
        }
        for (r in 0 until size - 1) for (c in 0 until size - 1) {
            val v = grid[r][c]
            if (grid[r][c + 1] == v && grid[r + 1][c] == v && grid[r + 1][c + 1] == v) score += 3
        }
        val darkCount = grid.sumOf { row -> row.count { it } }
        return score + Math.abs(darkCount * 20 - size * size * 10) / (size * size) * 10
    }
}
