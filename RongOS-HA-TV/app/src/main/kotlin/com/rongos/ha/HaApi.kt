package com.rongos.ha

import android.os.Build
import android.os.Handler
import android.os.Looper
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.FormBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Home Assistant 通信层（自研，不引官方 SDK）。
 *
 * 只依赖 HA 公开的 HTTP / WebSocket 协议：
 *   POST /auth/login_flow → 提交账号密码 → POST /auth/token 换 access_token
 *   POST /api/webhook/<接入密钥>  ← 上报到我们自己的 RongOS 设备集成
 *   WS   /api/websocket  → 认证后订阅 rongos_command 事件
 */
object HaApi {

    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    private val json = "application/json".toMediaType()

    private val main = Handler(Looper.getMainLooper())

    class LoginError(message: String) : Exception(message)

    /** 登录：拿 access_token + refresh_token，并写回本地 */
    fun login(server: String, username: String, password: String, onResult: (Throwable?) -> Unit) {
        Thread {
            try {
                val base = normalize(server)
                val clientId = "$base/"
                val start = postJson("$base/auth/login_flow", JSONObject().apply {
                    put("client_id", clientId)
                    put("handler", org.json.JSONArray().put("homeassistant").put(JSONObject()))
                    put("redirect_uri", "$base/?auth_callback=1")
                })
                val flowId = start.optString("flow_id")
                if (flowId.isEmpty()) throw LoginError("这个地址不像 Home Assistant")

                val step = postJson("$base/auth/login_flow/$flowId", JSONObject().apply {
                    put("client_id", clientId)
                    put("username", username)
                    put("password", password)
                })
                when (step.optString("type")) {
                    "mfa" -> throw LoginError("账号开启了二次验证（MFA），请先在浏览器登录一次，或在 HA 设置里临时关闭 MFA 后重试")
                    "create_entry" -> Unit
                    else -> throw LoginError("用户名或密码不对")
                }

                val token = postForm("$base/auth/token", mapOf(
                    "grant_type" to "authorization_code",
                    "code" to step.optString("result"),
                    "client_id" to clientId,
                ))
                val access = token.optString("access_token")
                if (access.isEmpty()) {
                    val desc = token.optString("error_description").ifBlank { token.optString("error") }
                    throw LoginError(desc.ifBlank { "没换到访问令牌" })
                }

                Prefs.server = base
                Prefs.username = username
                Prefs.tokens = JSONObject().apply {
                    put("access_token", access)
                    put("refresh_token", token.optString("refresh_token"))
                    put("expires_in", token.optLong("expires_in", 1800))
                    put("obtained_at", System.currentTimeMillis())
                    put("client_id", clientId)
                }
                // 未手填密钥时，登录后自动配对：登记画像、拿回 webhookId
                if (Prefs.webhookId.isEmpty()) register(base, access)
                main.post { onResult(null) }
            } catch (e: Throwable) {
                main.post { onResult(e) }
            }
        }.start()
    }

    /** 令牌过期自动续，续不上返回 null（调用方转登录页） */
    fun ensureToken(onToken: (String?) -> Unit) {
        val tokens = Prefs.tokens
        if (tokens == null) {
            onToken(null)
            return
        }
        val age = (System.currentTimeMillis() - tokens.optLong("obtained_at")) / 1000
        if (age < tokens.optLong("expires_in", 1800) - 120) {
            onToken(tokens.optString("access_token"))
            return
        }
        Thread {
            val refreshed = runCatching {
                val res = postForm("${Prefs.server}/auth/token", mapOf(
                    "grant_type" to "refresh_token",
                    "refresh_token" to tokens.optString("refresh_token"),
                    "client_id" to tokens.optString("client_id", Prefs.server + "/"),
                ))
                val access = res.optString("access_token")
                if (access.isEmpty()) null else {
                    val next = JSONObject(tokens.toString())
                    next.put("access_token", access)
                    next.put("refresh_token", res.optString("refresh_token", tokens.optString("refresh_token")))
                    next.put("expires_in", res.optLong("expires_in", 1800))
                    next.put("obtained_at", System.currentTimeMillis())
                    Prefs.tokens = next
                    access
                }
            }.getOrNull()
            main.post { onToken(refreshed) }
        }.start()
    }

    /** 上报到 RongOS 设备集成（type=tv），让电视在 HA 里是一台独立设备 */
    fun report(sensors: JSONObject, onDone: (Boolean) -> Unit) {
        val webhook = Prefs.webhookId
        if (webhook.isEmpty()) {
            onDone(false)
            return
        }
        ensureToken { token ->
            if (token == null) {
                onDone(false)
                return@ensureToken
            }
            Thread {
                val ok = runCatching {
                    val payload = JSONObject().apply {
                        put("device_id", Prefs.deviceId())
                        put("name", deviceName())
                        put("type", "tv")
                        put("manufacturer", brand())
                        put("model", Build.MODEL ?: "Android TV")
                        put("sw_version", "${Build.VERSION.RELEASE} / ${Prefs.server}")
                        put("ts", System.currentTimeMillis() / 1000)
                        put("sensors", sensors)
                    }
                    val req = Request.Builder()
                        .url("${Prefs.server}/api/webhook/$webhook")
                        .header("Authorization", "Bearer $token")
                        .post(payload.toString().toRequestBody(json))
                        .build()
                    client.newCall(req).execute().use { it.isSuccessful }
                }.getOrDefault(false)
                main.post { onDone(ok) }
            }.start()
        }
    }

    /** 长连接订阅命令事件；断线 5 秒后自己重连 */
    fun listenCommands(onAction: (JSONObject) -> Unit): WebSocket? {
        val token = Prefs.tokens?.optString("access_token") ?: return null
        val wsUrl = Prefs.server.replaceFirst("http", "ws") + "/api/websocket"
        val request = Request.Builder().url(wsUrl).build()
        return client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send("""{"type":"auth","access_token":"$token"}""")
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                runCatching {
                    val msg = JSONObject(text)
                    when (msg.optString("type")) {
                        "auth_ok" -> webSocket.send(
                            """{"id":1,"type":"subscribe_events","event_type":"rongos_command"}"""
                        )
                        "auth_invalid" -> webSocket.close(4001, "auth")
                        "event" -> {
                            val event = msg.optJSONObject("event") ?: return@runCatching
                            if (event.optString("event_type") == "rongos_command") {
                                event.optJSONObject("data")?.let { data ->
                                    val target = data.optString("target").lowercase()
                                    val deviceId = data.optString("device_id")
                                    val mine = listOf(
                                        deviceName().lowercase(),
                                        Prefs.deviceId(),
                                        Build.MODEL.lowercase()
                                    )
                                    if (target.isEmpty() || mine.any { it == target || it == deviceId }) {
                                        main.post { onAction(data) }
                                    }
                                }
                            }
                        }
                    }
                }.onFailure { }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                main.postDelayed({ listenCommands(onAction) }, 5000)
            }
        })
    }

    fun normalize(server: String): String {
        var s = server.trim()
        if (s.isEmpty()) throw LoginError("请填写服务器地址")
        if (!s.startsWith("http://", true) && !s.startsWith("https://", true)) s = "http://$s"
        return s.trimEnd('/')
    }

    /** 登录后自动配对：登记设备画像到 RongOS 集成，回写 webhookId；未装集成则降级 */
    private fun register(base: String, accessToken: String) {
        runCatching {
            val payload = JSONObject().apply {
                put("device_id", Prefs.deviceId())
                put("name", deviceName())
                put("type", "tv")
                put("manufacturer", brand())
                put("model", Build.MODEL ?: "Android TV")
                put("sw_version", Build.VERSION.RELEASE)
                put("os", "android")
                put("arch", Build.SUPPORTED_ABIS.firstOrNull() ?: "arm64")
                put("has_display", true)
                put("app_version", "2026.1.5")
                put("ts", System.currentTimeMillis() / 1000)
            }
            val req = Request.Builder()
                .url("$base/api/rongos/register")
                .header("Authorization", "Bearer $accessToken")
                .post(payload.toString().toRequestBody(json))
                .build()
            client.newCall(req).execute().use { res ->
                if (res.isSuccessful) {
                    val text = res.body?.string().orEmpty()
                    val obj = if (text.isBlank()) JSONObject() else JSONObject(text)
                    val wh = obj.optString("webhook_id")
                    if (wh.isNotEmpty()) Prefs.webhookId = wh
                }
            }
        }
    }

    private fun postJson(url: String, body: JSONObject): JSONObject {
        val req = Request.Builder()
            .url(url)
            .post(body.toString().toRequestBody(json))
            .build()
        client.newCall(req).execute().use { res ->
            val text = res.body?.string().orEmpty()
            return if (text.isBlank()) JSONObject() else JSONObject(text)
        }
    }

    /** /auth/token 必须是表单编码，发 JSON 会被 HA 判成 400 invalid_request */
    private fun postForm(url: String, fields: Map<String, String>): JSONObject {
        val fb = FormBody.Builder()
        for ((k, v) in fields) fb.add(k, v)
        val req = Request.Builder().url(url).post(fb.build()).build()
        client.newCall(req).execute().use { res ->
            val text = res.body?.string().orEmpty()
            return if (text.isBlank()) JSONObject() else JSONObject(text)
        }
    }

    fun brand(): String {
        val raw = (Build.MANUFACTURER ?: "").trim()
        return when {
            raw.equals("xiaomi", true) -> "Xiaomi"
            raw.equals("hisense", true) -> "Hisense"
            raw.equals("tcl", true) -> "TCL"
            raw.equals("skyworth", true) -> "Skyworth"
            raw.equals("changhong", true) -> "Changhong"
            raw.equals("konka", true) -> "Konka"
            raw.equals("coocaa", true) -> "Coocaa"
            raw.equals("sony", true) -> "Sony"
            raw.equals("huawei", true) || raw.equals("honor", true) -> "Huawei"
            raw.isEmpty() -> "Android TV"
            else -> raw.replaceFirstChar { it.uppercase() }
        }
    }

    fun deviceName(): String {
        val model = Build.MODEL ?: "Android TV"
        return if (model.startsWith(brand(), true)) model else "${brand()} $model"
    }
}
