plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.unpassoallavolta.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.unpassoallavolta.app.experimental"
        minSdk = 26
        targetSdk = 36
        versionCode = 3204
        versionName = "2.32-test.4"
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        create("release") {
            val expStorePath = System.getenv("EXP_KEYSTORE_FILE")
            storeFile = if (!expStorePath.isNullOrBlank()) file(expStorePath) else file("../release.jks")
            storePassword = System.getenv("EXP_KEYSTORE_PASSWORD") ?: System.getenv("KEYSTORE_PASSWORD")
            keyAlias = System.getenv("EXP_KEY_ALIAS") ?: System.getenv("KEY_ALIAS")
            keyPassword = System.getenv("EXP_KEY_PASSWORD") ?: System.getenv("KEY_PASSWORD")
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.getByName("release")
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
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
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.biometric:biometric:1.1.0")
    implementation("androidx.webkit:webkit:1.11.0")
    implementation("com.android.billingclient:billing-ktx:8.0.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
