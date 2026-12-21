package expo.modules.jojopdf

import android.net.Uri
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.concurrent.Executors

class JojoPdfModule : Module() {
  private val exportExecutor = Executors.newCachedThreadPool { runnable ->
    Thread(runnable, "jojo-pdf-export").apply { isDaemon = true }
  }

  override fun definition() = ModuleDefinition {
    Name("JojoPdf")

    Events("onExportProgress")

    AsyncFunction("exportPdfAsync") { exportId: String, url: String, joxObjectKey: String?, filename: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("ERR_JOJO_PDF_CONTEXT", "React context is unavailable", null)
        return@AsyncFunction
      }
      exportExecutor.execute {
        try {
          val safeName = sanitizeFilename(filename, exportId)
          val exportDir = File(context.cacheDir, "jojo-pdf-exports").apply { mkdirs() }
          val targetFile = File(exportDir, safeName)
          val cache = JoxPdfBlockCache.shared(context.cacheDir)
          val bytesWritten = cache.exportFullPdf(url, joxObjectKey, targetFile) { loadedBytes, totalBytes ->
            sendEvent(
              "onExportProgress",
              mapOf(
                "exportId" to exportId,
                "loadedBytes" to loadedBytes.toDouble(),
                "totalBytes" to totalBytes.toDouble(),
              ),
            )
          }
          promise.resolve(
            mapOf(
              "uri" to Uri.fromFile(targetFile).toString(),
              "path" to targetFile.absolutePath,
              "bytesWritten" to bytesWritten.toDouble(),
            ),
          )
        } catch (error: Throwable) {
          val message = error.message?.takeIf { it.isNotBlank() } ?: error.toString()
          promise.reject("ERR_JOJO_PDF_EXPORT", message, error)
        }
      }
    }

    OnDestroy {
      exportExecutor.shutdownNow()
    }

    View(JojoPdfView::class) {
      Events(
        "onDocumentLoaded",
        "onDocumentError",
        "onPageChanged",
        "onZoomChanged",
        "onSearchResult",
        "onSelectionChanged",
        "onSelectionDismissed",
      )

      Prop("url") { view: JojoPdfView, value: String? ->
        view.urlProp = value.orEmpty()
      }

      Prop("joxObjectKey") { view: JojoPdfView, value: String? ->
        view.joxObjectKeyProp = value
      }

      Prop("initialPage") { view: JojoPdfView, value: Int? ->
        view.initialPageProp = (value ?: 1).coerceAtLeast(1)
      }

      Prop("quality") { view: JojoPdfView, value: Int? ->
        view.qualityProp = (value ?: 2).coerceIn(1, 3)
      }

      Prop("zoom") { view: JojoPdfView, value: Double? ->
        view.zoomProp = (value?.toFloat() ?: 1f).coerceIn(1f, 4f)
      }

      Prop("eInkMode") { view: JojoPdfView, value: Boolean? ->
        view.eInkModeProp = value ?: false
      }

      Prop("searchQuery") { view: JojoPdfView, value: String? ->
        view.searchQueryProp = value.orEmpty()
      }

      Prop("searchQuote") { view: JojoPdfView, value: String? ->
        view.searchQuoteProp = value
      }

      Prop("searchPage") { view: JojoPdfView, value: Int? ->
        view.searchPageProp = value ?: 0
      }

      Prop("highlightTitle") { view: JojoPdfView, value: String? ->
        view.highlightTitleProp = value
      }

      Prop("highlightPage") { view: JojoPdfView, value: Int? ->
        view.highlightPageProp = value ?: 0
      }

      Prop("highlightToken") { view: JojoPdfView, value: Int? ->
        view.highlightTokenProp = value ?: 0
      }

      OnViewDidUpdateProps { view: JojoPdfView ->
        view.applyUpdatedProps()
      }

      OnViewDestroys { view: JojoPdfView ->
        view.destroyView()
      }

      AsyncFunction("goToPage") { view: JojoPdfView, page: Int, offsetRatio: Double? ->
        view.goToPage(page, offsetRatio ?: 0.0)
      }

      AsyncFunction("setZoom") { view: JojoPdfView, zoom: Double ->
        view.setZoomLevel(zoom)
      }

      AsyncFunction("scrollToTop") { view: JojoPdfView ->
        view.scrollToTop()
      }

      AsyncFunction("clearSelection") { view: JojoPdfView ->
        view.clearSelection()
      }
    }
  }

  private fun sanitizeFilename(filename: String, fallbackId: String): String {
    val sanitized = filename
      .replace(Regex("""[^\w.\-\u4e00-\u9fff()（）]"""), "_")
      .trimStart('.')
    return if (sanitized.lowercase().endsWith(".pdf")) sanitized else "${sanitized.ifBlank { fallbackId }}.pdf"
  }
}
