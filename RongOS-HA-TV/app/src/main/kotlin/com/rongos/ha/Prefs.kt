package com.rongos.ha

import android.content.Context
import android.provider.Settings
import org.json.JSONObject
import java.security.MessageDigest

/** 本地配置：服务器、令牌、接入密钥、设备身份。全部明文存私有目录，卸载即清。 */
object Prefs {

    private const val NAME = "rongos_ha"
    private lateinit var app: Context

    private const val K_SERVER = "server"
    private const val K_TOKENS = "tokens"
    private const val K_WEBHOOK = "webhook"
    private const val K_USER = "username"
    private const val K_AUTOSTART = "autostart"

    fun init(context: Context) {
        app = context.applicationContext
    }

    private fun sp() = app.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    var server: String
        get() = sp().getString(K_SERVER, "") ?: ""
        set(v) = sp().edit().putString(K_SERVER, v).apply()

    var username: String
        get() = sp().getString(K_USER, "") ?: ""
        set(v) = sp().edit().putString(K_USER, v).apply()

    var webhookId: String
        get() = sp().getString(K_WEBHOOK, "") ?: ""
        set(v) = sp().edit().putString(K_WEBHOOK, v).apply()

    var autostart: Boolean
        get() = sp().getBoolean(K_AUTOSTART, true)
        set(v) = sp().edit().putBoolean(K_AUTOSTART, v).apply()

    var tokens: JSONObject?
        get() = sp().getString(K_TOKENS, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
        set(v) {
            sp().edit().apply {
                if (v == null) remove(K_TOKENS) else putString(K_TOKENS, v.toString())
            }.apply()
        }

    /**
     * 设备 ID：优先用 ANDROID_ID，拿不到就用品牌+型号+序列号的哈希。
     * 这样重装应用不会变成一台新设备，HA 里不会堆一堆僵尸设备。
     */
    fun deviceId(): String {
        val androidId = runCatching {
            Settings.Secure.getString(app.contentResolver, Settings.Secure.ANDROID_ID)
        }.getOrNull()
        val seed = if (!androidId.isNullOrBlank() && androidId != "9774d56d682e549c") {
            androidId
        } else {
            listOf(android.os.Build.BRAND, android.os.Build.MODEL, android.os.Build.SERIAL).joinToString("|")
        }
        val digest = MessageDigest.getInstance("SHA-1").digest(seed.toByteArray())
        val hex = digest.joinToString("") { "%02x".format(it) }.take(12)
        return "rongos-tv-$hex"
    }
}
