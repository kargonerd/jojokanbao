import ExpoModulesCore
import PDFKit
import UIKit

final class JojoPdfView: ExpoView {
  let onDocumentLoaded = EventDispatcher()
  let onDocumentError = EventDispatcher()
  let onPageChanged = EventDispatcher()
  let onZoomChanged = EventDispatcher()
  let onSearchResult = EventDispatcher()
  let onSelectionChanged = EventDispatcher()
  let onSelectionDismissed = EventDispatcher()

  private let pdfView = PDFView()
  private var activeKey = ""
  private var loadGeneration = 0

  var urlProp: String = ""
  var joxObjectKeyProp: String?
  var initialPageProp: Int = 1
  var qualityProp: Int = 2
  var zoomProp: Double = 1.0
  var eInkModeProp: Bool = false
  var searchQueryProp: String = ""
  var searchQuoteProp: String?
  var searchPageProp: Int = 0
  var highlightTitleProp: String?
  var highlightPageProp: Int = 0
  var highlightTokenProp: Int = 0

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    backgroundColor = .white
    pdfView.autoScales = true
    pdfView.displayMode = .singlePageContinuous
    pdfView.displayDirection = .vertical
    if #available(iOS 12.0, *) {
      pdfView.pageShadowsEnabled = false
    }
    pdfView.backgroundColor = .white
    pdfView.translatesAutoresizingMaskIntoConstraints = false
    addSubview(pdfView)
    NSLayoutConstraint.activate([
      pdfView.leadingAnchor.constraint(equalTo: leadingAnchor),
      pdfView.trailingAnchor.constraint(equalTo: trailingAnchor),
      pdfView.topAnchor.constraint(equalTo: topAnchor),
      pdfView.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])

    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handlePageChanged),
      name: .PDFViewPageChanged,
      object: pdfView
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleScaleChanged),
      name: .PDFViewScaleChanged,
      object: pdfView
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleSelectionChanged),
      name: .PDFViewSelectionChanged,
      object: pdfView
    )
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
  }

  func applyProps() {
    let key = "\(urlProp)|\(joxObjectKeyProp ?? "")"
    if key != activeKey {
      activeKey = key
      loadDocument()
      return
    }
    let fitScale = pdfView.scaleFactorForSizeToFit
    if fitScale > 0 {
      let target = fitScale * CGFloat(max(1.0, min(4.0, zoomProp)))
      if abs(pdfView.scaleFactor - target) > 0.05 {
        pdfView.scaleFactor = target
      }
    }
    applySearchOrHighlight()
  }

  private func loadDocument() {
    loadGeneration += 1
    let gen = loadGeneration
    let url = urlProp
    let joxKey = joxObjectKeyProp
    let initialPage = max(1, initialPageProp)
    guard !url.isEmpty else {
      pdfView.document = nil
      return
    }

    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      do {
        let provider = try JojoPdfRangeCache.shared.makeDataProvider(urlString: url, joxObjectKey: joxKey)
        guard let cgDoc = CGPDFDocument(provider),
              let data = Self.extractOutlineAndDocument(cgDoc: cgDoc, provider: provider, urlString: url, joxKey: joxKey) else {
          throw NSError(domain: "JojoPdf", code: -5, userInfo: [NSLocalizedDescriptionKey: "无法打开 PDF 文档"])
        }
        DispatchQueue.main.async {
          guard let self = self, self.loadGeneration == gen else { return }
          self.pdfView.document = data.0
          let fit = max(0.1, self.pdfView.scaleFactorForSizeToFit)
          self.pdfView.minScaleFactor = fit
          self.pdfView.maxScaleFactor = fit * 4.0
          self.pdfView.scaleFactor = fit
          let count = data.0.pageCount
          let clamped = min(max(1, initialPage), max(1, count))
          if let page = data.0.page(at: clamped - 1) {
            self.pdfView.go(to: page)
          }
          self.onDocumentLoaded(["numPages": count, "outline": data.1])
          self.onPageChanged(["page": clamped, "numPages": count, "showBackTop": clamped > 1])
          self.applySearchOrHighlight()
        }
      } catch {
        DispatchQueue.main.async {
          guard let self = self, self.loadGeneration == gen else { return }
          self.onDocumentError(["message": error.localizedDescription])
        }
      }
    }
  }

  private static func extractOutlineAndDocument(
    cgDoc: CGPDFDocument,
    provider: CGDataProvider,
    urlString: String,
    joxKey: String?
  ) -> (PDFDocument, [[String: Any]])? {
    // Prefer PDFDocument initialized via exported/cached data when needed;
    // CGPDFDocument verifies stream readability immediately.
    guard let exported = try? JojoPdfRangeCache.shared.exportFullPdf(
      urlString: urlString,
      joxObjectKey: joxKey,
      filename: "active-\( abs(urlString.hashValue) ).pdf",
      onProgress: { _, _ in }
    ), let doc = PDFDocument(url: exported.0) else {
      let _ = cgDoc
      let _ = provider
      return nil
    }
    var outline: [[String: Any]] = []
    if let root = doc.outlineRoot {
      outline = serializeOutlineChildren(of: root, in: doc)
    }
    return (doc, outline)
  }

  private static func serializeOutlineChildren(of parent: PDFOutline, in doc: PDFDocument) -> [[String: Any]] {
    var items: [[String: Any]] = []
    for idx in 0..<parent.numberOfChildren {
      guard let child = parent.child(at: idx) else { continue }
      var pageNumber = 0
      if let destPage = child.destination?.page {
        let index = doc.index(for: destPage)
        if index != NSNotFound { pageNumber = index + 1 }
      }
      items.append([
        "title": (child.label ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
        "page": pageNumber,
        "items": serializeOutlineChildren(of: child, in: doc),
      ])
    }
    return items
  }

  private func applySearchOrHighlight() {
    guard let doc = pdfView.document else { return }
    let phrase = (searchQuoteProp?.isEmpty == false ? searchQuoteProp! : searchQueryProp).trimmingCharacters(in: .whitespacesAndNewlines)
    if !phrase.isEmpty, searchPageProp >= 1, searchPageProp <= doc.pageCount,
       let page = doc.page(at: searchPageProp - 1) {
      let selections = doc.findString(phrase, withOptions: [.caseInsensitive, .diacriticInsensitive])
        .filter { $0.pages.contains(page) }
      pdfView.highlightedSelections = selections
      if let first = selections.first {
        pdfView.go(to: first)
        onSearchResult(["status": "found", "matches": selections.count, "page": searchPageProp])
      } else {
        pdfView.go(to: page)
        let hasText = !(page.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        onSearchResult(["status": hasText ? "not-found" : "no-text", "matches": 0, "page": searchPageProp])
      }
      return
    }

    if let title = highlightTitleProp, !title.isEmpty, highlightPageProp >= 1, highlightPageProp <= doc.pageCount,
       let page = doc.page(at: highlightPageProp - 1) {
      let selections = doc.findString(title, withOptions: [.caseInsensitive])
        .filter { $0.pages.contains(page) }
      pdfView.highlightedSelections = selections
      if let first = selections.first {
        pdfView.go(to: first)
      } else {
        pdfView.go(to: page)
      }
    } else {
      pdfView.highlightedSelections = nil
    }
  }

  @objc private func handlePageChanged() {
    guard let doc = pdfView.document, let current = pdfView.currentPage else { return }
    let idx = doc.index(for: current)
    if idx != NSNotFound {
      onPageChanged([
        "page": idx + 1,
        "numPages": doc.pageCount,
        "showBackTop": idx > 0,
      ])
    }
  }

  @objc private func handleScaleChanged() {
    let fit = max(0.01, pdfView.scaleFactorForSizeToFit)
    let ratio = Double(max(1.0, min(4.0, pdfView.scaleFactor / fit)))
    onZoomChanged(["zoom": (ratio * 100.0).rounded() / 100.0])
  }

  @objc private func handleSelectionChanged() {
    guard let doc = pdfView.document,
          let selection = pdfView.currentSelection,
          let raw = selection.string?.trimmingCharacters(in: .whitespacesAndNewlines),
          !raw.isEmpty,
          let page = selection.pages.first else {
      onSelectionDismissed([:])
      return
    }
    let pageBounds = selection.bounds(for: page)
    let viewRect = pdfView.convert(pageBounds, from: page)
    let pageIdx = doc.index(for: page)
    onSelectionChanged([
      "page": pageIdx != NSNotFound ? pageIdx + 1 : 1,
      "text": raw,
      "rect": [
        "left": Double(viewRect.minX),
        "top": Double(viewRect.minY),
        "right": Double(viewRect.maxX),
        "bottom": Double(viewRect.maxY),
      ],
      "viewport": [
        "width": Double(bounds.width),
        "height": Double(bounds.height),
      ],
    ])
  }

  func clearSelection() {
    pdfView.clearSelection()
    onSelectionDismissed([:])
  }

  func goToPage(_ page: Int) {
    guard let doc = pdfView.document else { return }
    let clamped = min(max(1, page), max(1, doc.pageCount))
    if let target = doc.page(at: clamped - 1) {
      pdfView.go(to: target)
    }
  }

  func setZoom(_ zoom: Double) {
    let fit = max(0.1, pdfView.scaleFactorForSizeToFit)
    pdfView.scaleFactor = fit * CGFloat(max(1.0, min(4.0, zoom)))
  }
}
