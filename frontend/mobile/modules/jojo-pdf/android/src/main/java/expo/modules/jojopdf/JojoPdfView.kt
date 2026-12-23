package expo.modules.jojopdf

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Rect
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.util.LruCache
import android.view.GestureDetector
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import android.view.animation.DecelerateInterpolator
import android.widget.OverScroller
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import io.legere.pdfiumandroid.PdfDocument
import io.legere.pdfiumandroid.PdfiumCore
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

private data class TileKey(
  val docGeneration: Int,
  val pageIndex: Int,
  val bucketScale: Int, // zoomBucket * 100
  val quality: Int,
  val tileCol: Int,
  val tileRow: Int,
)

private data class PageDimensionSpec(
  val fullWidthPt: Float,
  val effectiveWidthPt: Float,
  val heightPt: Float,
  val rotation: Int,
) {
  val aspectRatio: Float
    get() = (effectiveWidthPt / max(heightPt, 1f)).coerceIn(0.25f, 4.0f)
}

private enum class SelectionManipulating {
  GESTURE,
  START_HANDLE,
  END_HANDLE,
}

@SuppressLint("ViewConstructor")
class JojoPdfView(
  context: Context,
  appContext: AppContext,
) : ExpoView(context, appContext) {

  companion object {
    // Process-wide single-thread PDFium worker so multiple JojoPdfView instances
    // (e.g. during navigation / issue transitions) never overlap inside libpdfium.so.
    private val sharedRenderExecutor = Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "jojo-pdfium-worker").apply { isDaemon = true }
    }
  }

  override val shouldUseAndroidLayout: Boolean = true

  val onDocumentLoaded by EventDispatcher()
  val onDocumentError by EventDispatcher()
  val onPageChanged by EventDispatcher()
  val onZoomChanged by EventDispatcher()
  val onSearchResult by EventDispatcher()
  val onSelectionChanged by EventDispatcher()
  val onSelectionDismissed by EventDispatcher()

  private val canvasView = TiledPdfCanvasView(context)

  init {
    orientation = VERTICAL
    setBackgroundColor(Color.WHITE)
    addView(
      canvasView,
      LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT),
    )
  }

  var urlProp: String = ""
  var joxObjectKeyProp: String? = null
  var initialPageProp: Int = 1
  var qualityProp: Int = 2
  var zoomProp: Float = 1f
  var eInkModeProp: Boolean = false
  var searchQueryProp: String = ""
  var searchQuoteProp: String? = null
  var searchPageProp: Int = 0
  var highlightTitleProp: String? = null
  var highlightPageProp: Int = 0
  var highlightTokenProp: Int = 0

  fun applyUpdatedProps() {
    canvasView.updateConfiguration(
      url = urlProp,
      joxObjectKey = joxObjectKeyProp,
      initialPage = initialPageProp,
      quality = qualityProp.coerceIn(1, 3),
      requestedZoom = zoomProp.coerceIn(1f, 4f),
      eInkMode = eInkModeProp,
      searchQuery = searchQueryProp,
      searchQuote = searchQuoteProp,
      searchPage = searchPageProp,
      highlightTitle = highlightTitleProp,
      highlightPage = highlightPageProp,
      highlightToken = highlightTokenProp,
    )
  }

  fun goToPage(page: Int, offsetRatio: Double) {
    canvasView.scrollToPage(page, offsetRatio.toFloat().coerceIn(0f, 1f), animated = false)
  }

  fun setZoomLevel(zoom: Double) {
    canvasView.animateOrSetZoom(zoom.toFloat().coerceIn(1f, 4f), null, null, animated = !eInkModeProp)
  }

  fun scrollToTop() {
    canvasView.scrollToTop(animated = !eInkModeProp)
  }

  fun clearSelection() {
    canvasView.clearSelectionInternal(notifyJs = true)
  }

  fun destroyView() {
    canvasView.dispose()
  }

  private inner class TiledPdfCanvasView(context: Context) : View(context) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val renderExecutor = sharedRenderExecutor
    private val pdfiumCore = PdfiumCore(context.applicationContext)
    private val density = context.resources.displayMetrics.density.coerceAtLeast(1f)
    private val pageGapPx = 14f * density
    private val horizontalPaddingPx = 0f
    private val tileSizePx = 512

    private val docGeneration = AtomicInteger(0)
    private val tilePassGeneration = AtomicInteger(0)

    private var activeSourceKey = ""
    @Volatile
    private var activeUrl = ""
    @Volatile
    private var activeJoxObjectKey: String? = null
    private var activeDoc: PdfDocument? = null
    private var activeSource: JoxRangePdfSource? = null
    private var referenceSpec: ReferencePageSpec? = null
    private var numPages = 0
    @Volatile
    private var preloadWindowStart = 0
    @Volatile
    private var preloadWindowEnd = 0
    private var defaultAspectRatio = 210f / 297f
    private val pageSpecs = ConcurrentHashMap<Int, PageDimensionSpec>()
    private val pageTextIndices = ConcurrentHashMap<Int, PageTextIndex>()
    private val failedPages = ConcurrentHashMap.newKeySet<Int>()
    private val inFlightBasePages = ConcurrentHashMap.newKeySet<String>()
    private val inFlightTiles = ConcurrentHashMap.newKeySet<TileKey>()

    private var quality = 2
    private var eInkMode = false
    private var currentZoom = 1f
    private var scrollXPos = 0f
    private var scrollYPos = 0f
    private var currentVisiblePage = 1
    private var lastReportedShowBackTop = false
    private var pendingInitialPage = 1
    private var initialPageAligned = false

    private var activeSearchKey = ""
    private var activeHighlightKey = ""
    private var highlightPageIndex = -1
    private var highlightRects: List<NormalizedHighlightRect> = emptyList()

    private var selectionPageIndex = -1
    private var selectionAnchorIdx = -1
    private var selectionFocusIdx = -1
    private var selectionWordStart = -1
    private var selectionWordEnd = -1
    private var activeSelection: PageSelectionGeometry? = null
    private var selectionManipulating: SelectionManipulating? = null
    private var selectionDragOffsetX = 0f
    private var selectionDragOffsetY = 0f
    private var activePointerDown = false
    private var lastTouchX = 0f
    private var lastTouchY = 0f
    private var selectionToolbarVisible = false

    private val scroller = OverScroller(context)
    private var zoomAnimator: ValueAnimator? = null
    private var isPinching = false
    private var wasScrollingAnimation = false

    private val baseBitmapCache = object : LruCache<String, Bitmap>(96 * 1024 * 1024) {
      override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount.coerceAtLeast(1)
    }

    private val tileBitmapCache = object : LruCache<TileKey, Bitmap>(48 * 1024 * 1024) {
      override fun sizeOf(key: TileKey, value: Bitmap): Int = value.allocationByteCount.coerceAtLeast(1)
    }

    private val bitmapPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.DITHER_FLAG)
    private val eInkPaint = Paint(Paint.FILTER_BITMAP_FLAG).apply {
      val gray = ColorMatrix().apply { setSaturation(0f) }
      val contrast = 1.18f
      val translate = (-0.5f * contrast + 0.5f) * 255f
      val contrastMatrix = ColorMatrix(
        floatArrayOf(
          contrast, 0f, 0f, 0f, translate,
          0f, contrast, 0f, 0f, translate,
          0f, 0f, contrast, 0f, translate,
          0f, 0f, 0f, 1f, 0f,
        ),
      )
      gray.postConcat(contrastMatrix)
      colorFilter = ColorMatrixColorFilter(gray)
    }

    private val pageBgPaint = Paint().apply {
      color = Color.WHITE
      style = Paint.Style.FILL
    }
    private val placeholderTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.rgb(115, 115, 115)
      textAlign = Paint.Align.CENTER
      textSize = 13f * density
    }
    private val retryTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.rgb(139, 26, 26)
      textAlign = Paint.Align.CENTER
      textSize = 13f * density
      isFakeBoldText = true
    }
    private val highlightFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.argb(58, 139, 26, 26)
      style = Paint.Style.FILL
    }
    private val highlightStrokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.argb(215, 139, 26, 26)
      style = Paint.Style.STROKE
      strokeWidth = 1.6f * density
    }
    // Matches JOJO selfSelection overlay.ts: #e6c5c5 with multiply blend over crisp ink, #8b1a1a 18dp teardrop handles.
    private val selectionBandPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.rgb(0xE6, 0xC5, 0xC5)
      style = Paint.Style.FILL
      xfermode = PorterDuffXfermode(PorterDuff.Mode.MULTIPLY)
    }
    private val selectionEInkBandPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.rgb(0xD4, 0xD4, 0xD4)
      style = Paint.Style.FILL
      xfermode = PorterDuffXfermode(PorterDuff.Mode.MULTIPLY)
    }
    private val selectionHandlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.rgb(0x8B, 0x1A, 0x1A)
      style = Paint.Style.FILL
    }
    private val handleSizePx = 18f * density

    private val srcRect = Rect()
    private val dstRect = RectF()
    private val tileSettleRunnable = Runnable { scheduleVisibleTiles() }
    private val edgeScrollRunnable = object : Runnable {
      override fun run() {
        val mode = selectionManipulating ?: return
        if (!activePointerDown || height <= 0) return
        val edgeZone = 44f * density
        val maxStep = 14f * density
        val dy = when {
          lastTouchY < edgeZone -> -maxStep * ((edgeZone - lastTouchY) / edgeZone).coerceIn(0.15f, 1f)
          lastTouchY > height - edgeZone -> maxStep * ((lastTouchY - (height - edgeZone)) / edgeZone).coerceIn(0.15f, 1f)
          else -> 0f
        }
        if (abs(dy) > 0.5f) {
          val prevY = scrollYPos
          scrollYPos = (scrollYPos + dy).coerceIn(0f, maxScrollY())
          if (abs(scrollYPos - prevY) > 0.5f) {
            updateVisiblePageAndPreload()
            updateSelectionDragAtScreenPoint(mode, lastTouchX, lastTouchY)
            invalidate()
          }
          mainHandler.postDelayed(this, 16L)
        }
      }
    }

    private val scaleDetector = ScaleGestureDetector(
      context,
      object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScaleBegin(detector: ScaleGestureDetector): Boolean {
          isPinching = true
          hideSelectionToolbarDuringMotion()
          scroller.forceFinished(true)
          zoomAnimator?.cancel()
          parent?.requestDisallowInterceptTouchEvent(true)
          return true
        }

        override fun onScale(detector: ScaleGestureDetector): Boolean {
          val factor = detector.scaleFactor
          if (!factor.isFinite() || factor <= 0f) return false
          val targetZoom = (currentZoom * factor).coerceIn(1f, 4f)
          applyZoomAtPoint(targetZoom, detector.focusX, detector.focusY, notifyJs = true)
          return true
        }

        override fun onScaleEnd(detector: ScaleGestureDetector) {
          isPinching = false
          if (currentZoom < 1.03f) {
            applyZoomAtPoint(1f, width * 0.5f, height * 0.5f, notifyJs = true)
          }
          requestTileSettle()
          emitActiveSelectionToJs()
        }
      },
    )

    private val gestureDetector = GestureDetector(
      context,
      object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(e: MotionEvent): Boolean {
          if (!scroller.isFinished) {
            scroller.forceFinished(true)
          }
          return true
        }

        override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
          if (numPages <= 0) return false
          if (activeSelection != null) {
            clearSelectionInternal(notifyJs = true)
            return true
          }
          // Retry failed page if tapped.
          val hitPage = findPageAtScreenPoint(e.x, e.y)
          if (hitPage != null && failedPages.contains(hitPage.first)) {
            failedPages.remove(hitPage.first)
            requestBasePage(docGeneration.get(), hitPage.first, forceRender = true)
            invalidate()
            return true
          }
          // E-Ink left/right edge tap zones for clean no-smear page turns when unzoomed.
          if (eInkMode && currentZoom <= 1.02f && width > 0) {
            if (e.x < width * 0.22f && currentVisiblePage > 1) {
              scrollToPage(currentVisiblePage - 1, 0f, animated = false)
              return true
            }
            if (e.x > width * 0.78f && currentVisiblePage < numPages) {
              scrollToPage(currentVisiblePage + 1, 0f, animated = false)
              return true
            }
          }
          return true
        }

        override fun onDoubleTap(e: MotionEvent): Boolean {
          if (numPages <= 0) return false
          if (activeSelection != null) {
            clearSelectionInternal(notifyJs = true)
          }
          val nextZoom = if (currentZoom > 1.1f) 1f else 2.25f
          animateOrSetZoom(nextZoom, e.x, e.y, animated = !eInkMode)
          return true
        }

        override fun onLongPress(e: MotionEvent) {
          if (isPinching || selectionManipulating != null) return
          val hit = findPageAtScreenPoint(e.x, e.y) ?: return
          val (pageIndex, normPt) = hit
          val gen = docGeneration.get()

          val cachedIndex = pageTextIndices[pageIndex]
          if (cachedIndex != null) {
            beginSelectionFromTextIndex(pageIndex, cachedIndex, normPt.first, normPt.second)
            return
          }

          renderExecutor.execute {
            if (docGeneration.get() != gen) return@execute
            val (doc, source) = ensureActiveDocumentOnWorker(gen) ?: return@execute
            val built = runCatching {
              doc.openPage(pageIndex).use { page ->
                val spec = ensurePageSpecOnWorker(doc, page, pageIndex)
                PdfOutlineAndTextSearch.buildPageTextIndex(
                  page = page,
                  effectiveWidthPt = spec.effectiveWidthPt,
                  fullWidthPt = spec.fullWidthPt,
                )
              }
            }.getOrNull()
            if (source.taintedByReadFailure) {
              source.consumeReadError()
              closeActiveDocumentOnWorker()
              return@execute
            }
            if (built == null || docGeneration.get() != gen) return@execute
            pageTextIndices[pageIndex] = built
            mainHandler.post {
              if (docGeneration.get() != gen) return@post
              beginSelectionFromTextIndex(pageIndex, built, normPt.first, normPt.second)
            }
          }
        }

        override fun onScroll(
          e1: MotionEvent?,
          e2: MotionEvent,
          distanceX: Float,
          distanceY: Float,
        ): Boolean {
          if (isPinching || selectionManipulating != null || numPages <= 0) return false
          hideSelectionToolbarDuringMotion()
          if (currentZoom > 1.01f || abs(distanceY) > abs(distanceX)) {
            parent?.requestDisallowInterceptTouchEvent(true)
          }
          scrollXPos += if (currentZoom > 1.01f) distanceX else 0f
          scrollYPos += distanceY
          clampScrollBounds()
          updateVisiblePageAndPreload()
          requestTileSettle()
          postInvalidateOnAnimation()
          return true
        }

        override fun onFling(
          e1: MotionEvent?,
          e2: MotionEvent,
          velocityX: Float,
          velocityY: Float,
        ): Boolean {
          if (isPinching || selectionManipulating != null || numPages <= 0 || eInkMode) return false
          hideSelectionToolbarDuringMotion()
          val maxX = maxScrollX().roundToInt()
          val maxY = maxScrollY().roundToInt()
          wasScrollingAnimation = true
          scroller.fling(
            scrollXPos.roundToInt(),
            scrollYPos.roundToInt(),
            if (currentZoom > 1.01f) (-velocityX).roundToInt() else 0,
            (-velocityY).roundToInt(),
            0,
            maxX,
            0,
            maxY,
          )
          postInvalidateOnAnimation()
          return true
        }
      },
    )

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
      lastTouchX = event.x
      lastTouchY = event.y

      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          activePointerDown = true
          val handleHit = findSelectionHandleNear(event.x, event.y)
          if (handleHit != null && activeSelection != null) {
            scroller.forceFinished(true)
            selectionManipulating = handleHit
            val anchorCenter = selectionAnchorCenterOnScreen(handleHit)
            selectionDragOffsetX = if (anchorCenter != null) anchorCenter.first - event.x else 0f
            selectionDragOffsetY = if (anchorCenter != null) anchorCenter.second - event.y else -handleSizePx * 0.8f
            hideSelectionToolbarDuringMotion()
            parent?.requestDisallowInterceptTouchEvent(true)
            return true
          }
        }
        MotionEvent.ACTION_POINTER_DOWN -> {
          if (selectionManipulating != null) {
            finishSelectionManipulation()
          }
        }
        MotionEvent.ACTION_MOVE -> {
          val mode = selectionManipulating
          if (mode != null && event.pointerCount == 1) {
            parent?.requestDisallowInterceptTouchEvent(true)
            updateSelectionDragAtScreenPoint(mode, event.x, event.y)
            mainHandler.removeCallbacks(edgeScrollRunnable)
            val edgeZone = 44f * density
            if (event.y < edgeZone || event.y > height - edgeZone) {
              mainHandler.postDelayed(edgeScrollRunnable, 16L)
            }
            return true
          }
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          activePointerDown = false
          mainHandler.removeCallbacks(edgeScrollRunnable)
          if (selectionManipulating != null) {
            finishSelectionManipulation()
            return true
          }
        }
      }

      if (event.pointerCount >= 2) {
        parent?.requestDisallowInterceptTouchEvent(true)
      }
      scaleDetector.onTouchEvent(event)
      gestureDetector.onTouchEvent(event)
      if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) {
        if (!isPinching && scroller.isFinished) {
          requestTileSettle()
          if (activeSelection != null && !selectionToolbarVisible) {
            emitActiveSelectionToJs()
          }
        }
      }
      return true
    }

    override fun computeScroll() {
      if (scroller.computeScrollOffset()) {
        wasScrollingAnimation = true
        scrollXPos = scroller.currX.toFloat()
        scrollYPos = scroller.currY.toFloat()
        clampScrollBounds()
        updateVisiblePageAndPreload()
        postInvalidateOnAnimation()
      } else if (wasScrollingAnimation) {
        wasScrollingAnimation = false
        if (!isPinching && currentZoom > 1.08f) {
          requestTileSettle()
        }
        if (!isPinching && activeSelection != null) {
          emitActiveSelectionToJs()
        }
      }
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
      super.onSizeChanged(w, h, oldw, oldh)
      if (w > 0 && h > 0 && numPages > 0) {
        if (!initialPageAligned) {
          initialPageAligned = true
          scrollToPage(pendingInitialPage, 0f, animated = false)
        } else {
          clampScrollBounds()
          updateVisiblePageAndPreload()
          requestTileSettle()
        }
      }
    }

    fun updateConfiguration(
      url: String,
      joxObjectKey: String?,
      initialPage: Int,
      quality: Int,
      requestedZoom: Float,
      eInkMode: Boolean,
      searchQuery: String,
      searchQuote: String?,
      searchPage: Int,
      highlightTitle: String?,
      highlightPage: Int,
      highlightToken: Int,
    ) {
      val qualityChanged = this.quality != quality
      this.quality = quality
      this.eInkMode = eInkMode

      val sourceKey = "$url|${joxObjectKey.orEmpty()}"
      if (sourceKey != activeSourceKey) {
        activeSourceKey = sourceKey
        pendingInitialPage = max(1, initialPage)
        initialPageAligned = false
        activeSearchKey = ""
        activeHighlightKey = ""
        highlightPageIndex = -1
        highlightRects = emptyList()
        openDocumentAsync(url, joxObjectKey, pendingInitialPage)
        return
      }

      if (qualityChanged && numPages > 0) {
        baseBitmapCache.evictAll()
        tileBitmapCache.evictAll()
        updateVisiblePageAndPreload()
        requestTileSettle()
        invalidate()
      }

      if (abs(requestedZoom - currentZoom) >= 0.05f && !isPinching && zoomAnimator?.isRunning != true) {
        applyZoomAtPoint(requestedZoom, width * 0.5f, height * 0.5f, notifyJs = false)
        requestTileSettle()
      }

      maybeRunSearchOrHighlight(
        searchQuery = searchQuery,
        searchQuote = searchQuote,
        searchPage = searchPage,
        highlightTitle = highlightTitle,
        highlightPage = highlightPage,
        highlightToken = highlightToken,
      )
      invalidate()
    }

    private fun openDocumentAsync(url: String, joxObjectKey: String?, initialPage: Int) {
      val gen = docGeneration.incrementAndGet()
      activeUrl = url
      activeJoxObjectKey = joxObjectKey
      scroller.forceFinished(true)
      zoomAnimator?.cancel()
      numPages = 0
      preloadWindowStart = max(0, initialPage - 2)
      preloadWindowEnd = max(0, initialPage)
      currentZoom = 1f
      scrollXPos = 0f
      scrollYPos = 0f
      currentVisiblePage = max(1, initialPage)
      lastReportedShowBackTop = false
      pageSpecs.clear()
      pageTextIndices.clear()
      clearSelectionInternal(notifyJs = true)
      failedPages.clear()
      inFlightBasePages.clear()
      inFlightTiles.clear()
      baseBitmapCache.evictAll()
      tileBitmapCache.evictAll()
      invalidate()

      if (url.isBlank()) {
        renderExecutor.execute { closeActiveDocumentOnWorker() }
        return
      }

      val cacheDir = context.cacheDir
      renderExecutor.execute {
        closeActiveDocumentOnWorker()
        if (docGeneration.get() != gen) return@execute
        try {
          val blockCache = JoxPdfBlockCache.shared(cacheDir)
          val source = blockCache.openSource(url, joxObjectKey)
          if (docGeneration.get() != gen) {
            source.close()
            return@execute
          }
          JojoPdfSystemFontInstaller.ensureInstalled(context, pdfiumCore)
          val doc = pdfiumCore.newDocument(source)
          val count = doc.getPageCount()
          if (count <= 0) {
            doc.close()
            source.close()
            throw IllegalStateException("PDF 文档不包含有效页面")
          }

          val refSpec = doc.openPage(0).use { firstPage ->
            val w = firstPage.getPageWidthPoint().toFloat().coerceAtLeast(1f)
            val h = firstPage.getPageHeightPoint().toFloat().coerceAtLeast(1f)
            val rot = firstPage.getPageRotation().coerceAtLeast(0)
            pageSpecs[0] = PageDimensionSpec(w, w, h, rot)
            ReferencePageSpec(w, h, rot)
          }

          val clampedInitial = initialPage.coerceIn(1, count)
          preloadWindowStart = (clampedInitial - 2).coerceAtLeast(0)
          preloadWindowEnd = clampedInitial.coerceAtMost(count - 1)
          if (clampedInitial > 1) {
            doc.openPage(clampedInitial - 1).use { targetPage ->
              ensurePageSpecOnWorker(doc, targetPage, clampedInitial - 1, refSpec)
            }
          }

          val outline = runCatching { PdfOutlineAndTextSearch.extractOutlineTree(doc, count) }
            .getOrDefault(emptyList())

          if (source.taintedByReadFailure) {
            val readErr = source.consumeReadError()
            runCatching { doc.close() }
            runCatching { source.close() }
            throw readErr ?: IOException("PDF 文档分片加载失败")
          }

          if (docGeneration.get() != gen) {
            doc.close()
            source.close()
            return@execute
          }

          activeSource = source
          activeDoc = doc
          referenceSpec = refSpec

          mainHandler.post {
            if (docGeneration.get() != gen) return@post
            defaultAspectRatio = (refSpec.widthPt / max(refSpec.heightPt, 1f)).coerceIn(0.25f, 4.0f)
            numPages = count
            pendingInitialPage = clampedInitial
            currentVisiblePage = clampedInitial
            if (width > 0 && height > 0) {
              initialPageAligned = true
              scrollToPage(clampedInitial, 0f, animated = false)
            }
            onDocumentLoaded(
              mapOf(
                "numPages" to count,
                "outline" to outline,
              ),
            )
            onPageChanged(
              mapOf(
                "page" to clampedInitial,
                "numPages" to count,
                "showBackTop" to (scrollYPos > 400f * density),
              ),
            )
            maybeRunSearchOrHighlight(
              searchQuery = searchQueryProp,
              searchQuote = searchQuoteProp,
              searchPage = searchPageProp,
              highlightTitle = highlightTitleProp,
              highlightPage = highlightPageProp,
              highlightToken = highlightTokenProp,
            )
            updateVisiblePageAndPreload()
            invalidate()
          }
        } catch (error: Throwable) {
          if (docGeneration.get() != gen) return@execute
          val message = error.message?.takeIf { it.isNotBlank() } ?: error.toString()
          mainHandler.post {
            if (docGeneration.get() != gen) return@post
            onDocumentError(mapOf("message" to message))
          }
        }
      }
    }

    private fun maybeRunSearchOrHighlight(
      searchQuery: String,
      searchQuote: String?,
      searchPage: Int,
      highlightTitle: String?,
      highlightPage: Int,
      highlightToken: Int,
    ) {
      if (numPages <= 0) return
      val gen = docGeneration.get()

      val effectiveSearchPhrase = (searchQuote?.takeIf { it.isNotBlank() } ?: searchQuery).trim()
      if (effectiveSearchPhrase.isNotEmpty() && searchPage in 1..numPages) {
        val key = "$gen|search|$searchPage|$searchQuery|${searchQuote.orEmpty()}"
        if (key == activeSearchKey) return
        activeSearchKey = key
        val pageIndex = searchPage - 1
        renderExecutor.execute {
          if (docGeneration.get() != gen) return@execute
          val (doc, source) = ensureActiveDocumentOnWorker(gen) ?: return@execute
          val outcome = runCatching {
            doc.openPage(pageIndex).use { page ->
              val spec = ensurePageSpecOnWorker(doc, page, pageIndex)
              PdfOutlineAndTextSearch.searchOnPage(
                page = page,
                effectiveWidthPt = spec.effectiveWidthPt,
                fullWidthPt = spec.fullWidthPt,
                query = searchQuery,
                quote = searchQuote,
                isOutlineTitle = !searchQuote.isNullOrBlank(),
              )
            }
          }.getOrElse { PageSearchOutcome("unavailable", 0, emptyList(), null, null) }
          val finalOutcome = if (source.taintedByReadFailure) {
            source.consumeReadError()
            closeActiveDocumentOnWorker()
            PageSearchOutcome("unavailable", 0, emptyList(), null, null)
          } else {
            outcome
          }

          mainHandler.post {
            if (docGeneration.get() != gen || activeSearchKey != key) return@post
            highlightPageIndex = pageIndex
            highlightRects = finalOutcome.rects
            val targetOffset = finalOutcome.focusTop?.let { (it - 0.18f).coerceIn(0f, 0.85f) } ?: 0f
            scrollToPage(searchPage, targetOffset, animated = false, focusLeftRatio = finalOutcome.focusLeft)
            onSearchResult(
              mapOf(
                "status" to finalOutcome.status,
                "matches" to finalOutcome.matches,
                "page" to searchPage,
              ),
            )
            invalidate()
          }
        }
        return
      }

      if (!highlightTitle.isNullOrBlank() && highlightPage in 1..numPages && highlightToken > 0) {
        val key = "$gen|hl|$highlightPage|$highlightToken|$highlightTitle"
        if (key == activeHighlightKey) return
        activeHighlightKey = key
        val pageIndex = highlightPage - 1
        renderExecutor.execute {
          if (docGeneration.get() != gen) return@execute
          val (doc, source) = ensureActiveDocumentOnWorker(gen) ?: return@execute
          val rawOutcome = runCatching {
            doc.openPage(pageIndex).use { page ->
              val spec = ensurePageSpecOnWorker(doc, page, pageIndex)
              PdfOutlineAndTextSearch.searchOnPage(
                page = page,
                effectiveWidthPt = spec.effectiveWidthPt,
                fullWidthPt = spec.fullWidthPt,
                query = "",
                quote = highlightTitle,
                isOutlineTitle = true,
              )
            }
          }.getOrNull()
          val outcome = if (source.taintedByReadFailure) {
            source.consumeReadError()
            closeActiveDocumentOnWorker()
            null
          } else {
            rawOutcome
          }

          mainHandler.post {
            if (docGeneration.get() != gen || activeHighlightKey != key) return@post
            if (outcome != null && outcome.rects.isNotEmpty()) {
              highlightPageIndex = pageIndex
              highlightRects = outcome.rects
              val targetOffset = outcome.focusTop?.let { (it - 0.18f).coerceIn(0f, 0.85f) } ?: 0f
              scrollToPage(highlightPage, targetOffset, animated = false, focusLeftRatio = outcome.focusLeft)
            } else {
              highlightPageIndex = -1
              highlightRects = emptyList()
              scrollToPage(highlightPage, 0f, animated = false)
            }
            invalidate()
          }
        }
      } else if (highlightTitle.isNullOrBlank() && effectiveSearchPhrase.isEmpty() && highlightRects.isNotEmpty()) {
        highlightPageIndex = -1
        highlightRects = emptyList()
        invalidate()
      }
    }

    private fun ensurePageSpecOnWorker(
      doc: PdfDocument,
      page: io.legere.pdfiumandroid.PdfPage,
      pageIndex: Int,
      refOverride: ReferencePageSpec? = referenceSpec,
    ): PageDimensionSpec {
      pageSpecs[pageIndex]?.let { return it }
      val w = page.getPageWidthPoint().toFloat().coerceAtLeast(1f)
      val h = page.getPageHeightPoint().toFloat().coerceAtLeast(1f)
      val rot = page.getPageRotation().coerceAtLeast(0)
      val croppedW = if (pageIndex == 0) {
        w
      } else {
        PdfOutlineAndTextSearch.computeCroppedPageWidthPt(page, w, h, rot, refOverride)
      }
      val spec = PageDimensionSpec(w, croppedW, h, rot)
      pageSpecs[pageIndex] = spec
      return spec
    }

    private fun basePageWidthPx(): Float {
      return max(1f, width.toFloat() - horizontalPaddingPx * 2f)
    }

    private fun pageAspectRatio(pageIndex: Int): Float {
      return pageSpecs[pageIndex]?.aspectRatio ?: defaultAspectRatio
    }

    private fun pageScaledWidthPx(): Float = basePageWidthPx() * currentZoom

    private fun pageScaledHeightPx(pageIndex: Int): Float {
      return pageScaledWidthPx() / pageAspectRatio(pageIndex)
    }

    private fun pageTopDocY(targetPageIndex: Int): Float {
      var y = pageGapPx
      val limit = min(targetPageIndex, numPages)
      for (i in 0 until limit) {
        y += pageScaledHeightPx(i) + pageGapPx
      }
      return y
    }

    private fun totalContentWidthPx(): Float {
      return pageScaledWidthPx() + horizontalPaddingPx * 2f
    }

    private fun totalContentHeightPx(): Float {
      if (numPages <= 0) return height.toFloat()
      return pageTopDocY(numPages)
    }

    private fun maxScrollX(): Float = max(0f, totalContentWidthPx() - width.toFloat())
    private fun maxScrollY(): Float = max(0f, totalContentHeightPx() - height.toFloat())

    private fun clampScrollBounds() {
      scrollXPos = scrollXPos.coerceIn(0f, maxScrollX())
      scrollYPos = scrollYPos.coerceIn(0f, maxScrollY())
    }

    private fun applyZoomAtPoint(
      nextZoom: Float,
      focusX: Float,
      focusY: Float,
      notifyJs: Boolean,
    ) {
      val clamped = nextZoom.coerceIn(1f, 4f)
      if (abs(clamped - currentZoom) < 0.001f) return
      val prevZoom = currentZoom
      val ratio = clamped / prevZoom
      val docFocusX = scrollXPos + focusX
      val docFocusY = scrollYPos + focusY
      currentZoom = clamped
      scrollXPos = if (clamped <= 1.005f) 0f else docFocusX * ratio - focusX
      scrollYPos = docFocusY * ratio - focusY
      clampScrollBounds()
      updateVisiblePageAndPreload()
      if (notifyJs) {
        onZoomChanged(mapOf("zoom" to ((clamped * 100f).roundToInt() / 100.0)))
      }
      invalidate()
    }

    fun animateOrSetZoom(targetZoom: Float, focusX: Float?, focusY: Float?, animated: Boolean) {
      val fx = focusX ?: (width * 0.5f)
      val fy = focusY ?: (height * 0.5f)
      zoomAnimator?.cancel()
      if (!animated || width <= 0 || height <= 0) {
        applyZoomAtPoint(targetZoom, fx, fy, notifyJs = true)
        requestTileSettle()
        return
      }
      val startZoom = currentZoom
      zoomAnimator = ValueAnimator.ofFloat(startZoom, targetZoom).apply {
        duration = 200L
        interpolator = DecelerateInterpolator()
        addUpdateListener { anim ->
          applyZoomAtPoint(anim.animatedValue as Float, fx, fy, notifyJs = true)
        }
        start()
      }
      mainHandler.postDelayed({ requestTileSettle() }, 230L)
    }

    fun scrollToPage(
      pageNumber: Int,
      offsetRatio: Float,
      animated: Boolean,
      focusLeftRatio: Float? = null,
    ) {
      if (numPages <= 0) {
        pendingInitialPage = max(1, pageNumber)
        return
      }
      val pageIndex = (pageNumber - 1).coerceIn(0, numPages - 1)
      val topY = pageTopDocY(pageIndex) + pageScaledHeightPx(pageIndex) * offsetRatio - pageGapPx * 0.5f
      val targetY = topY.coerceIn(0f, maxScrollY())
      val targetX = if (currentZoom > 1.01f && focusLeftRatio != null) {
        (horizontalPaddingPx + pageScaledWidthPx() * focusLeftRatio - width * 0.5f).coerceIn(0f, maxScrollX())
      } else {
        scrollXPos.coerceIn(0f, maxScrollX())
      }
      scroller.forceFinished(true)
      if (animated && !eInkMode) {
        wasScrollingAnimation = true
        scroller.startScroll(
          scrollXPos.roundToInt(),
          scrollYPos.roundToInt(),
          (targetX - scrollXPos).roundToInt(),
          (targetY - scrollYPos).roundToInt(),
          240,
        )
        postInvalidateOnAnimation()
      } else {
        scrollXPos = targetX
        scrollYPos = targetY
        clampScrollBounds()
        updateVisiblePageAndPreload()
        requestTileSettle()
        invalidate()
      }
    }

    fun scrollToTop(animated: Boolean) {
      clearSelectionInternal(notifyJs = true)
      scrollToPage(1, 0f, animated)
    }

    fun clearSelectionInternal(notifyJs: Boolean) {
      val hadSelection = activeSelection != null || selectionToolbarVisible
      mainHandler.removeCallbacks(edgeScrollRunnable)
      selectionManipulating = null
      selectionPageIndex = -1
      selectionAnchorIdx = -1
      selectionFocusIdx = -1
      selectionWordStart = -1
      selectionWordEnd = -1
      activeSelection = null
      selectionToolbarVisible = false
      if (notifyJs && hadSelection) {
        onSelectionDismissed(emptyMap())
      }
      if (hadSelection) {
        invalidate()
      }
    }

    private fun hideSelectionToolbarDuringMotion() {
      if (selectionToolbarVisible) {
        selectionToolbarVisible = false
        onSelectionDismissed(emptyMap())
      }
    }

    private fun beginSelectionFromTextIndex(
      pageIndex: Int,
      textIndex: PageTextIndex,
      normX: Float,
      normY: Float,
    ) {
      val hitIdx = textIndex.hitTestStrict(normX, normY) ?: return
      val (wordStart, wordEnd) = textIndex.expandToWord(hitIdx)
      val geom = textIndex.computeSelectionGeometry(wordStart, wordEnd) ?: return

      hideSelectionToolbarDuringMotion()
      selectionPageIndex = pageIndex
      selectionAnchorIdx = wordStart
      selectionFocusIdx = wordEnd
      selectionWordStart = wordStart
      selectionWordEnd = wordEnd
      activeSelection = geom

      performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
      parent?.requestDisallowInterceptTouchEvent(true)

      if (activePointerDown) {
        selectionManipulating = SelectionManipulating.GESTURE
      } else {
        selectionManipulating = null
        emitActiveSelectionToJs()
      }
      invalidate()
    }

    private fun updateSelectionDragAtScreenPoint(
      mode: SelectionManipulating,
      screenX: Float,
      screenY: Float,
    ) {
      val pageIdx = selectionPageIndex
      if (pageIdx !in 0 until numPages) return
      val textIndex = pageTextIndices[pageIdx] ?: return

      val probeScreenX = if (mode == SelectionManipulating.GESTURE) screenX else screenX + selectionDragOffsetX
      val probeScreenY = if (mode == SelectionManipulating.GESTURE) screenY else screenY + selectionDragOffsetY

      val pageLeft = horizontalPaddingPx - scrollXPos
      val pageTop = pageTopDocY(pageIdx) - scrollYPos
      val pageW = max(pageScaledWidthPx(), 1f)
      val pageH = max(pageScaledHeightPx(pageIdx), 1f)
      val normX = ((probeScreenX - pageLeft) / pageW).coerceIn(0f, 1f)
      val normY = ((probeScreenY - pageTop) / pageH).coerceIn(0f, 1f)

      val caretIdx = textIndex.hitTestNearest(normX, normY) ?: return
      when (mode) {
        SelectionManipulating.START_HANDLE -> {
          selectionAnchorIdx = caretIdx
        }
        SelectionManipulating.END_HANDLE -> {
          selectionFocusIdx = caretIdx
        }
        SelectionManipulating.GESTURE -> {
          if (selectionWordStart >= 0 && selectionWordEnd >= 0) {
            when {
              caretIdx < selectionWordStart -> {
                selectionAnchorIdx = caretIdx
                selectionFocusIdx = selectionWordEnd
              }
              caretIdx > selectionWordEnd -> {
                selectionAnchorIdx = selectionWordStart
                selectionFocusIdx = caretIdx
              }
              else -> {
                selectionAnchorIdx = selectionWordStart
                selectionFocusIdx = selectionWordEnd
              }
            }
          } else {
            selectionFocusIdx = caretIdx
          }
        }
      }
      textIndex.computeSelectionGeometry(selectionAnchorIdx, selectionFocusIdx)?.let { geom ->
        activeSelection = geom
        invalidate()
      }
    }

    private fun finishSelectionManipulation() {
      selectionManipulating = null
      val pageIdx = selectionPageIndex
      val textIndex = pageTextIndices[pageIdx]
      if (pageIdx in 0 until numPages && textIndex != null && selectionAnchorIdx >= 0 && selectionFocusIdx >= 0) {
        val lo = min(selectionAnchorIdx, selectionFocusIdx)
        val hi = max(selectionAnchorIdx, selectionFocusIdx)
        selectionAnchorIdx = lo
        selectionFocusIdx = hi
        activeSelection = textIndex.computeSelectionGeometry(lo, hi)
      }
      emitActiveSelectionToJs()
      invalidate()
    }

    private fun selectionHandleDrawOrigin(kind: SelectionManipulating): Pair<Float, Float>? {
      val geom = activeSelection ?: return null
      val pageIdx = selectionPageIndex
      if (pageIdx !in 0 until numPages) return null
      val pageLeft = horizontalPaddingPx - scrollXPos
      val pageTop = pageTopDocY(pageIdx) - scrollYPos
      val pageW = pageScaledWidthPx()
      val pageH = pageScaledHeightPx(pageIdx)

      val tipX = if (kind == SelectionManipulating.START_HANDLE) {
        pageLeft + geom.startAnchor.left * pageW
      } else {
        pageLeft + geom.endAnchor.right * pageW
      }
      val tipY = if (kind == SelectionManipulating.START_HANDLE) {
        pageTop + geom.startAnchor.bottom * pageH
      } else {
        pageTop + geom.endAnchor.bottom * pageH
      }

      val rawLeft = if (kind == SelectionManipulating.START_HANDLE) tipX - handleSizePx else tipX
      val drawLeft = rawLeft.coerceIn(0f, max(0f, width.toFloat() - handleSizePx))
      val rawTop = tipY - 1f * density
      val drawTop = if (rawTop + handleSizePx > height) {
        max(0f, height.toFloat() - handleSizePx)
      } else {
        rawTop
      }
      return drawLeft to drawTop
    }

    private fun selectionAnchorCenterOnScreen(kind: SelectionManipulating): Pair<Float, Float>? {
      val geom = activeSelection ?: return null
      val pageIdx = selectionPageIndex
      if (pageIdx !in 0 until numPages) return null
      val pageLeft = horizontalPaddingPx - scrollXPos
      val pageTop = pageTopDocY(pageIdx) - scrollYPos
      val pageW = pageScaledWidthPx()
      val pageH = pageScaledHeightPx(pageIdx)
      val anchor = if (kind == SelectionManipulating.START_HANDLE) geom.startAnchor else geom.endAnchor
      val cx = pageLeft + (anchor.left + anchor.right) * 0.5f * pageW
      val cy = pageTop + (anchor.top + anchor.bottom) * 0.5f * pageH
      return cx to cy
    }

    private fun findSelectionHandleNear(screenX: Float, screenY: Float): SelectionManipulating? {
      if (activeSelection == null || selectionPageIndex !in 0 until numPages) return null
      val outerPad = 14f * density
      val innerPad = 8f * density
      val topPad = 4f * density
      val bottomPad = 18f * density

      fun distSqFor(kind: SelectionManipulating): Float? {
        val (drawLeft, drawTop) = selectionHandleDrawOrigin(kind) ?: return null
        val boxLeft = drawLeft - (if (kind == SelectionManipulating.START_HANDLE) outerPad else innerPad)
        val boxRight = drawLeft + handleSizePx + (if (kind == SelectionManipulating.START_HANDLE) innerPad else outerPad)
        val boxTop = drawTop - topPad
        val boxBottom = drawTop + handleSizePx + bottomPad
        if (screenX < boxLeft || screenX > boxRight || screenY < boxTop || screenY > boxBottom) return null
        val cx = drawLeft + handleSizePx * 0.5f
        val cy = drawTop + handleSizePx * 0.5f
        val dx = screenX - cx
        val dy = screenY - cy
        return dx * dx + dy * dy
      }

      val startDist = distSqFor(SelectionManipulating.START_HANDLE)
      val endDist = distSqFor(SelectionManipulating.END_HANDLE)
      return when {
        startDist == null && endDist == null -> null
        startDist != null && endDist != null -> if (startDist <= endDist) SelectionManipulating.START_HANDLE else SelectionManipulating.END_HANDLE
        startDist != null -> SelectionManipulating.START_HANDLE
        else -> SelectionManipulating.END_HANDLE
      }
    }

    private fun emitActiveSelectionToJs() {
      val geom = activeSelection
      val pageIdx = selectionPageIndex
      if (geom == null || pageIdx !in 0 until numPages || width <= 0 || height <= 0) {
        hideSelectionToolbarDuringMotion()
        return
      }
      val pageLeft = horizontalPaddingPx - scrollXPos
      val pageTop = pageTopDocY(pageIdx) - scrollYPos
      val pageW = pageScaledWidthPx()
      val pageH = pageScaledHeightPx(pageIdx)

      val screenLeft = pageLeft + geom.boundingRect.left * pageW
      val screenTop = pageTop + geom.boundingRect.top * pageH
      val screenRight = pageLeft + geom.boundingRect.right * pageW
      val screenBottom = pageTop + geom.boundingRect.bottom * pageH

      if (screenBottom <= 4f || screenTop >= height - 4f || screenRight <= 4f || screenLeft >= width - 4f) {
        hideSelectionToolbarDuringMotion()
        return
      }

      selectionToolbarVisible = true
      onSelectionChanged(
        mapOf(
          "page" to (pageIdx + 1),
          "text" to geom.text,
          "rect" to mapOf(
            "left" to (screenLeft / density).toDouble(),
            "top" to (screenTop / density).toDouble(),
            "right" to (screenRight / density).toDouble(),
            "bottom" to (screenBottom / density).toDouble(),
          ),
          "viewport" to mapOf(
            "width" to (width / density).toDouble(),
            "height" to (height / density).toDouble(),
          ),
        ),
      )
    }

    private fun drawTeardropHandle(canvas: Canvas, kind: SelectionManipulating) {
      val (drawLeft, drawTop) = selectionHandleDrawOrigin(kind) ?: return
      val r = handleSizePx * 0.5f
      canvas.drawCircle(drawLeft + r, drawTop + r, r, selectionHandlePaint)
      if (kind == SelectionManipulating.START_HANDLE) {
        // Square top-right corner pointing at selection start edge.
        dstRect.set(drawLeft + r, drawTop, drawLeft + handleSizePx, drawTop + r)
      } else {
        // Square top-left corner pointing at selection end edge.
        dstRect.set(drawLeft, drawTop, drawLeft + r, drawTop + r)
      }
      canvas.drawRect(dstRect, selectionHandlePaint)
    }

    private fun findPageAtScreenPoint(screenX: Float, screenY: Float): Pair<Int, Pair<Float, Float>>? {
      if (numPages <= 0 || width <= 0) return null
      val docX = scrollXPos + screenX
      val docY = scrollYPos + screenY
      val pageLeft = horizontalPaddingPx
      val pageW = pageScaledWidthPx()
      if (docX < pageLeft || docX > pageLeft + pageW) return null

      var y = pageGapPx
      for (i in 0 until numPages) {
        val pageH = pageScaledHeightPx(i)
        if (docY >= y && docY <= y + pageH) {
          val normX = ((docX - pageLeft) / max(pageW, 1f)).coerceIn(0f, 1f)
          val normY = ((docY - y) / max(pageH, 1f)).coerceIn(0f, 1f)
          return i to (normX to normY)
        }
        y += pageH + pageGapPx
      }
      return null
    }

    private fun updateVisiblePageAndPreload() {
      if (numPages <= 0 || width <= 0 || height <= 0) return
      val gen = docGeneration.get()
      val focusDocY = scrollYPos + min(height * 0.3f, 96f * density)
      val atBottom = scrollYPos >= maxScrollY() - 2f

      var chosenPage = 1
      var y = pageGapPx
      var firstVisibleIdx = numPages - 1
      var lastVisibleIdx = 0
      val viewTop = scrollYPos
      val viewBottom = scrollYPos + height.toFloat()

      for (i in 0 until numPages) {
        val h = pageScaledHeightPx(i)
        val bottom = y + h
        if (bottom >= viewTop && y <= viewBottom) {
          firstVisibleIdx = min(firstVisibleIdx, i)
          lastVisibleIdx = max(lastVisibleIdx, i)
        }
        if (focusDocY >= y - pageGapPx * 0.5f && focusDocY <= bottom + pageGapPx * 0.5f) {
          chosenPage = i + 1
        }
        y = bottom + pageGapPx
      }
      if (atBottom && lastVisibleIdx == numPages - 1) {
        chosenPage = numPages
      }

      val showBackTop = scrollYPos > 400f * density
      if (chosenPage != currentVisiblePage || showBackTop != lastReportedShowBackTop) {
        currentVisiblePage = chosenPage
        lastReportedShowBackTop = showBackTop
        onPageChanged(
          mapOf(
            "page" to chosenPage,
            "numPages" to numPages,
            "showBackTop" to showBackTop,
          ),
        )
      }

      // Request Tier-1 base bitmaps for visible pages + 1 adjacent page ahead and behind.
      val preloadStart = (firstVisibleIdx - 1).coerceAtLeast(0)
      val preloadEnd = (lastVisibleIdx + 1).coerceAtMost(numPages - 1)
      preloadWindowStart = preloadStart
      preloadWindowEnd = preloadEnd
      // Prioritize visible pages first, then neighbors.
      for (i in firstVisibleIdx..lastVisibleIdx) {
        if (i in 0 until numPages) requestBasePage(gen, i)
      }
      for (i in preloadStart..preloadEnd) {
        if (i < firstVisibleIdx || i > lastVisibleIdx) requestBasePage(gen, i)
      }
    }

    private fun baseCacheKey(gen: Int, pageIndex: Int, q: Int): String = "$gen:$pageIndex:$q"

    private fun ensureActiveDocumentOnWorker(expectedGen: Int): Pair<PdfDocument, JoxRangePdfSource>? {
      if (docGeneration.get() != expectedGen) return null
      val existingDoc = activeDoc
      val existingSource = activeSource
      if (existingDoc != null && existingSource != null && !existingDoc.isClosed && !existingSource.taintedByReadFailure) {
        return existingDoc to existingSource
      }
      closeActiveDocumentOnWorker()
      val url = activeUrl
      if (url.isBlank() || docGeneration.get() != expectedGen) return null
      val blockCache = JoxPdfBlockCache.shared(context.cacheDir)
      val reopenedSource = blockCache.openSource(url, activeJoxObjectKey)
      if (docGeneration.get() != expectedGen) {
        reopenedSource.close()
        return null
      }
      val reopenedDoc = try {
        JojoPdfSystemFontInstaller.ensureInstalled(context, pdfiumCore)
        pdfiumCore.newDocument(reopenedSource)
      } catch (err: Throwable) {
        reopenedSource.close()
        throw err
      }
      if (reopenedSource.taintedByReadFailure) {
        val readErr = reopenedSource.consumeReadError()
        runCatching { reopenedDoc.close() }
        runCatching { reopenedSource.close() }
        throw readErr ?: IOException("PDF 文档重新打开失败")
      }
      val firstSpec = pageSpecs[0] ?: reopenedDoc.openPage(0).use { firstPage ->
        val w = firstPage.getPageWidthPoint().toFloat().coerceAtLeast(1f)
        val h = firstPage.getPageHeightPoint().toFloat().coerceAtLeast(1f)
        val rot = firstPage.getPageRotation().coerceAtLeast(0)
        PageDimensionSpec(w, w, h, rot).also { pageSpecs[0] = it }
      }
      activeSource = reopenedSource
      activeDoc = reopenedDoc
      referenceSpec = ReferencePageSpec(firstSpec.fullWidthPt, firstSpec.heightPt, firstSpec.rotation)
      return reopenedDoc to reopenedSource
    }

    private fun requestBasePage(gen: Int, pageIndex: Int, forceRender: Boolean = false) {
      if (failedPages.contains(pageIndex)) return
      val q = quality
      val key = baseCacheKey(gen, pageIndex, q)
      if (baseBitmapCache.get(key) != null) return
      if (!inFlightBasePages.add(key)) return

      val fitWidth = basePageWidthPx()
      renderExecutor.execute {
        try {
          if (docGeneration.get() != gen) return@execute
          val nearVisible = pageIndex in preloadWindowStart..preloadWindowEnd ||
            abs(pageIndex - (currentVisiblePage - 1)) <= 1
          if (!forceRender && !nearVisible) return@execute
          val (doc, source) = ensureActiveDocumentOnWorker(gen) ?: return@execute
          doc.openPage(pageIndex).use { page ->
            val prevRatio = pageAspectRatio(pageIndex)
            val spec = ensurePageSpecOnWorker(doc, page, pageIndex)
            // basePageWidthPx() is already in physical screen pixels (dp * density).
            // Broadsheet scans (e.g. 8-column People's Daily) need higher pixel density so small CJK
            // strokes stay crisp even at 100% fit-width and light zoom.
            val qualityMultiplier = when (q) {
              1 -> 1.0f
              2 -> 1.45f
              else -> 1.90f
            }
            val maxBasePixels = when (q) {
              1 -> 4_500_000f
              2 -> 8_500_000f
              else -> 13_500_000f
            }
            val rawTargetW = max(1, (fitWidth * qualityMultiplier).roundToInt())
            val rawTargetH = max(1, (rawTargetW / spec.aspectRatio).roundToInt())
            val capScale = min(1f, kotlin.math.sqrt(maxBasePixels / (rawTargetW.toFloat() * rawTargetH.toFloat())))
            val bmpW = max(1, (rawTargetW * capScale).roundToInt())
            val bmpH = max(1, (rawTargetH * capScale).roundToInt())
            val fullDrawW = max(bmpW, (bmpW * (spec.fullWidthPt / max(spec.effectiveWidthPt, 1f))).roundToInt())

            val bitmap = Bitmap.createBitmap(bmpW, bmpH, Bitmap.Config.ARGB_8888)
            bitmap.eraseColor(Color.WHITE)
            page.renderPageBitmap(bitmap, 0, 0, fullDrawW, bmpH, false, false, Color.WHITE, Color.WHITE)

            if (source.taintedByReadFailure) {
              bitmap.recycle()
              val readErr = source.consumeReadError()
              throw readErr ?: IOException("PDF 页面数据分片加载失败")
            }

            if (docGeneration.get() != gen) {
              bitmap.recycle()
              return@execute
            }
            baseBitmapCache.put(key, bitmap)
            mainHandler.post {
              if (docGeneration.get() != gen) return@post
              if (abs(spec.aspectRatio - prevRatio) > 0.005f) {
                clampScrollBounds()
              }
              invalidate()
            }
          }
        } catch (_: Throwable) {
          if (activeSource?.taintedByReadFailure == true) {
            activeSource?.consumeReadError()
            closeActiveDocumentOnWorker()
          }
          if (docGeneration.get() == gen) {
            failedPages.add(pageIndex)
            mainHandler.post { invalidate() }
          }
        } finally {
          inFlightBasePages.remove(key)
        }
      }
    }

    private fun quantizedZoomBucket(zoom: Float): Int {
      return when {
        zoom < 1.08f -> 100
        zoom < 1.65f -> 160
        zoom < 2.45f -> 230
        zoom < 3.3f -> 310
        else -> 400
      }
    }

    private fun requestTileSettle() {
      mainHandler.removeCallbacks(tileSettleRunnable)
      if (currentZoom <= 1.08f || numPages <= 0) return
      mainHandler.postDelayed(tileSettleRunnable, 90L)
    }

    private fun scheduleVisibleTiles() {
      if (isPinching || numPages <= 0 || width <= 0 || height <= 0 || currentZoom <= 1.08f) return
      val gen = docGeneration.get()
      val passGen = tilePassGeneration.incrementAndGet()
      val bucket = quantizedZoomBucket(currentZoom)
      val bucketZoom = bucket / 100f
      val q = quality
      val qualityScale = when (q) {
        1 -> 1.0f
        2 -> 1.35f
        else -> 1.70f
      }
      val baseFitW = basePageWidthPx()

      val viewLeftInPage = (scrollXPos - horizontalPaddingPx).coerceAtLeast(0f)
      val viewRightInPage = (scrollXPos + width - horizontalPaddingPx).coerceAtLeast(0f)
      val viewTop = scrollYPos
      val viewBottom = scrollYPos + height.toFloat()

      var pageY = pageGapPx
      for (pageIndex in 0 until numPages) {
        val pageH = pageScaledHeightPx(pageIndex)
        val pageBottom = pageY + pageH
        if (pageBottom >= viewTop && pageY <= viewBottom && !failedPages.contains(pageIndex)) {
          val aspect = pageAspectRatio(pageIndex)
          val virtualW = max(1, (baseFitW * bucketZoom * qualityScale).roundToInt())
          val virtualH = max(1, (virtualW / aspect).roundToInt())
          val pageToVirtual = virtualW.toFloat() / max(pageScaledWidthPx(), 1f)

          val visLeftVirt = (viewLeftInPage * pageToVirtual).toInt().coerceIn(0, virtualW)
          val visRightVirt = ceil(viewRightInPage * pageToVirtual).toInt().coerceIn(0, virtualW)
          val visTopVirt = ((viewTop - pageY).coerceAtLeast(0f) * pageToVirtual).toInt().coerceIn(0, virtualH)
          val visBottomVirt = ceil((viewBottom - pageY).coerceAtMost(pageH) * pageToVirtual).toInt().coerceIn(0, virtualH)

          if (visRightVirt > visLeftVirt && visBottomVirt > visTopVirt) {
            val colStart = visLeftVirt / tileSizePx
            val colEnd = (visRightVirt - 1) / tileSizePx
            val rowStart = visTopVirt / tileSizePx
            val rowEnd = (visBottomVirt - 1) / tileSizePx

            for (row in rowStart..rowEnd) {
              for (col in colStart..colEnd) {
                val tileKey = TileKey(gen, pageIndex, bucket, q, col, row)
                if (tileBitmapCache.get(tileKey) != null) continue
                if (!inFlightTiles.add(tileKey)) continue

                renderExecutor.execute {
                  try {
                    if (docGeneration.get() != gen || tilePassGeneration.get() != passGen) return@execute
                    val (doc, source) = ensureActiveDocumentOnWorker(gen) ?: return@execute
                    doc.openPage(pageIndex).use { page ->
                      val spec = ensurePageSpecOnWorker(doc, page, pageIndex)
                      val cropX = col * tileSizePx
                      val cropY = row * tileSizePx
                      val tileW = min(tileSizePx, virtualW - cropX)
                      val tileH = min(tileSizePx, virtualH - cropY)
                      if (tileW <= 0 || tileH <= 0) return@use
                      val fullVirtualW = max(
                        virtualW,
                        (virtualW * (spec.fullWidthPt / max(spec.effectiveWidthPt, 1f))).roundToInt(),
                      )
                      val tileBmp = Bitmap.createBitmap(tileW, tileH, Bitmap.Config.ARGB_8888)
                      tileBmp.eraseColor(Color.WHITE)
                      page.renderPageBitmap(
                        tileBmp,
                        -cropX,
                        -cropY,
                        fullVirtualW,
                        virtualH,
                        false,
                        false,
                        Color.WHITE,
                        Color.WHITE,
                      )
                      if (source.taintedByReadFailure) {
                        tileBmp.recycle()
                        val readErr = source.consumeReadError()
                        throw readErr ?: IOException("PDF 高清瓦片加载失败")
                      }
                      if (docGeneration.get() != gen) {
                        tileBmp.recycle()
                        return@use
                      }
                      tileBitmapCache.put(tileKey, tileBmp)
                      mainHandler.post {
                        if (docGeneration.get() == gen) invalidate()
                      }
                    }
                  } catch (_: Throwable) {
                    if (activeSource?.taintedByReadFailure == true) {
                      activeSource?.consumeReadError()
                      closeActiveDocumentOnWorker()
                    }
                  } finally {
                    inFlightTiles.remove(tileKey)
                  }
                }
              }
            }
          }
        }
        pageY = pageBottom + pageGapPx
      }
    }

    override fun onDraw(canvas: Canvas) {
      super.onDraw(canvas)
      if (numPages <= 0 || width <= 0 || height <= 0) return

      val gen = docGeneration.get()
      val paint = if (eInkMode) eInkPaint else bitmapPaint
      val pageLeftScreen = horizontalPaddingPx - scrollXPos
      val scaledPageW = pageScaledWidthPx()
      val viewHeight = height.toFloat()
      val bucket = quantizedZoomBucket(currentZoom)
      val bucketZoom = bucket / 100f
      val qualityScale = when (quality) {
        1 -> 1.0f
        2 -> 1.35f
        else -> 1.70f
      }
      val baseFitW = basePageWidthPx()

      var docY = pageGapPx
      for (pageIndex in 0 until numPages) {
        val scaledPageH = pageScaledHeightPx(pageIndex)
        val topScreen = docY - scrollYPos
        val bottomScreen = topScreen + scaledPageH

        if (bottomScreen >= -48f && topScreen <= viewHeight + 48f) {
          val pageHasSelection = pageIndex == selectionPageIndex && activeSelection != null
          val layerSave = if (pageHasSelection) {
            canvas.saveLayer(pageLeftScreen, topScreen, pageLeftScreen + scaledPageW, bottomScreen, null)
          } else {
            -1
          }

          dstRect.set(pageLeftScreen, topScreen, pageLeftScreen + scaledPageW, bottomScreen)
          canvas.drawRect(dstRect, pageBgPaint)

          val baseBmp = baseBitmapCache.get(baseCacheKey(gen, pageIndex, quality))
          if (baseBmp != null && !baseBmp.isRecycled) {
            srcRect.set(0, 0, baseBmp.width, baseBmp.height)
            canvas.drawBitmap(baseBmp, srcRect, dstRect, paint)
          } else if (failedPages.contains(pageIndex)) {
            val centerX = (dstRect.left + dstRect.right) * 0.5f
            val centerY = (topScreen + bottomScreen) * 0.5f
            canvas.drawText("第 ${pageIndex + 1} 页加载失败", centerX, centerY - 10f * density, placeholderTextPaint)
            canvas.drawText("轻触此处重试", centerX, centerY + 14f * density, retryTextPaint)
          } else {
            requestBasePage(gen, pageIndex)
            val centerX = (dstRect.left + dstRect.right) * 0.5f
            val textBaselineOffset = -(placeholderTextPaint.descent() + placeholderTextPaint.ascent()) * 0.5f
            val centerY = (topScreen + bottomScreen) * 0.5f + textBaselineOffset
            canvas.drawText("正在加载第 ${pageIndex + 1} 页…", centerX, centerY, placeholderTextPaint)
          }

          // Overlay crisp high-DPI tiles when zoomed in.
          if (currentZoom > 1.08f && !failedPages.contains(pageIndex)) {
            val aspect = pageAspectRatio(pageIndex)
            val virtualW = max(1, (baseFitW * bucketZoom * qualityScale).roundToInt())
            val virtualH = max(1, (virtualW / aspect).roundToInt())
            val virtualToScreen = scaledPageW / virtualW.toFloat()
            val cols = ceil(virtualW.toFloat() / tileSizePx).toInt()
            val rows = ceil(virtualH.toFloat() / tileSizePx).toInt()

            for (row in 0 until rows) {
              val tileTopScreen = topScreen + row * tileSizePx * virtualToScreen
              val tileH = min(tileSizePx, virtualH - row * tileSizePx)
              val tileBottomScreen = tileTopScreen + tileH * virtualToScreen
              if (tileBottomScreen < 0f || tileTopScreen > viewHeight) continue

              for (col in 0 until cols) {
                val tileLeftScreen = pageLeftScreen + col * tileSizePx * virtualToScreen
                val tileW = min(tileSizePx, virtualW - col * tileSizePx)
                val tileRightScreen = tileLeftScreen + tileW * virtualToScreen
                if (tileRightScreen < 0f || tileLeftScreen > width) continue

                val tileBmp = tileBitmapCache.get(TileKey(gen, pageIndex, bucket, quality, col, row))
                if (tileBmp != null && !tileBmp.isRecycled) {
                  srcRect.set(0, 0, tileBmp.width, tileBmp.height)
                  dstRect.set(tileLeftScreen, tileTopScreen, tileRightScreen, tileBottomScreen)
                  canvas.drawBitmap(tileBmp, srcRect, dstRect, paint)
                }
              }
            }
          }

          // Draw search / outline highlight rectangles.
          if (pageIndex == highlightPageIndex && highlightRects.isNotEmpty()) {
            val pad = 2f * density
            for (hl in highlightRects) {
              dstRect.set(
                pageLeftScreen + hl.left * scaledPageW - pad,
                topScreen + hl.top * scaledPageH - pad,
                pageLeftScreen + hl.right * scaledPageW + pad,
                topScreen + hl.bottom * scaledPageH + pad,
              )
              canvas.drawRect(dstRect, highlightFillPaint)
              canvas.drawRect(dstRect, highlightStrokePaint)
            }
          }

          // Draw native text-selection multiply bands (#e6c5c5 over ink, matching JOJO selfSelection).
          if (pageHasSelection) {
            val sel = activeSelection
            val bandPaint = if (eInkMode) selectionEInkBandPaint else selectionBandPaint
            val minBandW = max(2f * density, 2f)
            if (sel != null) {
              for (band in sel.bands) {
                val bLeft = pageLeftScreen + band.left * scaledPageW
                val bRight = max(bLeft + minBandW, pageLeftScreen + band.right * scaledPageW)
                val bTop = topScreen + band.top * scaledPageH
                val bBottom = topScreen + band.bottom * scaledPageH
                dstRect.set(bLeft, bTop, bRight, bBottom)
                canvas.drawRect(dstRect, bandPaint)
              }
            }
            if (layerSave >= 0) {
              canvas.restoreToCount(layerSave)
            }
          }
        }
        docY += scaledPageH + pageGapPx
      }

      // Draw #8b1a1a 18dp teardrop selection handles above pages.
      if (activeSelection != null && selectionPageIndex in 0 until numPages) {
        drawTeardropHandle(canvas, SelectionManipulating.START_HANDLE)
        drawTeardropHandle(canvas, SelectionManipulating.END_HANDLE)
      }
    }

    private fun closeActiveDocumentOnWorker() {
      runCatching { activeDoc?.close() }
      activeDoc = null
      runCatching { activeSource?.close() }
      activeSource = null
      referenceSpec = null
    }

    fun dispose() {
      docGeneration.incrementAndGet()
      activeUrl = ""
      activeJoxObjectKey = null
      mainHandler.removeCallbacksAndMessages(null)
      zoomAnimator?.cancel()
      scroller.forceFinished(true)
      baseBitmapCache.evictAll()
      tileBitmapCache.evictAll()
      renderExecutor.execute {
        closeActiveDocumentOnWorker()
      }
    }
  }
}
