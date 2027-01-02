# ==========================================
# R8 / ProGuard Hardening (Anti-Debug / Anti-Decompile)
# ==========================================

# Strip all Log.* calls in release builds
-assumenosideeffects class android.util.Log {
    public static boolean isLoggable(java.lang.String, int);
    public static int v(...);
    public static int i(...);
    public static int w(...);
    public static int d(...);
    public static int e(...);
    public static int println(...);
}

# Flatten package names and obfuscate aggressively
-repackageclasses 'o'
-allowaccessmodification

# Hide original source file names; keep line numbers for Play Console crash mapping
-renamesourcefileattribute 'SourceFile'
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,LineNumberTable

# ==========================================
# Android System Entry Points (Protect from R8 Renaming)
# ==========================================
-keep class com.vineyard.vynaraPro.app.VynaraApp { *; }
-keep class com.vineyard.vynaraPro.app.MainActivity { *; }
-keep class com.vineyard.vynaraPro.app.VynaraServerService { *; }
-keep class com.vineyard.vynaraPro.app.VynaraAppFunctionService { *; }
-keep class com.vineyard.vynaraPro.app.BaseVynaraAppFunctionService { *; }
-keep class androidx.core.content.FileProvider { *; }

# ==========================================
# Jetpack AppFunctions 1.0.0 (API 36+)
# ==========================================
-keep class androidx.appfunctions.** { *; }
-keepclassmembers class * extends androidx.appfunctions.AppFunctionService { *; }
-keep @androidx.appfunctions.AppFunctionSerializable class * { *; }
-dontwarn androidx.appfunctions.**

# ==========================================
# Ktor CIO Embedded Server (Mode 2)
# ==========================================
-keep class io.ktor.** { *; }
-dontwarn io.ktor.**
-dontwarn org.slf4j.**
-dontwarn java.lang.management.**
-dontwarn javax.naming.**

# ==========================================
# OkHttp & Kotlinx Serialization
# ==========================================
-dontwarn okhttp3.**
-dontwarn okio.**
-keepclassmembers,allowobfuscation class * {
    @kotlinx.serialization.Serializable <fields>;
}
-keep,includedescriptorclasses class com.vineyard.vynaraPro.app.**$$serializer { *; }
-keepclassmembers class com.vineyard.vynaraPro.app.** {
    *** Companion;
}

# ==========================================
# AndroidX Security Crypto & WebKit
# ==========================================
-keep class androidx.security.crypto.** { *; }
-keep class com.google.crypto.tink.** { *; }
-dontwarn com.google.crypto.tink.**
-dontwarn androidx.security.crypto.**
-keep class androidx.webkit.** { *; }

# ==========================================
# Security / JNI Guard
# ==========================================
-keep class com.vineyard.vynaraPro.app.security.SecurityGuard { *; }
-keep class com.vineyard.vynaraPro.app.security.NativeBridge { *; }
-keepclasseswithmembernames,includedescriptorclasses class * {
    native <methods>;
}

# ==========================================
# WebView Bridge Keep Rules (Scoped Non-Secret APIs Only)
# ==========================================
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.vineyard.vynaraPro.app.MainActivity$VynaraNativeBridge { *; }
-keep class com.vineyard.vynaraPro.app.BuildStepQueue { *; }

# ==========================================
# Embedded ngrok Go Tunnel (tunnel.aar / gomobile)
# ==========================================
-keep class tunnel.** { *; }
-keep class go.** { *; }

# ==========================================
# Ktor CIO / Coroutines / kotlinx.io Runtime Preservation (Release APK Fix)
# ==========================================
-keep class io.ktor.** { *; }
-dontwarn io.ktor.**
-keep class kotlinx.io.** { *; }
-dontwarn kotlinx.io.**
-keep class kotlinx.coroutines.** { *; }
-dontwarn kotlinx.coroutines.**
-keepclassmembers class kotlinx.coroutines.** { *; }
-keep class org.slf4j.** { *; }
-dontwarn org.slf4j.**
