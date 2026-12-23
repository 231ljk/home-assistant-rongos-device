package com.rongos.ha

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * 开机自启：电视开机后直接把面板拉起来，像系统桌面一样在那儿。
 *
 * Android 10 以后后台启动 Activity 受限，这里全部包在 try 里，
 * 拉不起来也只是一次静默失败，绝不因此让应用崩溃。
 */
class BootReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (!Prefs.autostart) return
        val action = intent.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED &&
            action != "android.intent.action.QUICKBOOT_POWERON" &&
            action != Intent.ACTION_LOCKED_BOOT_COMPLETED
        ) {
            return
        }
        runCatching {
            context.startActivity(
                Intent(context, MainActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            )
        }.onFailure { Log.w("RongOS", "开机启动被系统拦下：${it.message}") }
    }
}
