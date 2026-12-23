plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.rongos.ha"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.rongos.ha.tv"
        minSdk = 23
        targetSdk = 34
        versionCode = 2026012201
        versionName = "2026.1.2"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("com.squareup.okhttp3:okhttp:5.3.2")
}
