package expo.modules.jojopdf

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.min

class JojoPdfNativeUnitTest {

  @get:Rule
  val tempFolder = TemporaryFolder()

  @Test
  fun joxCodecRoundTripsArbitraryOffsetsAndDetectsModes() {
    val objectKey = "content/newspapers/rmrb/items/1976/10/1976-10-09/assets/issue.pdf.jox"
    val plain = ByteArray(600 * 1024) { idx ->
      when (idx) {
        0 -> '%'.code.toByte()
        1 -> 'P'.code.toByte()
        2 -> 'D'.code.toByte()
        3 -> 'F'.code.toByte()
        4 -> '-'.code.toByte()
        else -> ((idx * 37 + 13) and 0xff).toByte()
      }
    }

    val masked = JoxCodec.transformJoxInPlace(plain.copyOf(), objectKey, 0L)
    val (detectedMode, firstDecoded) = JoxCodec.detectAndDecodeInitialChunk(
      masked.copyOfRange(0, 256 * 1024),
      objectKey,
    )
    assertEquals(PdfProtectionMode.JOX, detectedMode)
    assertArrayEquals(plain.copyOfRange(0, 256 * 1024), firstDecoded)

    val secondSliceOffset = 256L * 1024L
    val secondMasked = masked.copyOfRange(256 * 1024, 512 * 1024)
    val secondDecoded = JoxCodec.decodeInPlace(secondMasked, detectedMode, objectKey, secondSliceOffset)
    assertArrayEquals(plain.copyOfRange(256 * 1024, 512 * 1024), secondDecoded)

    val legacyMasked = JoxCodec.transformLegacyInPlace(plain.copyOfRange(0, 1024), 0L)
    val (legacyMode, legacyDecoded) = JoxCodec.detectAndDecodeInitialChunk(legacyMasked, null)
    assertEquals(PdfProtectionMode.LEGACY, legacyMode)
    assertArrayEquals(plain.copyOfRange(0, 1024), legacyDecoded)
  }

  @Test
  fun rangePdfSourceCachesBlocksAcrossReadsAndExportsFullPdf() {
    val objectKey = "content/newspapers/hq/items/1964/196419/assets/issue.pdf.jox"
    val totalSize = 620 * 1024
    val plain = ByteArray(totalSize) { idx ->
      when (idx) {
        0 -> '%'.code.toByte()
        1 -> 'P'.code.toByte()
        2 -> 'D'.code.toByte()
        3 -> 'F'.code.toByte()
        4 -> '-'.code.toByte()
        else -> ((idx * 19 + 5) and 0xff).toByte()
      }
    }
    val masked = JoxCodec.transformJoxInPlace(plain.copyOf(), objectKey, 0L)
    val rangeCalls = AtomicInteger(0)

    val fakeTransport = object : RangeHttpTransport {
      override fun fetchRange(url: String, begin: Long, endExclusive: Long): RangeHttpTransport.RangeResponse {
        rangeCalls.incrementAndGet()
        val start = begin.toInt()
        val end = min(endExclusive.toInt(), masked.size)
        val slice = masked.copyOfRange(start, end)
        return RangeHttpTransport.RangeResponse(
          statusCode = 206,
          contentRange = "bytes $start-${end - 1}/${masked.size}",
          contentLength = slice.size.toLong(),
          bytes = slice,
        )
      }

      override fun fetchHeadLength(url: String): Long = masked.size.toLong()

      override fun fetchFull(url: String): RangeHttpTransport.RangeResponse {
        throw AssertionError("Range transport should succeed without full fallback")
      }
    }

    val cacheDir = tempFolder.newFolder("pdf-blocks")
    val cache = JoxPdfBlockCache(cacheDir, transport = fakeTransport)
    val url = "https://blacknews.jojokanbao.cn/$objectKey?v=test"

    cache.openSource(url, objectKey).use { source ->
      assertEquals(totalSize.toLong(), source.length)
      assertEquals(1, rangeCalls.get())

      // Cross-boundary read spanning block 0 and block 1.
      val crossBuf = ByteArray(4096)
      val crossOffset = 256 * 1024 - 1024
      val readBytes = source.read(crossOffset.toLong(), crossBuf, crossBuf.size)
      assertEquals(crossBuf.size, readBytes)
      assertArrayEquals(plain.copyOfRange(crossOffset, crossOffset + crossBuf.size), crossBuf)
      assertEquals(2, rangeCalls.get())

      // Repeated read from already-fetched blocks hits cache with zero HTTP calls.
      val repeatBuf = ByteArray(2048)
      assertEquals(repeatBuf.size, source.read(128L, repeatBuf, repeatBuf.size))
      assertArrayEquals(plain.copyOfRange(128, 128 + repeatBuf.size), repeatBuf)
      assertEquals(2, rangeCalls.get())
    }

    // Full export reuses cached blocks 0 and 1, fetching only block 2.
    val exportedFile = File(tempFolder.root, "hq-196419.pdf")
    var finalLoaded = 0L
    val written = cache.exportFullPdf(url, objectKey, exportedFile) { loaded, _ ->
      finalLoaded = loaded
    }
    assertEquals(totalSize.toLong(), written)
    assertEquals(totalSize.toLong(), finalLoaded)
    assertArrayEquals(plain, exportedFile.readBytes())
    assertEquals(3, rangeCalls.get())
  }

  @Test
  fun rangePdfSourceFallsBackToFullFetchOnRangeNetworkErrorAndPropagatesBlockedHttpStatus() {
    val objectKey = "content/newspapers/ckxx/items/1976/09/1976-09-10/assets/issue.pdf.jox"
    val plain = "%PDF-1.7\n%FALLBACK\n%%EOF\n".toByteArray(Charsets.US_ASCII)
    val masked = JoxCodec.transformJoxInPlace(plain.copyOf(), objectKey, 0L)

    val fallbackTransport = object : RangeHttpTransport {
      override fun fetchRange(url: String, begin: Long, endExclusive: Long): RangeHttpTransport.RangeResponse {
        throw IOException("Range aborted by proxy")
      }

      override fun fetchHeadLength(url: String): Long? = null

      override fun fetchFull(url: String): RangeHttpTransport.RangeResponse {
        return RangeHttpTransport.RangeResponse(200, null, masked.size.toLong(), masked)
      }
    }

    val cache = JoxPdfBlockCache(tempFolder.newFolder("fallback"), transport = fallbackTransport)
    cache.openSource("https://blacknews.jojokanbao.cn/$objectKey", objectKey).use { source ->
      val out = ByteArray(plain.size)
      assertEquals(plain.size, source.read(0L, out, out.size))
      assertArrayEquals(plain, out)
    }

    val blockedTransport = object : RangeHttpTransport {
      override fun fetchRange(url: String, begin: Long, endExclusive: Long): RangeHttpTransport.RangeResponse {
        return RangeHttpTransport.RangeResponse(567, null, 0L, ByteArray(0))
      }

      override fun fetchHeadLength(url: String): Long? = null
      override fun fetchFull(url: String): RangeHttpTransport.RangeResponse {
        return RangeHttpTransport.RangeResponse(567, null, 0L, ByteArray(0))
      }
    }
    val blockedCache = JoxPdfBlockCache(tempFolder.newFolder("blocked"), transport = blockedTransport)
    val err = runCatching {
      blockedCache.openSource("https://blacknews.jojokanbao.cn/$objectKey", objectKey)
    }.exceptionOrNull()
    assertTrue(err?.message?.contains("HTTP 567") == true)
  }

  @Test
  fun textNormalizationAndOutlineTitleCandidatesMatchWebSemantics() {
    assertEquals(
      listOf("北京永定河故道沉船发掘始末（考古中国）", "北京永定河故道沉船发掘始末"),
      PdfOutlineAndTextSearch.outlineTitleCandidates("北京永定河故道沉船发掘始末（考古中国）"),
    )
    assertEquals("abcffi铁路通车", PdfOutlineAndTextSearch.normalizeSearchText("ＡＢＣ  ﬃ\n铁\u00ad路 通车"))

    val raw = "第一段内容。教\n育者要先受教育。后面还有教育。"
    val (hasText, matches) = PdfOutlineAndTextSearch.findNormalizedMatchesInRawText(raw, "教育者要先受教育")
    assertTrue(hasText)
    assertEquals(1, matches.size)
    assertEquals("教\n育者要先受教育", raw.substring(matches[0].startCharIdx, matches[0].endCharIdxInclusive + 1))
  }

  @Test
  fun pageTextIndexStrictHitIgnoresBlankMarginsAndJoinsCjkColumnWrapsCleanly() {
    val sample = "100余名代表齐\r\n聚一堂，围绕主\r\n题交流经验。"
    val chars = sample.toCharArray()
    val rects = arrayOfNulls<NormalizedHighlightRect>(chars.size)
    var col = 0
    var row = 0
    for (i in chars.indices) {
      if (chars[i] == '\r') continue
      if (chars[i] == '\n') {
        row += 1
        col = 0
        continue
      }
      val left = 0.10f + col * 0.025f
      val top = 0.20f + row * 0.022f
      rects[i] = NormalizedHighlightRect(left, top, left + 0.022f, top + 0.018f)
      col += 1
    }

    val index = PageTextIndex(chars, rects)
    // Pressing far on blank paper returns null instead of dumping top-of-page text.
    assertEquals(null, index.hitTestStrict(0.85f, 0.85f))

    // Pressing on '聚' hits exact character and expands to word.
    val juIdx = sample.indexOf('聚')
    val juRect = rects[juIdx]!!
    val hit = index.hitTestStrict((juRect.left + juRect.right) * 0.5f, (juRect.top + juRect.bottom) * 0.5f)
    assertEquals(juIdx, hit)

    val geom = index.computeSelectionGeometry(0, chars.lastIndex)!!
    assertEquals("100余名代表齐聚一堂，围绕主题交流经验。", geom.text)
    assertEquals(3, geom.bands.size)
  }

  @Test
  fun rangePdfSourceRetriesTransientFailuresAndZeroFillsInsteadOfTriggeringPdfiumCheckCrash() {
    val objectKey = "content/newspapers/rmrb/items/2026/10/2026-10-24/assets/issue.pdf.jox"
    val totalSize = 600 * 1024
    val plain = ByteArray(totalSize) { idx ->
      when (idx) {
        0 -> '%'.code.toByte()
        1 -> 'P'.code.toByte()
        2 -> 'D'.code.toByte()
        3 -> 'F'.code.toByte()
        4 -> '-'.code.toByte()
        else -> ((idx * 29 + 7) and 0xff).toByte()
      }
    }
    val masked = JoxCodec.transformJoxInPlace(plain.copyOf(), objectKey, 0L)
    val block1Attempts = AtomicInteger(0)
    val block2Attempts = AtomicInteger(0)

    val flaky5GTransport = object : RangeHttpTransport {
      override fun fetchRange(url: String, begin: Long, endExclusive: Long): RangeHttpTransport.RangeResponse {
        val start = begin.toInt()
        val end = min(endExclusive.toInt(), masked.size)
        if (start == 256 * 1024) {
          val n = block1Attempts.incrementAndGet()
          if (n == 1) throw IOException("5G connection reset by peer")
          if (n == 2) return RangeHttpTransport.RangeResponse(503, null, 0L, ByteArray(0))
        }
        if (start == 512 * 1024) {
          block2Attempts.incrementAndGet()
          throw IOException("Persistent offline tunnel")
        }
        val slice = masked.copyOfRange(start, end)
        return RangeHttpTransport.RangeResponse(
          statusCode = 206,
          contentRange = "bytes $start-${end - 1}/${masked.size}",
          contentLength = slice.size.toLong(),
          bytes = slice,
        )
      }

      override fun fetchHeadLength(url: String): Long = masked.size.toLong()
      override fun fetchFull(url: String): RangeHttpTransport.RangeResponse {
        throw AssertionError("Should not fall back to full download after metadata resolved")
      }
    }

    val cache = JoxPdfBlockCache(
      tempFolder.newFolder("flaky-5g"),
      transport = flaky5GTransport,
      retryBackoffMs = longArrayOf(1L, 1L),
    )
    val url = "https://blacknews.jojokanbao.cn/$objectKey?v=5g"

    cache.openSource(url, objectKey).use { source ->
      // Block 1 fails twice (IOException + HTTP 503) and succeeds on the 3rd attempt transparently.
      val block1Slice = ByteArray(1024)
      assertEquals(1024, source.read(256L * 1024L, block1Slice, block1Slice.size))
      assertArrayEquals(plain.copyOfRange(256 * 1024, 256 * 1024 + 1024), block1Slice)
      assertEquals(3, block1Attempts.get())
      assertFalse(source.taintedByReadFailure)

      // Block 2 exhausts all 3 attempts: read() MUST return requested in-bounds byte count (zero-filled)
      // instead of -1/0 so PDFium's CPDF_SyntaxParser::ReadStream CHECK(ReadBlockAtOffset) never aborts,
      // while marking source.taintedByReadFailure = true for immediate Kotlin page-load error handling.
      val block2Slice = ByteArray(512) { 0x7f }
      val returned = source.read(512L * 1024L, block2Slice, block2Slice.size)
      assertEquals(512, returned)
      assertArrayEquals(ByteArray(512), block2Slice)
      assertEquals(3, block2Attempts.get())
      assertTrue(source.taintedByReadFailure)
      val err = source.consumeReadError()
      assertNotNull(err)
      assertTrue(err?.message?.contains("Persistent offline tunnel") == true)
    }
  }
}
