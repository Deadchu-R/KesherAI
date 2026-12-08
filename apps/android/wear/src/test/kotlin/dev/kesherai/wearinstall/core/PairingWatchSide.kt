package dev.kesherai.wearinstall.core

import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream

/** The watch's (adbd's) side of pairing, for tests only: Bob in SPAKE2, server names, same packet format. */
object PairingWatchSide {
    /**
     * Serves one pairing; returns the phone's key text (without padding), or null when the codes did not match
     * (then the caller hangs up, as adbd does).
     */
    fun serve(input: InputStream, output: OutputStream, code: String, exported: ByteArray, ownKey: ByteArray): ByteArray? {
        val spake = Spake2(Spake2.Role.BOB, Pairing.SERVER_NAME, Pairing.CLIENT_NAME)
        val theirMsg = Pairing.readPacket(input, Pairing.TYPE_SPAKE2)
        Pairing.writePacket(output, Pairing.TYPE_SPAKE2, spake.generateMessage(Pairing.concat(code.toByteArray(), exported), ByteArray(64) { 9 }))
        val gcm = Pairing.Gcm(Pairing.hkdf16(spake.processMessage(theirMsg)))
        val info = try { Pairing.readPacket(input, Pairing.TYPE_PEER_INFO) } catch (e: EOFException) { return null }
        val plain = gcm.open(info) ?: return null
        Pairing.writePacket(output, Pairing.TYPE_PEER_INFO, gcm.seal(Pairing.peerInfo(ownKey)))
        val end = (1 until plain.size).firstOrNull { plain[it] == 0.toByte() } ?: plain.size
        return plain.copyOfRange(1, end)
    }
}
