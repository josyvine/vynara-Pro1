package com.vineyard.vynaraPro.app.security

/**
 * JNI bridge for retrieving obfuscated service endpoints compiled into libvynarapro_native.so.
 * Falls back to XOR decoding in memory only when running in environments without the NDK binary.
 */
object NativeBridge {

    private val nativeLoaded: Boolean = try {
        System.loadLibrary("vynarapro_native")
        true
    } catch (_: UnsatisfiedLinkError) {
        false
    }

    private external fun nativeGetContactEndpoint(): String

    private val mask = byteArrayOf(0x3C, 0x7A, 0x55, 0xA9.toByte())
    private val encodedFallback = byteArrayOf(
        0x54, 0x0E, 0x21, 0xD9.toByte(),
        0x4F, 0x40, 0x7A, 0x86.toByte(),
        0x5A, 0x15, 0x27, 0xC4.toByte(),
        0x4F, 0x0A, 0x27, 0xCC.toByte(),
        0x59, 0x54, 0x3C, 0xC6.toByte(),
        0x13, 0x1C, 0x7A, 0xD1.toByte(),
        0x45, 0x00, 0x30, 0xC7.toByte(),
        0x50, 0x1B, 0x3A
    )

    fun getContactEndpoint(): String {
        return if (nativeLoaded) {
            try {
                nativeGetContactEndpoint()
            } catch (_: UnsatisfiedLinkError) {
                decodeFallback()
            }
        } else {
            decodeFallback()
        }
    }

    private fun decodeFallback(): String {
        val out = ByteArray(encodedFallback.size)
        for (i in encodedFallback.indices) {
            out[i] = (encodedFallback[i].toInt() xor mask[i and 3].toInt()).toByte()
        }
        return String(out, Charsets.UTF_8)
    }
}

/**
 * Lightweight input and security boundary helpers kept separate from WebView JS contexts.
 */
object SecurityGuard {
    fun escapeHtml(raw: String): String = buildString(raw.length) {
        for (ch in raw) {
            when (ch) {
                '&' -> append("&amp;")
                '<' -> append("&lt;")
                '>' -> append("&gt;")
                '"' -> append("&quot;")
                '\'' -> append("&#39;")
                else -> append(ch)
            }
        }
    }
}
