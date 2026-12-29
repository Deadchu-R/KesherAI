package dev.kesherai.tv

import android.app.Activity
import java.security.KeyStore

/** The receiver lives and dies with this screen: started in onStart, stopped in onStop. No service. */
class MainActivity : Activity() {
    private var server: FCastTlsServer? = null
    private var nsd: FCastNsd? = null

    override fun onStart() {
        super.onStart()
        val ks = KeyStore.getInstance("AndroidKeyStore")
        ks.load(null)
        val s = FCastTlsServer(ks, CharArray(0), onChunk = { /* hand to the player */ })
        s.start()
        server = s
        val n = FCastNsd(this)
        n.register("Kesher TV", s.fingerprint("kesher-tv"))
        nsd = n
    }

    override fun onStop() {
        nsd?.unregister()
        nsd = null
        server?.stop()
        server = null
        super.onStop()
    }
}
