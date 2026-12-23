package com.rongos.ha

import android.app.Application
import android.util.Log
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 应用入口。
 *
 * 这里只做三件事：崩溃记录、配置初始化、把上一次的崩溃回读出来给界面显示。
 * 全部为我们自己实现，不依赖任何第三方崩溃收集服务。
 */
class App : Application() {

    override fun onCreate() {
        super.onCreate()
        instance = this
        Prefs.init(this)
        installCrashHandler()
    }

    private fun installCrashHandler() {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            runCatching {
                val sw = StringWriter()
                throwable.printStackTrace(PrintWriter(sw))
                val stamp = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
                val text = buildString {
                    appendLine("时间: $stamp")
                    appendLine("机型: ${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}")
                    appendLine("系统: Android ${android.os.Build.VERSION.RELEASE}")
                    appendLine("线程: ${thread.name}")
                    appendLine("----")
                    append(sw.toString())
                }
                crashFile().writeText(text)
            }
            Log.e("RongOS", "崩溃", throwable)
            previous?.uncaughtException(thread, throwable)
        }
    }

    companion object {
        lateinit var instance: App
            private set

        fun crashFile(): File = File(instance.filesDir, "last-crash.log")

        /** 读出上次崩溃，读完就删，避免每次启动都弹 */
        fun takeLastCrash(): String? {
            val f = crashFile()
            if (!f.exists()) return null
            val text = runCatching { f.readText() }.getOrNull()
            f.delete()
            return text?.takeIf { it.isNotBlank() }
        }
    }
}
