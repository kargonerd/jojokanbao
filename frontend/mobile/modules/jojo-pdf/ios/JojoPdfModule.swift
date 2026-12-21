import ExpoModulesCore
import Foundation

public final class JojoPdfModule: Module {
  public func definition() -> ModuleDefinition {
    Name("JojoPdf")

    Events("onExportProgress")

    AsyncFunction("exportPdfAsync") { (exportId: String, url: String, joxObjectKey: String?, filename: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        do {
          let (fileURL, bytesWritten) = try JojoPdfRangeCache.shared.exportFullPdf(
            urlString: url,
            joxObjectKey: joxObjectKey,
            filename: filename
          ) { loadedBytes, totalBytes in
            self?.sendEvent("onExportProgress", [
              "exportId": exportId,
              "loadedBytes": loadedBytes,
              "totalBytes": totalBytes,
            ])
          }
          promise.resolve([
            "uri": fileURL.absoluteString,
            "path": fileURL.path,
            "bytesWritten": bytesWritten,
          ])
        } catch {
          promise.reject("ERR_JOJO_PDF_EXPORT", error.localizedDescription)
        }
      }
    }

    View(JojoPdfView.self) {
      Events(
        "onDocumentLoaded",
        "onDocumentError",
        "onPageChanged",
        "onZoomChanged",
        "onSearchResult",
        "onSelectionChanged",
        "onSelectionDismissed"
      )

      Prop("url") { (view: JojoPdfView, value: String?) in
        view.urlProp = value ?? ""
      }

      Prop("joxObjectKey") { (view: JojoPdfView, value: String?) in
        view.joxObjectKeyProp = value
      }

      Prop("initialPage") { (view: JojoPdfView, value: Int?) in
        view.initialPageProp = max(1, value ?? 1)
      }

      Prop("quality") { (view: JojoPdfView, value: Int?) in
        view.qualityProp = min(3, max(1, value ?? 2))
      }

      Prop("zoom") { (view: JojoPdfView, value: Double?) in
        view.zoomProp = min(4.0, max(1.0, value ?? 1.0))
      }

      Prop("eInkMode") { (view: JojoPdfView, value: Bool?) in
        view.eInkModeProp = value ?? false
      }

      Prop("searchQuery") { (view: JojoPdfView, value: String?) in
        view.searchQueryProp = value ?? ""
      }

      Prop("searchQuote") { (view: JojoPdfView, value: String?) in
        view.searchQuoteProp = value
      }

      Prop("searchPage") { (view: JojoPdfView, value: Int?) in
        view.searchPageProp = value ?? 0
      }

      Prop("highlightTitle") { (view: JojoPdfView, value: String?) in
        view.highlightTitleProp = value
      }

      Prop("highlightPage") { (view: JojoPdfView, value: Int?) in
        view.highlightPageProp = value ?? 0
      }

      Prop("highlightToken") { (view: JojoPdfView, value: Int?) in
        view.highlightTokenProp = value ?? 0
      }

      OnViewDidUpdateProps { (view: JojoPdfView) in
        view.applyProps()
      }

      AsyncFunction("goToPage") { (view: JojoPdfView, page: Int, _offsetRatio: Double?) in
        view.goToPage(page)
      }

      AsyncFunction("setZoom") { (view: JojoPdfView, zoom: Double) in
        view.setZoom(zoom)
      }

      AsyncFunction("scrollToTop") { (view: JojoPdfView) in
        view.goToPage(1)
      }

      AsyncFunction("clearSelection") { (view: JojoPdfView) in
        view.clearSelection()
      }
    }
  }
}
