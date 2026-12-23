package expo.modules.jojopdf

import android.content.Context
import android.graphics.fonts.SystemFonts
import android.os.Build
import androidx.annotation.Keep
import io.legere.pdfiumandroid.PdfiumCore
import java.io.File
import java.io.RandomAccessFile
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

internal object JojoPdfSystemFontInstaller {
  const val ROLE_SC_SERIF = 0
  const val ROLE_SC_SANS = 1
  const val ROLE_SC_SANS_BOLD = 2
  const val ROLE_TC_SERIF = 3
  const val ROLE_TC_SANS = 4
  const val ROLE_JP_SERIF = 5
  const val ROLE_JP_SANS = 6
  const val ROLE_KR_SERIF = 7
  const val ROLE_KR_SANS = 8

  private const val CHARSET_SHIFTJIS = 128
  private const val CHARSET_HANGEUL = 129
  private const val CHARSET_GB2312 = 134
  private const val CHARSET_CHINESEBIG5 = 136
  private const val FULL_CJK_FONT_MIN_BYTES = 2L * 1024L * 1024L

  private val installed = AtomicBoolean(false)
  private val nativeLoaded = AtomicBoolean(false)

  data class DiscoveredCjkFace(
    val path: String,
    val ttcIndex: Int,
    val isSerif: Boolean,
    val weight: Int,
    val region: String, // "SC", "TC", "JP", "KR", or "CJK"
    val score: Int,
  )

  private fun ensureNativeLibraryLoaded(): Boolean {
    if (nativeLoaded.get()) return true
    return synchronized(this) {
      if (nativeLoaded.get()) return true
      runCatching {
        System.loadLibrary("jojopdf_sysfont")
        nativeLoaded.set(true)
        true
      }.getOrDefault(false)
    }
  }

  /**
   * Must be invoked after [PdfiumCore] has been constructed at least once so `libpdfium.so`
   * and `FPDF_InitLibrary()` are already active in this process.
   */
  fun ensureInstalled(context: Context, pdfiumCore: PdfiumCore? = null) {
    if (installed.get()) return
    synchronized(this) {
      if (installed.get()) return
      runCatching {
        // Ensure PdfiumCore static initializer & FPDF_InitLibrary() have executed.
        @Suppress("UNUSED_VARIABLE")
        val core = pdfiumCore ?: PdfiumCore(context.applicationContext)
        if (!ensureNativeLibraryLoaded()) return

        val slots = selectSystemCjkRoles()
        if (slots.isEmpty()) return

        val count = slots.size
        val roles = IntArray(count)
        val paths = arrayOfNulls<String>(count)
        val ttcIndices = IntArray(count)
        val charsets = IntArray(count)
        val faceNames = arrayOfNulls<String>(count)

        slots.entries.forEachIndexed { idx, (role, spec) ->
          roles[idx] = role
          paths[idx] = spec.first.path
          ttcIndices[idx] = spec.first.ttcIndex
          charsets[idx] = spec.second
          faceNames[idx] = "JojoCJK-$role-${File(spec.first.path).name}#${spec.first.ttcIndex}"
        }

        @Suppress("UNCHECKED_CAST")
        val ok = nativeInstallCjkFonts(
          roles,
          paths as Array<String>,
          ttcIndices,
          charsets,
          faceNames as Array<String>,
        )
        if (ok) {
          installed.set(true)
        }
      }
    }
  }

  internal fun selectSystemCjkRoles(extraDirs: List<File> = emptyList()): Map<Int, Pair<DiscoveredCjkFace, Int>> {
    val candidates = ArrayList<DiscoveredCjkFace>(32)

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      runCatching {
        for (font in SystemFonts.getAvailableFonts()) {
          val file = font.file ?: continue
          if (!file.isFile || !file.canRead() || file.length() < 1024L) continue
          val locales = font.localeList.toLanguageTags().lowercase(Locale.ROOT)
          val fileNameLower = file.name.lowercase(Locale.ROOT)
          val region = when {
            "zh-hans" in locales || "zh-cn" in locales || "zh-sg" in locales -> "SC"
            "zh-hant" in locales || "zh-tw" in locales || "zh-hk" in locales || "zh-mo" in locales -> "TC"
            "ja" in locales -> "JP"
            "ko" in locales -> "KR"
            isLikelyCjkFontFilename(fileNameLower) -> ""
            else -> continue
          }
          if (region.isNotEmpty()) {
            val isSerif = isSerifFilename(fileNameLower)
            val weight = font.style.weight
            val sizeBonus = if (file.length() >= FULL_CJK_FONT_MIN_BYTES) 100 else 0
            val baseScore = (if ("noto" in fileNameLower || "sourcehan" in fileNameLower) 100 else 80) + sizeBonus
            candidates.add(
              DiscoveredCjkFace(
                path = file.absolutePath,
                ttcIndex = font.ttcIndex.coerceAtLeast(0),
                isSerif = isSerif,
                weight = weight,
                region = region,
                score = baseScore,
              ),
            )
          }
        }
      }
    }

    val fontDirs = buildList {
      addAll(extraDirs)
      add(File("/system/fonts"))
      add(File("/apex/com.android.i18n/fonts"))
      add(File("/product/fonts"))
      add(File("/system/product/fonts"))
    }

    val seenFiles = HashSet<String>()
    for (dir in fontDirs) {
      val files = dir.listFiles() ?: continue
      for (file in files) {
        if (!file.isFile || !file.canRead() || file.length() < 1024L) continue
        val lower = file.name.lowercase(Locale.ROOT)
        if (!hasFontExtension(lower)) continue
        if (!isLikelyCjkFontFilename(lower) && file.length() < FULL_CJK_FONT_MIN_BYTES) continue
        val canonical = runCatching { file.canonicalPath }.getOrDefault(file.absolutePath)
        if (!seenFiles.add(canonical)) continue
        candidates.addAll(inspectSfntFileFaces(file))
      }
    }

    if (candidates.isEmpty()) return emptyMap()

    fun pickBest(
      region: String,
      wantSerif: Boolean,
      wantBold: Boolean = false,
    ): DiscoveredCjkFace? {
      return candidates
        .filter { it.region == region || it.region == "CJK" }
        .maxByOrNull { face ->
          var s = face.score
          if (face.region == region) s += 50
          if (face.isSerif == wantSerif) s += 40
          val isBold = face.weight >= 600
          if (wantBold) {
            s += if (isBold) 30 else -10
          } else {
            s += if (face.weight in 350..500) 25 else if (!isBold) 15 else -15
          }
          s
        }
    }

    val result = LinkedHashMap<Int, Pair<DiscoveredCjkFace, Int>>()
    pickBest("SC", wantSerif = true)?.let { result[ROLE_SC_SERIF] = it to CHARSET_GB2312 }
    pickBest("SC", wantSerif = false)?.let { result[ROLE_SC_SANS] = it to CHARSET_GB2312 }
    pickBest("SC", wantSerif = false, wantBold = true)?.let { result[ROLE_SC_SANS_BOLD] = it to CHARSET_GB2312 }
    pickBest("TC", wantSerif = true)?.let { result[ROLE_TC_SERIF] = it to CHARSET_CHINESEBIG5 }
    pickBest("TC", wantSerif = false)?.let { result[ROLE_TC_SANS] = it to CHARSET_CHINESEBIG5 }
    pickBest("JP", wantSerif = true)?.let { result[ROLE_JP_SERIF] = it to CHARSET_SHIFTJIS }
    pickBest("JP", wantSerif = false)?.let { result[ROLE_JP_SANS] = it to CHARSET_SHIFTJIS }
    pickBest("KR", wantSerif = true)?.let { result[ROLE_KR_SERIF] = it to CHARSET_HANGEUL }
    pickBest("KR", wantSerif = false)?.let { result[ROLE_KR_SANS] = it to CHARSET_HANGEUL }

    // Ensure SC Serif & SC Sans always have a fallback if any CJK face exists on device.
    val anyCjk = candidates.maxByOrNull { it.score }
    if (anyCjk != null) {
      if (ROLE_SC_SERIF !in result) result[ROLE_SC_SERIF] = (result[ROLE_SC_SANS]?.first ?: anyCjk) to CHARSET_GB2312
      if (ROLE_SC_SANS !in result) result[ROLE_SC_SANS] = (result[ROLE_SC_SERIF]?.first ?: anyCjk) to CHARSET_GB2312
    }
    return result
  }

  private fun hasFontExtension(lowerName: String): Boolean {
    return lowerName.endsWith(".ttc") || lowerName.endsWith(".ttf") || lowerName.endsWith(".otf")
  }

  private fun isLikelyCjkFontFilename(lowerName: String): Boolean {
    if (!hasFontExtension(lowerName)) {
      return false
    }
    return "cjk" in lowerName ||
      "sourcehan" in lowerName ||
      "droidsansfallback" in lowerName ||
      "misans" in lowerName ||
      "harmonyos" in lowerName ||
      "opposans" in lowerName ||
      "vivosans" in lowerName ||
      "honorsans" in lowerName ||
      "pingfang" in lowerName ||
      "simsun" in lowerName ||
      "simhei" in lowerName ||
      "notoserifsc" in lowerName ||
      "notosanssc" in lowerName
  }

  private fun isSerifFilename(lowerName: String): Boolean {
    return "serif" in lowerName ||
      "song" in lowerName ||
      "ming" in lowerName ||
      ("kai" in lowerName && "kaithi" !in lowerName)
  }

  internal fun inspectSfntFileFaces(file: File): List<DiscoveredCjkFace> {
    val out = ArrayList<DiscoveredCjkFace>(8)
    val lowerFile = file.name.lowercase(Locale.ROOT)
    val fileIsSerif = isSerifFilename(lowerFile)
    val sizeBonus = if (file.length() >= FULL_CJK_FONT_MIN_BYTES) 100 else 0
    val baseScore = when {
      "notoserifcjk" in lowerFile || "notosanscjk" in lowerFile -> 110
      "sourcehan" in lowerFile -> 105
      "droidsansfallback" in lowerFile -> 70
      else -> 65
    } + sizeBonus

    runCatching {
      RandomAccessFile(file, "r").use { raf ->
        val totalLen = raf.length()
        if (totalLen < 32L) return emptyList()
        val magic = raf.readInt()
        val faceOffsets: LongArray = if (magic == 0x74746366) { // 'ttcf'
          raf.skipBytes(4) // version
          val numFaces = raf.readInt()
          if (numFaces <= 0 || numFaces > 64) return emptyList()
          LongArray(numFaces) { raf.readInt().toLong() and 0xffffffffL }
        } else if (magic == 0x00010000 || magic == 0x4f54544f || magic == 0x74727565) {
          longArrayOf(0L)
        } else {
          return emptyList()
        }

        for (faceIdx in faceOffsets.indices) {
          val faceOffset = faceOffsets[faceIdx]
          if (faceOffset + 12L > totalLen) continue
          raf.seek(faceOffset + 4L)
          val numTables = raf.readUnsignedShort()
          if (numTables <= 0 || numTables > 128) continue
          if (faceOffset + 12L + numTables * 16L > totalLen) continue

          var nameOffset = 0L
          var nameLength = 0
          var os2Offset = 0L
          var os2Length = 0

          val dirBytes = ByteArray(numTables * 16)
          raf.seek(faceOffset + 12L)
          raf.readFully(dirBytes)

          for (t in 0 until numTables) {
            val base = t * 16
            val tag = readBeInt(dirBytes, base)
            val off = readBeInt(dirBytes, base + 8).toLong() and 0xffffffffL
            val len = readBeInt(dirBytes, base + 12)
            if (tag == 0x6e616d65) { // 'name'
              nameOffset = off
              nameLength = len
            } else if (tag == 0x4f532f32) { // 'OS/2'
              os2Offset = off
              os2Length = len
            }
          }

          var weight = 400
          var codePageRange1 = 0
          if (os2Offset > 0L && os2Length >= 6 && os2Offset + os2Length <= totalLen) {
            raf.seek(os2Offset + 4L)
            weight = raf.readUnsignedShort()
            if (os2Length >= 82) {
              raf.seek(os2Offset + 78L)
              codePageRange1 = raf.readInt()
            }
          }

          val namesJoined = if (nameOffset > 0L && nameLength in 6..65536 && nameOffset + nameLength <= totalLen) {
            extractAsciiAndUtf16Names(raf, nameOffset, nameLength).lowercase(Locale.ROOT)
          } else {
            lowerFile
          }

          val isSerif = fileIsSerif || "serif" in namesJoined || "song" in namesJoined || "ming" in namesJoined
          val region = when {
            "cjksc" in namesJoined || Regex("""\b(sc|chs|hans|cn)\b""").containsMatchIn(namesJoined) || "simplified" in namesJoined -> "SC"
            "cjktc" in namesJoined || "cjkhk" in namesJoined || Regex("""\b(tc|cht|hant|tw|hk)\b""").containsMatchIn(namesJoined) || "traditional" in namesJoined -> "TC"
            "cjkjp" in namesJoined || Regex("""\bjp\b""").containsMatchIn(namesJoined) -> "JP"
            "cjkkr" in namesJoined || Regex("""\bkr\b""").containsMatchIn(namesJoined) -> "KR"
            (codePageRange1 and (1 shl 18)) != 0 -> "SC"
            (codePageRange1 and (1 shl 20)) != 0 -> "TC"
            (codePageRange1 and (1 shl 17)) != 0 -> "JP"
            (codePageRange1 and (1 shl 19)) != 0 -> "KR"
            "droidsansfallback" in lowerFile || "misans" in lowerFile || "harmonyos" in lowerFile -> "CJK"
            else -> ""
          }

          if (region.isNotEmpty()) {
            out.add(
              DiscoveredCjkFace(
                path = file.absolutePath,
                ttcIndex = faceIdx,
                isSerif = isSerif,
                weight = weight.coerceIn(100, 900),
                region = region,
                score = baseScore,
              ),
            )
          }
        }
      }
    }
    return out
  }

  private fun extractAsciiAndUtf16Names(raf: RandomAccessFile, tableOffset: Long, tableLen: Int): String {
    val buf = ByteArray(tableLen)
    raf.seek(tableOffset)
    raf.readFully(buf)
    if (buf.size < 6) return ""
    val count = ((buf[2].toInt() and 0xff) shl 8) or (buf[3].toInt() and 0xff)
    val stringOffset = ((buf[4].toInt() and 0xff) shl 8) or (buf[5].toInt() and 0xff)
    val maxRecords = count.coerceAtMost((buf.size - 6) / 12).coerceAtMost(64)
    val sb = StringBuilder()
    for (i in 0 until maxRecords) {
      val pos = 6 + i * 12
      val platformId = ((buf[pos].toInt() and 0xff) shl 8) or (buf[pos + 1].toInt() and 0xff)
      val nameId = ((buf[pos + 6].toInt() and 0xff) shl 8) or (buf[pos + 7].toInt() and 0xff)
      if (nameId != 1 && nameId != 4 && nameId != 6 && nameId != 16) continue
      val len = ((buf[pos + 8].toInt() and 0xff) shl 8) or (buf[pos + 9].toInt() and 0xff)
      val off = stringOffset + (((buf[pos + 10].toInt() and 0xff) shl 8) or (buf[pos + 11].toInt() and 0xff))
      if (len <= 0 || off < 0 || off + len > buf.size) continue
      val decoded = if (platformId == 0 || platformId == 3) {
        String(buf, off, len, StandardCharsets.UTF_16BE)
      } else {
        String(buf, off, len, StandardCharsets.ISO_8859_1)
      }
      sb.append(decoded).append(' ')
    }
    return sb.toString()
  }

  private fun readBeInt(bytes: ByteArray, offset: Int): Int {
    return ((bytes[offset].toInt() and 0xff) shl 24) or
      ((bytes[offset + 1].toInt() and 0xff) shl 16) or
      ((bytes[offset + 2].toInt() and 0xff) shl 8) or
      (bytes[offset + 3].toInt() and 0xff)
  }

  @Keep
  @JvmStatic
  private external fun nativeInstallCjkFonts(
    roles: IntArray,
    paths: Array<String>,
    ttcIndices: IntArray,
    charsets: IntArray,
    faceNames: Array<String>,
  ): Boolean
}
