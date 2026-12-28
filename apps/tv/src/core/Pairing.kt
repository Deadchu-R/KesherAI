package dev.kesherai.tv.core

import java.security.MessageDigest
import java.security.SecureRandom

/** Where the paired phone's token hash is kept between starts. */
interface TokenStore {
    fun load(): String?
    fun save(hash: String?)
}

/** The answer to a pairing attempt. */
sealed class PairResult {
    data class Paired(val token: String) : PairResult()
    object WrongCode : PairResult()
    object Locked : PairResult()
    /** A phone is already paired; only the TV screen can open pairing again. */
    object Closed : PairResult()
}

/**
 * One-time pairing codes and the paired phone's token. A code exists only while no phone is paired. It is replaced
 * after use, after [CODE_LIFE_MS], and after [MAX_ATTEMPTS] wrong tries (which also lock pairing for [LOCK_MS]).
 */
class Pairing(
    private val store: TokenStore,
    private val random: SecureRandom = SecureRandom(),
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private var code: String? = null
    private var codeMadeAt = 0L
    private var failures = 0
    private var lockedUntil = 0L

    @get:Synchronized
    val paired: Boolean get() = store.load() != null

    /** The code to show on the TV, or null when a phone is paired. */
    @Synchronized
    fun currentCode(): String? {
        if (paired) return null
        val now = clock()
        val existing = code
        if (existing != null && now - codeMadeAt < CODE_LIFE_MS) return existing
        return newCode()
    }

    /** Replaces the code (the TV's "new code" button). */
    @Synchronized
    fun newCode(): String {
        val fresh = String(CharArray(CODE_LENGTH) { ALPHABET[random.nextInt(ALPHABET.length)] })
        code = fresh
        codeMadeAt = clock()
        failures = 0
        return fresh
    }

    @Synchronized
    fun pair(given: String): PairResult {
        if (paired) return PairResult.Closed
        if (clock() < lockedUntil) return PairResult.Locked
        val expected = currentCode() ?: return PairResult.Closed
        val typed = given.uppercase().filter { it != ' ' && it != '-' }
        if (!constantEquals(sha256(typed), sha256(expected))) {
            failures++
            if (failures >= MAX_ATTEMPTS) {
                lockedUntil = clock() + LOCK_MS
                newCode()
                return PairResult.Locked
            }
            return PairResult.WrongCode
        }
        val token = ByteArray(32).also(random::nextBytes).toHex()
        store.save(sha256(token))
        code = null
        return PairResult.Paired(token)
    }

    @Synchronized
    fun accepts(token: String): Boolean {
        val stored = store.load() ?: return false
        return constantEquals(sha256(token), stored)
    }

    @Synchronized
    fun unpair() {
        store.save(null)
        code = null
    }

    companion object {
        const val ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
        const val CODE_LENGTH = 8
        const val CODE_LIFE_MS = 10 * 60_000L
        const val MAX_ATTEMPTS = 5
        const val LOCK_MS = 30_000L

        private fun constantEquals(a: String, b: String) = MessageDigest.isEqual(a.toByteArray(), b.toByteArray())
        private fun sha256(text: String) = MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).toHex()
        private fun ByteArray.toHex() = joinToString("") { "%02x".format(it) }
    }
}
