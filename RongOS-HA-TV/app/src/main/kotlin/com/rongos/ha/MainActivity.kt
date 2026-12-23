package com.rongos.ha

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.media.AudioManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import okhttp3.WebSocket
import org.json.JSONObject

/**
 * 唯一的界面：没登录就是登录页，登录了就是全屏面板。
 *
 * 面板本身直接加载 Home Assistant 自己的前端，所以界面和原版一模一样；
 * 遥控器导航、输入法唤起、语音入口都是我们在这里自己实现，不借用任何官方 App 的代码。
 */
class MainActivity : Activity() {

    private lateinit var root: FrameLayout
    private var web: WebView? = null
    private var socket: WebSocket? = null
    private val main = Handler(Looper.getMainLooper())
    private var reportTask: Runnable? = null
    // 面板首次装载时把登录态写进 localStorage，写完立刻重载一次，
    // 保证前端启动读到的就是已登录状态（只做一次，不会循环）
    private var hydrated = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.setBackgroundDrawableResource(android.R.color.black)
        root = FrameLayout(this)
        root.setBackgroundColor(Color.parseColor("#111111"))
        setContentView(root)

        App.takeLastCrash()?.let { crash ->
            Toast.makeText(this, "上次异常已记录：\n" + crash.take(300), Toast.LENGTH_LONG).show()
        }

        showStartScreen()
    }

    private fun showStartScreen() {
        if (Prefs.tokens == null || Prefs.server.isEmpty()) {
            showLogin()
        } else {
            startPanel()
        }
    }

    // ---------------------------------------------------------------- 登录页

    private fun showLogin() {
        detachWeb()
        val wrap = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(60), dp(36), dp(60), dp(36))
            setBackgroundColor(Color.parseColor("#111111"))
        }

        val title = TextView(this).apply {
            text = "Home Assistant"
            textSize = 26f
            setTextColor(Color.parseColor("#E1E1E1"))
            gravity = Gravity.CENTER
        }
        val sub = TextView(this).apply {
            text = "电视全屏客户端 · 服务器地址 + 用户名 + 密码"
            textSize = 13f
            setTextColor(Color.parseColor("#9B9B9B"))
            gravity = Gravity.CENTER
        }

        val server = field("http://homeassistant.local:8123", Prefs.server).apply { isFocusable = true }
        val user = field("用户名", Prefs.username)
        val pass = field("密码", "").apply { inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD }
        val webhook = field("设备接入密钥（可选 · 留空自动配对）", Prefs.webhookId)

        val autostart = CheckBox(this).apply {
            text = "开机自动启动（当作电视桌面用）"
            isChecked = Prefs.autostart
            setTextColor(Color.parseColor("#9B9B9B"))
            buttonTintList = android.content.res.ColorStateList.valueOf(Color.parseColor("#41BDF5"))
            isFocusable = true
        }

        val msg = TextView(this).apply {
            textSize = 13f
            setTextColor(Color.parseColor("#FF7A7A"))
            gravity = Gravity.CENTER
            minHeight = dp(22)
        }

        val go = Button(this).apply {
            text = "登录"
            textSize = 15f
            setBackgroundColor(Color.parseColor("#41BDF5"))
            setTextColor(Color.parseColor("#06222E"))
            isFocusable = true
        }

        val hint = TextView(this).apply {
            text = "遥控器：方向键移动 · OK 确认 · 返回键退出输入"
            textSize = 11f
            setTextColor(Color.parseColor("#6D6D6D"))
            gravity = Gravity.CENTER
        }

        wrap.addView(title)
        wrap.addView(sub, lp(top = 6, bottom = 24))
        wrap.addView(server, lp(widthMatch = true))
        wrap.addView(user, lp(widthMatch = true, top = 12))
        wrap.addView(pass, lp(widthMatch = true, top = 12))
        wrap.addView(webhook, lp(widthMatch = true, top = 12))
        wrap.addView(autostart, lp(widthMatch = true, top = 14))
        wrap.addView(msg, lp(widthMatch = true, top = 10))
        wrap.addView(go, lp(widthMatch = true, top = 8, height = 46))
        wrap.addView(hint, lp(widthMatch = true, top = 16))

        go.setOnClickListener {
            val s = server.text.toString()
            val u = user.text.toString()
            val p = pass.text.toString()
            if (s.isBlank() || u.isBlank() || p.isBlank()) {
                msg.text = "服务器地址、用户名、密码都要填"
                return@setOnClickListener
            }
            msg.text = ""
            go.isEnabled = false
            go.text = "正在连接…"
            Prefs.webhookId = webhook.text.toString().trim()
            Prefs.autostart = autostart.isChecked
            HaApi.login(s, u, p) { err ->
                go.isEnabled = true
                go.text = "登录"
                if (err != null) {
                    msg.text = err.message ?: "登录失败"
                } else {
                    startPanel()
                }
            }
        }

        root.removeAllViews()
        root.addView(wrap, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        server.requestFocus()
    }

    private fun field(placeholder: String, value: String): EditText = EditText(this).apply {
        hint = placeholder
        setText(value)
        textSize = 15f
        setTextColor(Color.parseColor("#E1E1E1"))
        setHintTextColor(Color.parseColor("#6B6B6B"))
        setSingleLine(true)
        background = android.graphics.drawable.GradientDrawable().apply {
            setColor(Color.parseColor("#1C1C1C"))
            cornerRadius = dp(8).toFloat()
        }
        setPadding(dp(14), dp(12), dp(14), dp(12))
        isFocusable = true
        isFocusableInTouchMode = true
        // 电视上点中/聚焦输入框就主动叫出系统自带输入法，不依赖触摸
        setOnClickListener { showIme(this) }
        setOnFocusChangeListener { _, hasFocus -> if (hasFocus) showIme(this) }
    }

    private fun showIme(target: View) {
        val imm = getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager
        imm.showSoftInput(target, InputMethodManager.SHOW_FORCED)
    }

    // ---------------------------------------------------------------- 面板

    @SuppressLint("SetJavaScriptEnabled")
    private fun startPanel() {
        detachWeb()
        val view = try {
            WebView(this)
        } catch (t: Throwable) {
            showFatal("这台电视没有可用的网页组件（WebView），无法显示面板。请升级系统 WebView 后重试。")
            return
        }
        view.setBackgroundColor(Color.parseColor("#111111"))
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
            cacheMode = WebSettings.LOAD_DEFAULT
            userAgentString = userAgentString.replace("; wv", "")
        }
        view.isFocusable = true
        view.isFocusableInTouchMode = true
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
                // 外部链接不在面板里开，交给系统浏览器，避免面板被导航走
                val host = request.url.host ?: return false
                val local = runCatching { android.net.Uri.parse(Prefs.server).host }.getOrNull()
                return if (local != null && host != local) {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, request.url)) }
                    true
                } else false
            }

            override fun onPageFinished(v: WebView, url: String) {
                super.onPageFinished(v, url)
                injectTokens(v)
                if (!hydrated && Prefs.tokens != null) {
                    hydrated = true
                    v.loadUrl(url)
                    return
                }
                injectTvLayer(v)
            }
        }
        view.webChromeClient = object : WebChromeClient() {
            // HA 的语音输入要用麦克风：直接放行，电视上没有别的授权入口
            override fun onPermissionRequest(request: android.webkit.PermissionRequest) {
                request.grant(request.resources)
            }
        }

        root.removeAllViews()
        root.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        web = view

        HaApi.ensureToken { token ->
            if (token == null) {
                Prefs.tokens = null
                showLogin()
                return@ensureToken
            }
            view.loadUrl(Prefs.server + "/lovelace/0?kiosk")
        }

        view.requestFocus()
        startReporting()
        connectCommands()
    }

    private fun injectTokens(view: WebView) {
        val tokens = Prefs.tokens ?: return
        val payload = JSONObject().apply {
            put("access_token", tokens.optString("access_token"))
            put("token_type", "Bearer")
            put("refresh_token", tokens.optString("refresh_token"))
            put("expires_in", tokens.optLong("expires_in", 1800))
            put("hassUrl", Prefs.server)
            put("clientId", tokens.optString("client_id", Prefs.server + "/"))
            put("expires", System.currentTimeMillis() + tokens.optLong("expires_in", 1800) * 1000)
        }
        val js = "try{localStorage.setItem('hassTokens', ${JSONObject.quote(payload.toString())});}catch(e){};true;"
        view.evaluateJavascript(js, null)
    }

    private fun injectTvLayer(view: WebView) {
        val script = runCatching {
            assets.open("tv-layer.js").bufferedReader().use { it.readText() }
        }.getOrNull() ?: return
        // 电视普遍有 2%~4% 的画面裁切，这里按品牌给一点安全边距
        val overscan = when (HaApi.brand()) {
            "Hisense", "Coocaa", "Changhong", "Konka", "Skyworth" -> "3.5"
            "TCL", "Haier", "Xiaomi" -> "3"
            "Sony", "Samsung" -> "2"
            else -> "2.5"
        }
        view.evaluateJavascript(script.replace("__OVERSCAN_PERCENT__", overscan), null)
    }

    // ---------------------------------------------------------------- 遥控器

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (web == null) return super.onKeyDown(keyCode, event)
        val js: String? = when (keyCode) {
            KeyEvent.KEYCODE_DPAD_UP -> "window.__haTv&&window.__haTv.move('up')"
            KeyEvent.KEYCODE_DPAD_DOWN -> "window.__haTv&&window.__haTv.move('down')"
            KeyEvent.KEYCODE_DPAD_LEFT -> "window.__haTv&&window.__haTv.move('left')"
            KeyEvent.KEYCODE_DPAD_RIGHT -> "window.__haTv&&window.__haTv.move('right')"
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER ->
                "window.__haTv&&window.__haTv.activate('native')"
            KeyEvent.KEYCODE_MENU -> "window.__haTv&&window.__haTv.activate('voice')"
            else -> null
        }
        if (js == null) return super.onKeyDown(keyCode, event)
        web?.evaluateJavascript(js) { result ->
            if (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER) {
                // 如果命中的是输入框，脚本会返回 editable，这里立刻拉起电视自带输入法
                if (result != null && result.contains("editable")) {
                    val imm = getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager
                    imm.showSoftInput(web, InputMethodManager.SHOW_FORCED)
                }
            }
        }
        return true
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
        if (web != null && (keyCode == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE || keyCode == KeyEvent.KEYCODE_HEADSETHOOK)) {
            openVoice()
            return true
        }
        return super.onKeyUp(keyCode, event)
    }

    private fun openVoice() {
        web?.loadUrl(Prefs.server + "/lovelace/0?conversation=1")
    }

    override fun onBackPressed() {
        // 返回键：页面能后退就后退，退到头就回面板首页，绝不退出应用（当桌面用）
        val view = web
        if (view != null && view.canGoBack()) {
            view.goBack()
        } else {
            web?.loadUrl(Prefs.server + "/lovelace/0?kiosk")
        }
    }

    // ---------------------------------------------------------------- 上报与命令

    private fun startReporting() {
        stopReporting()
        val am = getSystemService(AUDIO_SERVICE) as AudioManager
        val task = object : Runnable {
            override fun run() {
                val sensors = JSONObject().apply {
                    put("online", JSONObject().put("value", "online"))
                    put("volume", JSONObject().put("value",
                        (am.getStreamVolume(AudioManager.STREAM_MUSIC) * 100 /
                            am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1))))
                    put("screen", JSONObject().put("value", if (isInteractive()) "on" else "off"))
                    put("app", JSONObject().put("value", "Home Assistant"))
                }
                HaApi.report(sensors) { }
                main.postDelayed(this, 30_000)
            }
        }
        reportTask = task
        main.postDelayed(task, 1_500)
    }

    private fun stopReporting() {
        reportTask?.let { main.removeCallbacks(it) }
        reportTask = null
    }

    private fun isInteractive(): Boolean {
        val pm = getSystemService(POWER_SERVICE) as android.os.PowerManager
        return pm.isInteractive
    }

    private fun connectCommands() {
        socket?.close(1000, "reconnect")
        socket = HaApi.listenCommands { data ->
            when (data.optString("action")) {
                "up" -> dispatch("up")
                "down" -> dispatch("down")
                "left" -> dispatch("left")
                "right" -> dispatch("right")
                "ok" -> dispatch("ok")
                "home" -> web?.loadUrl(Prefs.server + "/lovelace/0?kiosk")
                "back" -> onBackPressed()
                "volume_up" -> volume(AudioManager.ADJUST_RAISE)
                "volume_down" -> volume(AudioManager.ADJUST_LOWER)
                "mute" -> volume(AudioManager.ADJUST_TOGGLE_MUTE)
                "power" -> moveTaskToBack(true)
                "notify" -> runOnUiThread {
                    Toast.makeText(this, data.optString("message"), Toast.LENGTH_LONG).show()
                }
                else -> Unit
            }
        }
    }

    private fun dispatch(what: String) {
        val call = when (what) {
            "ok" -> "window.__haTv&&window.__haTv.activate('native')"
            else -> "window.__haTv&&window.__haTv.move('$what')"
        }
        runOnUiThread { web?.evaluateJavascript(call, null) }
    }

    private fun volume(direction: Int) {
        val am = getSystemService(AUDIO_SERVICE) as AudioManager
        am.adjustStreamVolume(AudioManager.STREAM_MUSIC, direction, AudioManager.FLAG_SHOW_UI)
    }

    // ---------------------------------------------------------------- 生命周期

    override fun onResume() {
        super.onResume()
        if (web == null && Prefs.tokens != null) startPanel()
    }

    override fun onPause() {
        super.onPause()
        stopReporting()
    }

    override fun onDestroy() {
        stopReporting()
        socket?.close(1000, "bye")
        detachWeb()
        super.onDestroy()
    }

    private fun detachWeb() {
        web?.let {
            root.removeView(it)
            it.destroy()
        }
        web = null
    }

    private fun showFatal(text: String) {
        detachWeb()
        val tv = TextView(this).apply {
            this.text = text
            textSize = 16f
            gravity = Gravity.CENTER
            setTextColor(Color.parseColor("#E1E1E1"))
            setPadding(dp(80), dp(40), dp(80), dp(40))
        }
        root.removeAllViews()
        root.addView(tv, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    private fun lp(widthMatch: Boolean = false, top: Int = 0, bottom: Int = 0, height: Int = -2): LinearLayout.LayoutParams {
        val w = if (widthMatch) ViewGroup.LayoutParams.MATCH_PARENT else ViewGroup.LayoutParams.WRAP_CONTENT
        return LinearLayout.LayoutParams(w, if (height > 0) dp(height) else ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(top)
            bottomMargin = dp(bottom)
        }
    }

    companion object {
        const val INPUT_METHOD_SERVICE = android.content.Context.INPUT_METHOD_SERVICE
        const val AUDIO_SERVICE = android.content.Context.AUDIO_SERVICE
        const val POWER_SERVICE = android.content.Context.POWER_SERVICE
    }
}
