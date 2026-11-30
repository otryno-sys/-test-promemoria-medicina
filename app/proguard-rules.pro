# Mantieni i metodi esposti a JavaScript nella WebView
-keepclassmembers class com.unpassoallavolta.app.MainActivity$AndroidBridge {
    @android.webkit.JavascriptInterface <methods>;
}
