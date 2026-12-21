package expo.modules.jojopdf

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.RectF
import io.legere.pdfiumandroid.PdfDocument
import io.legere.pdfiumandroid.PdfPage
import java.text.BreakIterator
import java.text.Normalizer
import java.util.Locale
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

data class NormalizedHighlightRect(
  val left: Float,
  val top: Float,
  val right: Float,
  val bottom: Float,
)

data class PageSelectionGeometry(
  val startIdx: Int,
  val endIdxInclusive: Int,
  val text: String,
  val bands: List<NormalizedHighlightRect>,
  val startAnchor: NormalizedHighlightRect,
  val endAnchor: NormalizedHighlightRect,
  val boundingRect: NormalizedHighlightRect,
)

class PageTextIndex(
  val chars: CharArray,
  val charRects: Array<NormalizedHighlightRect?>,
) {
  val length: Int get() = chars.size

  fun hitTestStrict(normX: Float, normY: Float): Int? {
    var bestIdx = -1
    var bestDistSq = Float.MAX_VALUE
    for (i in chars.indices) {
      val rect = charRects[i] ?: continue
      if (chars[i].isWhitespace() || chars[i] == '\u0000' || chars[i] == '\u00ad') continue
      val w = (rect.right - rect.left).coerceAtLeast(0.004f)
      val h = (rect.bottom - rect.top).coerceAtLeast(0.004f)
      val padX = max(w * 0.85f, 0.014f)
      val padY = max(h * 0.65f, 0.010f)
      if (
        normX < rect.left - padX ||
        normX > rect.right + padX ||
        normY < rect.top - padY ||
        normY > rect.bottom + padY
      ) {
        continue
      }
      val cx = (rect.left + rect.right) * 0.5f
      val cy = (rect.top + rect.bottom) * 0.5f
      val dx = normX - cx
      val dy = normY - cy
      val distSq = dx * dx + dy * dy
      if (distSq < bestDistSq) {
        bestDistSq = distSq
        bestIdx = i
      }
    }
    return bestIdx.takeIf { it >= 0 }
  }

  fun hitTestNearest(normX: Float, normY: Float): Int? {
    var sameBandIdx = -1
    var sameBandDx = Float.MAX_VALUE
    var fallbackIdx = -1
    var fallbackDistSq = Float.MAX_VALUE

    for (i in chars.indices) {
      val rect = charRects[i] ?: continue
      if (chars[i].isWhitespace() || chars[i] == '\u0000' || chars[i] == '\u00ad') continue
      val h = (rect.bottom - rect.top).coerceAtLeast(0.004f)
      val cx = (rect.left + rect.right) * 0.5f
      val cy = (rect.top + rect.bottom) * 0.5f
      val dx = abs(normX - cx)
      val dy = abs(normY - cy)

      // Prefer characters in the same horizontal line band within the same newspaper column (~0.28 page width).
      if (normY >= rect.top - h * 0.45f && normY <= rect.bottom + h * 0.45f && dx <= 0.28f) {
        if (dx < sameBandDx) {
          sameBandDx = dx
          sameBandIdx = i
        }
      }

      val weightedSq = dx * dx + (dy * 1.6f) * (dy * 1.6f)
      if (weightedSq < fallbackDistSq) {
        fallbackDistSq = weightedSq
        fallbackIdx = i
      }
    }
    return when {
      sameBandIdx >= 0 -> sameBandIdx
      fallbackIdx >= 0 -> fallbackIdx
      else -> null
    }
  }

  fun expandToWord(originIdx: Int): Pair<Int, Int> {
    if (originIdx !in chars.indices) return 0 to 0
    val maxRadius = 64
    var winStart = originIdx
    while (winStart > max(0, originIdx - maxRadius)) {
      val prev = chars[winStart - 1]
      if (prev == '\n' || prev == '\r' || prev == '\u0000' || PdfOutlineAndTextSearch.isClauseSeparator(prev)) break
      winStart -= 1
    }
    var winEndExcl = originIdx + 1
    while (winEndExcl < min(chars.size, originIdx + maxRadius)) {
      val ch = chars[winEndExcl]
      if (ch == '\n' || ch == '\r' || ch == '\u0000' || PdfOutlineAndTextSearch.isClauseSeparator(ch)) break
      winEndExcl += 1
    }

    val slice = String(chars, winStart, winEndExcl - winStart)
    val localOrigin = originIdx - winStart
    runCatching {
      val breaker = BreakIterator.getWordInstance(Locale.CHINA)
      breaker.setText(slice)
      var start = breaker.first()
      var end = breaker.next()
      while (end != BreakIterator.DONE) {
        if (localOrigin in start until end) {
          val sub = slice.substring(start, end)
          if (sub.any { !it.isWhitespace() && it != '\u00ad' }) {
            var realStart = winStart + start
            var realEnd = winStart + end - 1
            while (realStart < realEnd && (charRects[realStart] == null || chars[realStart].isWhitespace())) {
              realStart += 1
            }
            while (realEnd > realStart && (charRects[realEnd] == null || chars[realEnd].isWhitespace())) {
              realEnd -= 1
            }
            return realStart to realEnd
          }
          break
        }
        start = end
        end = breaker.next()
      }
    }
    return originIdx to originIdx
  }

  fun computeSelectionGeometry(rawA: Int, rawB: Int): PageSelectionGeometry? {
    if (chars.isEmpty()) return null
    val lo = min(rawA, rawB).coerceIn(0, chars.lastIndex)
    val hi = max(rawA, rawB).coerceIn(0, chars.lastIndex)

    val visibleRects = ArrayList<NormalizedHighlightRect>(hi - lo + 1)
    for (idx in lo..hi) {
      val r = charRects[idx] ?: continue
      if (chars[idx] == '\u0000' || chars[idx] == '\u00ad' || chars[idx] == '\r' || chars[idx] == '\n') continue
      visibleRects.add(r)
    }
    if (visibleRects.isEmpty()) return null

    val text = PdfOutlineAndTextSearch.extractCleanSelectedText(chars, charRects, lo, hi)
    if (text.isBlank()) return null

    val bands = PdfOutlineAndTextSearch.mergeSelectionCharRects(visibleRects)
    val startAnchor = visibleRects.first()
    val endAnchor = visibleRects.last()
    var minL = Float.MAX_VALUE
    var minT = Float.MAX_VALUE
    var maxR = -Float.MAX_VALUE
    var maxB = -Float.MAX_VALUE
    for (b in bands) {
      minL = min(minL, b.left)
      minT = min(minT, b.top)
      maxR = max(maxR, b.right)
      maxB = max(maxB, b.bottom)
    }
    return PageSelectionGeometry(
      startIdx = lo,
      endIdxInclusive = hi,
      text = text,
      bands = bands,
      startAnchor = startAnchor,
      endAnchor = endAnchor,
      boundingRect = NormalizedHighlightRect(minL, minT, maxR, maxB),
    )
  }
}

data class PageSearchOutcome(
  val status: String, // "found" | "no-text" | "not-found" | "unavailable"
  val matches: Int,
  val rects: List<NormalizedHighlightRect>,
  val focusTop: Float?,
  val focusLeft: Float?,
)

data class ReferencePageSpec(
  val widthPt: Float,
  val heightPt: Float,
  val rotation: Int,
)

object PdfOutlineAndTextSearch {
  private val WHITESPACE_OR_IGNORED = Regex("""[\s\u00ad\u200b]+""")
  private val TRAILING_COLUMN_LABEL = Regex("""[（(][^（）()]{1,20}[）)]\s*$""")

  private const val OVERSIZED_WIDTH_RATIO = 1.75f
  private const val HEIGHT_TOLERANCE = 0.15f
  private const val RIGHT_EDGE_TOLERANCE = 0.08f
  private const val MAX_BOOKMARK_DEPTH = 12

  private val firstChildMethod by lazy {
    runCatching {
      PdfDocument::class.java.getDeclaredMethod(
        "nativeGetFirstChildBookmark",
        Long::class.javaPrimitiveType,
        Long::class.javaPrimitiveType,
      ).apply { isAccessible = true }
    }.getOrNull()
  }

  private val siblingMethod by lazy {
    runCatching {
      PdfDocument::class.java.getDeclaredMethod(
        "nativeGetSiblingBookmark",
        Long::class.javaPrimitiveType,
        Long::class.javaPrimitiveType,
      ).apply { isAccessible = true }
    }.getOrNull()
  }

  private val destIndexMethod by lazy {
    runCatching {
      PdfDocument::class.java.getDeclaredMethod(
        "nativeGetBookmarkDestIndex",
        Long::class.javaPrimitiveType,
        Long::class.javaPrimitiveType,
      ).apply { isAccessible = true }
    }.getOrNull()
  }

  private val titleMethod by lazy {
    runCatching {
      PdfDocument::class.java.getDeclaredMethod(
        "nativeGetBookmarkTitle",
        Long::class.javaPrimitiveType,
      ).apply { isAccessible = true }
    }.getOrNull()
  }

  fun normalizeSearchText(value: String): String {
    if (value.isEmpty()) return ""
    val nfkc = Normalizer.normalize(value, Normalizer.Form.NFKC).lowercase()
    return WHITESPACE_OR_IGNORED.replace(nfkc, "")
  }

  fun outlineTitleCandidates(title: String): List<String> {
    val candidates = mutableListOf<String>()
    var current = title.trim()
    while (current.isNotEmpty() && !candidates.contains(current)) {
      candidates.add(current)
      val stripped = TRAILING_COLUMN_LABEL.replace(current, "").trim()
      if (stripped == current) break
      current = stripped
    }
    return candidates
  }

  fun extractOutlineTree(doc: PdfDocument, numPages: Int): List<Map<String, Any?>> {
    val fc = firstChildMethod
    val sib = siblingMethod
    val dest = destIndexMethod
    val ttl = titleMethod
    if (fc != null && sib != null && dest != null && ttl != null) {
      runCatching {
        return readSiblingsIterative(doc, doc.mNativeDocPtr, 0L, 0, numPages, fc, sib, dest, ttl)
      }
    }
    return convertFallbackBookmarks(doc.getTableOfContents(), numPages)
  }

  private fun readSiblingsIterative(
    doc: PdfDocument,
    docPtr: Long,
    parentBookmarkPtr: Long,
    depth: Int,
    numPages: Int,
    fc: java.lang.reflect.Method,
    sib: java.lang.reflect.Method,
    dest: java.lang.reflect.Method,
    ttl: java.lang.reflect.Method,
  ): List<Map<String, Any?>> {
    if (depth > MAX_BOOKMARK_DEPTH) return emptyList()
    val items = mutableListOf<Map<String, Any?>>()
    var currentPtr = (fc.invoke(doc, docPtr, parentBookmarkPtr) as? Long) ?: 0L
    var guard = 0
    while (currentPtr != 0L && guard < 2000) {
      guard += 1
      val rawTitle = (ttl.invoke(doc, currentPtr) as? String)?.trim().orEmpty()
      val pageIdx = (dest.invoke(doc, docPtr, currentPtr) as? Long)?.toInt() ?: -1
      val page = if (pageIdx in 0 until numPages) pageIdx + 1 else 0
      val children = readSiblingsIterative(doc, docPtr, currentPtr, depth + 1, numPages, fc, sib, dest, ttl)
      items.add(
        mapOf(
          "title" to rawTitle,
          "page" to page,
          "items" to children,
        ),
      )
      currentPtr = (sib.invoke(doc, docPtr, currentPtr) as? Long) ?: 0L
    }
    return items
  }

  private fun convertFallbackBookmarks(
    bookmarks: List<PdfDocument.Bookmark>,
    numPages: Int,
  ): List<Map<String, Any?>> {
    return bookmarks.map { bm ->
      val pageIdx = bm.pageIdx.toInt()
      val page = if (pageIdx in 0 until numPages) pageIdx + 1 else 0
      mapOf(
        "title" to bm.title?.trim().orEmpty(),
        "page" to page,
        "items" to convertFallbackBookmarks(bm.children, numPages),
      )
    }
  }

  fun computeCroppedPageWidthPt(
    page: PdfPage,
    widthPt: Float,
    heightPt: Float,
    rotation: Int,
    reference: ReferencePageSpec?,
  ): Float {
    if (reference == null || !(reference.widthPt > 0f && reference.heightPt > 0f)) return widthPt
    if (rotation % 4 != reference.rotation % 4) return widthPt
    val widthRatio = widthPt / reference.widthPt
    val heightRatio = heightPt / reference.heightPt
    if (widthRatio < OVERSIZED_WIDTH_RATIO || abs(heightRatio - 1f) > HEIGHT_TOLERANCE) {
      return widthPt
    }

    // Render a tiny low-cost probe bitmap to verify whether the right half is blank padding.
    val probeW = 192
    val probeH = max(32, (probeW * (heightPt / max(widthPt, 1f))).toInt())
    val probe = Bitmap.createBitmap(probeW, probeH, Bitmap.Config.ARGB_8888)
    try {
      probe.eraseColor(Color.WHITE)
      page.renderPageBitmap(probe, 0, 0, probeW, probeH, false, false, Color.WHITE, Color.WHITE)
      var maxInkX = -1
      var minInkX = probeW
      val pixels = IntArray(probeW)
      for (y in 0 until probeH step 2) {
        probe.getPixels(pixels, 0, probeW, 0, y, probeW, 1)
        for (x in 0 until probeW) {
          val c = pixels[x]
          val r = (c shr 16) and 0xff
          val g = (c shr 8) and 0xff
          val b = c and 0xff
          if (r < 245 || g < 245 || b < 245) {
            if (x < minInkX) minInkX = x
            if (x > maxInkX) maxInkX = x
          }
        }
      }
      if (maxInkX < 0) return widthPt
      val normMinX = minInkX.toFloat() / probeW.toFloat()
      val contentRightPt = ((maxInkX + 1).toFloat() / probeW.toFloat()) * widthPt
      if (normMinX > 0.08f || contentRightPt > reference.widthPt * (1f + RIGHT_EDGE_TOLERANCE)) {
        return widthPt
      }
      return min(max(reference.widthPt, contentRightPt), widthPt)
    } catch (_: Throwable) {
      return widthPt
    } finally {
      probe.recycle()
    }
  }

  data class IndexedTextMatch(
    val startCharIdx: Int,
    val endCharIdxInclusive: Int,
  )

  fun findNormalizedMatchesInRawText(
    rawText: String,
    needleRaw: String,
    maxMatches: Int = 200,
  ): Pair<Boolean, List<IndexedTextMatch>> {
    val needle = normalizeSearchText(needleRaw)
    val charToRawIndex = IntArray(rawText.length * 2 + 8)
    var normCount = 0
    val normalizedBuilder = StringBuilder(rawText.length)

    var i = 0
    while (i < rawText.length) {
      val codePoint = Character.codePointAt(rawText, i)
      val charLen = Character.charCount(codePoint)
      val chunk = rawText.substring(i, i + charLen)
      val norm = normalizeSearchText(chunk)
      for (k in norm.indices) {
        if (normCount >= charToRawIndex.size) break
        charToRawIndex[normCount] = i
        normalizedBuilder.append(norm[k])
        normCount += 1
      }
      i += charLen
    }

    val normalizedPage = normalizedBuilder.toString()
    if (normalizedPage.isEmpty()) return false to emptyList()
    if (needle.isEmpty()) return true to emptyList()

    val matches = mutableListOf<IndexedTextMatch>()
    var pos = normalizedPage.indexOf(needle)
    while (pos != -1 && matches.size < maxMatches) {
      val startRaw = charToRawIndex[pos]
      val lastNormIdx = pos + needle.length - 1
      val lastRawStart = charToRawIndex[lastNormIdx]
      val lastCharLen = Character.charCount(Character.codePointAt(rawText, lastRawStart))
      matches.add(IndexedTextMatch(startRaw, lastRawStart + lastCharLen - 1))
      pos = normalizedPage.indexOf(needle, pos + needle.length)
    }
    return true to matches
  }

  fun searchOnPage(
    page: PdfPage,
    effectiveWidthPt: Float,
    fullWidthPt: Float,
    query: String,
    quote: String?,
    isOutlineTitle: Boolean,
  ): PageSearchOutcome {
    return try {
      page.openTextPage().use { textPage ->
        val charCount = textPage.textPageCountChars()
        if (charCount <= 0) {
          return PageSearchOutcome("no-text", 0, emptyList(), null, null)
        }
        val fetched = textPage.textPageGetText(0, charCount + 1).orEmpty()
        val nulIdx = fetched.indexOf('\u0000')
        val rawText = if (nulIdx >= 0) fetched.substring(0, nulIdx) else fetched.take(charCount)
        val widthRatio = if (effectiveWidthPt > 0f && fullWidthPt > effectiveWidthPt) {
          fullWidthPt / effectiveWidthPt
        } else {
          1f
        }

        val candidates = if (isOutlineTitle && !quote.isNullOrBlank()) {
          outlineTitleCandidates(quote)
        } else {
          listOf((quote?.takeIf { it.isNotBlank() } ?: query).trim())
        }

        var hasAnyText = false
        var chosenMatches: List<IndexedTextMatch> = emptyList()
        for (candidate in candidates) {
          val (pageHasText, found) = findNormalizedMatchesInRawText(rawText, candidate)
          if (pageHasText) hasAnyText = true
          if (found.isNotEmpty()) {
            chosenMatches = found
            break
          }
        }

        if (!hasAnyText) {
          return PageSearchOutcome("no-text", 0, emptyList(), null, null)
        }
        if (chosenMatches.isEmpty()) {
          return PageSearchOutcome("not-found", 0, emptyList(), null, null)
        }

        val scaleBase = 10_000
        data class MatchVisual(
          val rects: List<NormalizedHighlightRect>,
          val charSize: Float,
        )

        val visuals = chosenMatches.mapNotNull { match ->
          val charBoxes = mutableListOf<NormalizedHighlightRect>()
          var firstCharSize = 0f
          for (idx in match.startCharIdx..min(match.endCharIdxInclusive, charCount - 1)) {
            val pdfBox: RectF = textPage.textPageGetCharBox(idx) ?: continue
            if (pdfBox.width() == 0f && pdfBox.height() == 0f) continue
            val dev = page.mapRectToDevice(0, 0, scaleBase, scaleBase, 0, pdfBox)
            val left = (min(dev.left, dev.right).toFloat() / scaleBase.toFloat()) * widthRatio
            val right = (max(dev.left, dev.right).toFloat() / scaleBase.toFloat()) * widthRatio
            val top = min(dev.top, dev.bottom).toFloat() / scaleBase.toFloat()
            val bottom = max(dev.top, dev.bottom).toFloat() / scaleBase.toFloat()
            if (right <= left || bottom <= top || left > 1.02f) continue
            val rect = NormalizedHighlightRect(
              left.coerceIn(0f, 1f),
              top.coerceIn(0f, 1f),
              right.coerceIn(0f, 1f),
              bottom.coerceIn(0f, 1f),
            )
            if (firstCharSize <= 0f) {
              firstCharSize = min(rect.right - rect.left, rect.bottom - rect.top)
            }
            charBoxes.add(rect)
          }
          if (charBoxes.isEmpty()) null else MatchVisual(mergeAdjacentCharRects(charBoxes), firstCharSize)
        }

        if (visuals.isEmpty()) {
          return PageSearchOutcome("not-found", 0, emptyList(), null, null)
        }

        val selectedVisuals = if (isOutlineTitle && visuals.size > 1) {
          // Headline glyphs in newspapers are noticeably larger than body occurrences.
          val sortedBySize = visuals.sortedByDescending { it.charSize }
          if (sortedBySize[0].charSize >= sortedBySize[1].charSize * 1.15f) {
            listOf(sortedBySize[0])
          } else {
            listOf(sortedBySize[0])
          }
        } else {
          visuals
        }

        val allRects = selectedVisuals.flatMap { it.rects }
        val firstRect = selectedVisuals.first().rects.first()
        PageSearchOutcome(
          status = "found",
          matches = selectedVisuals.size,
          rects = allRects,
          focusTop = (firstRect.top + firstRect.bottom) * 0.5f,
          focusLeft = (firstRect.left + firstRect.right) * 0.5f,
        )
      }
    } catch (_: Throwable) {
      PageSearchOutcome("unavailable", 0, emptyList(), null, null)
    }
  }

  private fun mergeAdjacentCharRects(chars: List<NormalizedHighlightRect>): List<NormalizedHighlightRect> {
    if (chars.size <= 1) return chars
    val merged = mutableListOf<NormalizedHighlightRect>()
    var cur = chars[0]
    for (i in 1 until chars.size) {
      val next = chars[i]
      val curH = max(cur.bottom - cur.top, 0.0001f)
      val curW = max(cur.right - cur.left, 0.0001f)
      val sameHorizontalLine = abs(next.top - cur.top) <= curH * 0.55f &&
        abs(next.bottom - cur.bottom) <= curH * 0.55f &&
        (next.left - cur.right) <= curH * 1.2f &&
        (cur.left - next.right) <= curH * 1.2f
      val sameVerticalColumn = abs(next.left - cur.left) <= curW * 0.55f &&
        abs(next.right - cur.right) <= curW * 0.55f &&
        (next.top - cur.bottom) <= curW * 1.2f &&
        (cur.top - next.bottom) <= curW * 1.2f
      cur = if (sameHorizontalLine || sameVerticalColumn) {
        NormalizedHighlightRect(
          min(cur.left, next.left),
          min(cur.top, next.top),
          max(cur.right, next.right),
          max(cur.bottom, next.bottom),
        )
      } else {
        merged.add(cur)
        next
      }
    }
    merged.add(cur)
    return merged
  }

  internal fun isClauseSeparator(ch: Char): Boolean {
    return ch in "，。！？；：、“”‘’（）()【】《》〈〉—…,.!?;:\"'[]"
  }

  private fun isCjkOrCjkPunct(ch: Char): Boolean {
    val code = ch.code
    return (code in 0x3000..0x303F) ||
      (code in 0x3400..0x9FFF) ||
      (code in 0xF900..0xFAFF) ||
      (code in 0xFF00..0xFFEF) ||
      ch in "“”‘’—…·《》〈〉"
  }

  fun extractCleanSelectedText(
    chars: CharArray,
    charRects: Array<NormalizedHighlightRect?>,
    lo: Int,
    hi: Int,
  ): String {
    if (chars.isEmpty() || lo > hi) return ""
    val start = lo.coerceIn(0, chars.lastIndex)
    val end = hi.coerceIn(start, chars.lastIndex)
    val sb = StringBuilder(end - start + 1)
    var idx = start
    while (idx <= end) {
      val ch = chars[idx]
      if (ch == '\u0000' || ch == '\u00ad' || ch == '\u200b') {
        idx += 1
        continue
      }
      if (ch == '\r' || ch == '\n') {
        var nextIdx = idx + 1
        while (nextIdx <= end && (chars[nextIdx] == '\r' || chars[nextIdx] == '\n' || chars[nextIdx] == ' ' || chars[nextIdx] == '\t' || chars[nextIdx] == '\u0000' || chars[nextIdx] == '\u00ad')) {
          nextIdx += 1
        }
        val prevChar = sb.lastOrNull { it != ' ' && it != '\n' }
        val nextChar = if (nextIdx <= end) chars[nextIdx] else null
        if (prevChar != null && nextChar != null) {
          if (isCjkOrCjkPunct(prevChar) && isCjkOrCjkPunct(nextChar)) {
            // Preserve paragraph break only when a sentence ends and the next line is visibly indented or separated.
            val prevRect = (idx - 1 downTo start).firstNotNullOfOrNull { charRects[it] }
            val nextRect = charRects[nextIdx]
            val prevH = prevRect?.let { max(it.bottom - it.top, 0.005f) } ?: 0.015f
            val largeVerticalGap = prevRect != null && nextRect != null && (nextRect.top - prevRect.bottom) > prevH * 0.9f
            if (prevChar in "。！？…" && largeVerticalGap) {
              sb.append('\n')
            }
            // Otherwise join CJK newspaper column wrap seamlessly without spaces!
          } else if (prevChar != '-' && sb.lastOrNull() != ' ' && sb.lastOrNull() != '\n') {
            sb.append(' ')
          }
        }
        idx = nextIdx
        continue
      }
      if (ch == ' ' || ch == '\t') {
        // Collapse intra-line runs of spaces, and drop artificial PDF kerning spaces between CJK glyphs.
        val prevChar = sb.lastOrNull()
        var lookahead = idx + 1
        while (lookahead <= end && (chars[lookahead] == ' ' || chars[lookahead] == '\t')) lookahead += 1
        val nextChar = if (lookahead <= end) chars[lookahead] else null
        if (prevChar != null && prevChar != ' ' && prevChar != '\n' && nextChar != null) {
          if (!(isCjkOrCjkPunct(prevChar) && isCjkOrCjkPunct(nextChar))) {
            sb.append(' ')
          }
        }
        idx = lookahead
        continue
      }
      when (ch) {
        '\ufb00' -> sb.append("ff")
        '\ufb01' -> sb.append("fi")
        '\ufb02' -> sb.append("fl")
        '\ufb03' -> sb.append("ffi")
        '\ufb04' -> sb.append("ffl")
        else -> sb.append(ch)
      }
      idx += 1
    }
    return sb.toString().trim()
  }

  internal fun mergeSelectionCharRects(chars: List<NormalizedHighlightRect>): List<NormalizedHighlightRect> {
    if (chars.size <= 1) return chars
    val merged = ArrayList<NormalizedHighlightRect>()
    var cur = chars[0]
    for (i in 1 until chars.size) {
      val next = chars[i]
      val curH = max(cur.bottom - cur.top, 0.0001f)
      val curW = max(cur.right - cur.left, 0.0001f)
      val nextH = max(next.bottom - next.top, 0.0001f)
      val nextW = max(next.right - next.left, 0.0001f)

      val sameHorizontalLine = abs(next.top - cur.top) <= curH * 0.55f &&
        abs(next.bottom - cur.bottom) <= curH * 0.55f &&
        next.left >= cur.left - curH * 0.6f &&
        (next.left - cur.right) <= curH * 1.35f

      val sameSingleGlyphVerticalCol = curW <= curH * 1.45f &&
        nextW <= nextH * 1.45f &&
        abs(next.left - cur.left) <= curW * 0.45f &&
        abs(next.right - cur.right) <= curW * 0.45f &&
        next.top >= cur.top - curW * 0.3f &&
        (next.top - cur.bottom) <= curW * 1.25f

      cur = if (sameHorizontalLine || sameSingleGlyphVerticalCol) {
        NormalizedHighlightRect(
          min(cur.left, next.left),
          min(cur.top, next.top),
          max(cur.right, next.right),
          max(cur.bottom, next.bottom),
        )
      } else {
        merged.add(cur)
        next
      }
    }
    merged.add(cur)
    return merged
  }

  fun buildPageTextIndex(
    page: PdfPage,
    effectiveWidthPt: Float,
    fullWidthPt: Float,
  ): PageTextIndex? {
    return try {
      page.openTextPage().use { textPage ->
        val charCount = textPage.textPageCountChars()
        if (charCount <= 0) return null
        val fetched = textPage.textPageGetText(0, charCount + 1).orEmpty()
        val nulIdx = fetched.indexOf('\u0000')
        val raw = if (nulIdx >= 0) fetched.substring(0, nulIdx) else fetched.take(charCount)
        if (raw.isEmpty()) return null

        val scaleBase = 10_000
        val widthRatio = if (effectiveWidthPt > 0f && fullWidthPt > effectiveWidthPt) {
          fullWidthPt / effectiveWidthPt
        } else {
          1f
        }

        val chars = raw.toCharArray()
        val rects = arrayOfNulls<NormalizedHighlightRect>(chars.size)
        val limit = min(chars.size, charCount)
        for (idx in 0 until limit) {
          val ch = chars[idx]
          if (ch == '\r' || ch == '\n' || ch == '\u0000') continue
          val pdfBox: RectF = textPage.textPageGetCharBox(idx) ?: continue
          if (pdfBox.width() == 0f && pdfBox.height() == 0f) continue
          val dev = page.mapRectToDevice(0, 0, scaleBase, scaleBase, 0, pdfBox)
          val left = (min(dev.left, dev.right).toFloat() / scaleBase.toFloat()) * widthRatio
          val right = (max(dev.left, dev.right).toFloat() / scaleBase.toFloat()) * widthRatio
          val top = min(dev.top, dev.bottom).toFloat() / scaleBase.toFloat()
          val bottom = max(dev.top, dev.bottom).toFloat() / scaleBase.toFloat()
          if (right <= left || bottom <= top || left > 1.02f) continue
          rects[idx] = NormalizedHighlightRect(
            left.coerceIn(0f, 1f),
            top.coerceIn(0f, 1f),
            right.coerceIn(0f, 1f),
            bottom.coerceIn(0f, 1f),
          )
        }
        PageTextIndex(chars, rects)
      }
    } catch (_: Throwable) {
      null
    }
  }
}
