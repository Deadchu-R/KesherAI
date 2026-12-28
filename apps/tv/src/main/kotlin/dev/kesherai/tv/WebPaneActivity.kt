package dev.kesherai.tv

import android.os.Bundle
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.appcompat.app.AppCompatActivity

/** DPR-normalized WebView pane: density clamped, initial scale 100, only http(s) and kesherai:// links. */
class WebPaneActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val web = WebView(this).apply {
            settings.apply {
                javaScriptEnabled = true
                useWideViewPort = true
                loadWithOverviewMode = true
                setSupportZoom(false)
                // Normalize density so the page lays out at the TV's physical pixels.
                setInitialScale(WebViewPane.initialScale())
            }
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, url: String): Boolean =
                    !WebViewPane.allowedUrl(url)
            }
            loadUrl(intent.getStringExtra("url")?.takeIf { WebViewPane.allowedUrl(it) } ?: "about:blank")
        }
        setContentView(web)
    }
}
