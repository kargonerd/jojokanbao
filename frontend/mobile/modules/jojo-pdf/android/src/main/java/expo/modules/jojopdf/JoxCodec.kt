package expo.modules.jojopdf

enum class PdfProtectionMode {
  PLAIN,
  JOX,
  LEGACY,
}

object JoxCodec {
  private const val JOX_SALT: Int = 0x4a4f5831 // "JOX1"
  private const val LEGACY_MASK_SEED: Int = 0x4a4f4a4f // "JOJO"
  private val PDF_MAGIC = byteArrayOf(0x25, 0x50, 0x44, 0x46, 0x2d) // "%PDF-"

  fun normalizeObjectKey(objectKey: String): String {
    return objectKey.replace('\\', '/').trimStart('/')
  }

  fun fnv1a(value: String): Int {
    var hash = -0x7ee3623b // 0x811c9dc5u.toInt()
    val bytes = value.toByteArray(Charsets.UTF_8)
    for (b in bytes) {
      hash = hash xor (b.toInt() and 0xff)
      hash *= 0x01000193
    }
    return hash
  }

  fun maskJoxByte(position: Long, objectSeed: Int): Int {
    var value = ((position.toInt()) + -0x61c88647) xor objectSeed xor JOX_SALT // 0x9e3779b9
    value = value xor (value ushr 16)
    value *= 0x7feb352d
    value = value xor (value ushr 15)
    value *= -0x7b935975 // 0x846ca68b
    value = value xor (value ushr 16)
    return value and 0xff
  }

  fun maskLegacyByte(position: Long): Int {
    var x = ((position.toInt()) + -0x61c88647) xor LEGACY_MASK_SEED
    x = (x xor (x ushr 16)) * 0x7feb352d
    x = (x xor (x ushr 15)) * -0x7b935975
    return (x xor (x ushr 16)) and 0xff
  }

  fun hasPdfMagic(bytes: ByteArray, length: Int = bytes.size): Boolean {
    if (length < PDF_MAGIC.size) return false
    for (i in PDF_MAGIC.indices) {
      if (bytes[i] != PDF_MAGIC[i]) return false
    }
    return true
  }

  fun transformJoxInPlace(bytes: ByteArray, objectKey: String, offset: Long, length: Int = bytes.size): ByteArray {
    val seed = fnv1a(normalizeObjectKey(objectKey))
    for (i in 0 until length) {
      bytes[i] = ((bytes[i].toInt() and 0xff) xor maskJoxByte(offset + i, seed)).toByte()
    }
    return bytes
  }

  fun transformLegacyInPlace(bytes: ByteArray, offset: Long, length: Int = bytes.size): ByteArray {
    for (i in 0 until length) {
      bytes[i] = ((bytes[i].toInt() and 0xff) xor maskLegacyByte(offset + i)).toByte()
    }
    return bytes
  }

  fun decodeInPlace(
    bytes: ByteArray,
    mode: PdfProtectionMode,
    joxObjectKey: String?,
    offset: Long,
    length: Int = bytes.size,
  ): ByteArray {
    return when (mode) {
      PdfProtectionMode.PLAIN -> bytes
      PdfProtectionMode.JOX -> transformJoxInPlace(bytes, joxObjectKey.orEmpty(), offset, length)
      PdfProtectionMode.LEGACY -> transformLegacyInPlace(bytes, offset, length)
    }
  }

  fun detectAndDecodeInitialChunk(
    rawFirstChunk: ByteArray,
    joxObjectKey: String?,
  ): Pair<PdfProtectionMode, ByteArray> {
    if (hasPdfMagic(rawFirstChunk)) {
      return PdfProtectionMode.PLAIN to rawFirstChunk.copyOf()
    }
    if (!joxObjectKey.isNullOrBlank()) {
      val joxCandidate = transformJoxInPlace(rawFirstChunk.copyOf(), joxObjectKey, 0L)
      if (hasPdfMagic(joxCandidate)) {
        return PdfProtectionMode.JOX to joxCandidate
      }
    }
    val legacyCandidate = transformLegacyInPlace(rawFirstChunk.copyOf(), 0L)
    if (hasPdfMagic(legacyCandidate)) {
      return PdfProtectionMode.LEGACY to legacyCandidate
    }
    throw IllegalStateException("CDN file is neither a plain PDF nor a JOJO protected PDF")
  }
}
