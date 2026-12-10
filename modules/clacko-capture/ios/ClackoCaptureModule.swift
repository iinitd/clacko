import ExpoModulesCore
import ImageIO
import PDFKit
import Photos
import UIKit
import UniformTypeIdentifiers
import WebKit

/**
 * Renders an HTML document into one tall PNG, or into a series of framed
 * slices.
 *
 * `takeSnapshot` is not used: a WKWebView that is not on screen lays out but
 * does not paint, so snapshotting it produced a correctly sized blank image.
 * Instead we print the page tree to a PDF. For a single image, WebKit paginates
 * at its 14,400-point limit and the continuous pages are stitched back
 * together. For slices, each range is printed separately, then framed and given
 * its own banner.
 */
public class ClackoCaptureModule: Module {
  private var capturer: LongImageCapturer?

  public func definition() -> ModuleDefinition {
    Name("ClackoCapture")

    AsyncFunction("captureLongImage") {
      (
        html: String,
        width: Double,
        settleMs: Double,
        styleJson: String,
        promise: Promise
      ) in
      let style = ExportLongStyle.parse(styleJson)
      DispatchQueue.main.async {
        self.capturer?.cancel()
        let capturer = LongImageCapturer(
          html: html,
          width: CGFloat(max(240, width)),
          settleMs: settleMs,
          mode: .long(style)
        ) { result in
          self.capturer = nil
          switch result {
          case .success(.single(let value)):
            promise.resolve(value)
          case .success(.slices):
            promise.resolve([])
          case .failure(let error):
            promise.reject("E_LONG_IMAGE", error.localizedDescription)
          }
        }
        self.capturer = capturer
        capturer.start()
      }
    }

    AsyncFunction("captureSplitImages") {
      (
        html: String,
        width: Double,
        settleMs: Double,
        flatRanges: [Double],
        styleJson: String,
        promise: Promise
      ) in
      let style = ExportCardStyle.parse(styleJson)
      var ranges: [(CGFloat, CGFloat)] = []
      var index = 0
      while index + 1 < flatRanges.count {
        let start = CGFloat(flatRanges[index])
        let end = CGFloat(flatRanges[index + 1])
        if end > start { ranges.append((start, end)) }
        index += 2
      }
      DispatchQueue.main.async {
        self.capturer?.cancel()
        let capturer = LongImageCapturer(
          html: html,
          width: CGFloat(max(240, width)),
          settleMs: settleMs,
          mode: .split(style, ranges: ranges)
        ) { result in
          self.capturer = nil
          switch result {
          case .success(.slices(let values)):
            promise.resolve(values)
          case .success(.single):
            promise.resolve([])
          case .failure(let error):
            promise.reject("E_SPLIT_IMAGE", error.localizedDescription)
          }
        }
        self.capturer = capturer
        capturer.start()
      }
    }

    AsyncFunction("saveImagesToPhotoLibrary") { (uris: [String], promise: Promise) in
      let urls = uris.compactMap { URL(string: $0) }.filter {
        $0.isFileURL && FileManager.default.fileExists(atPath: $0.path)
      }
      guard !urls.isEmpty, urls.count == uris.count else {
        promise.reject("E_PHOTO_SAVE", "The exported image file is missing.")
        return
      }

      // Add-only access is enough: the app writes the finished image and never
      // reads the user's library.
      PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
        guard status == .authorized || status == .limited else {
          promise.reject("E_PHOTO_PERMISSION", "Photo library access was not granted.")
          return
        }
        PHPhotoLibrary.shared().performChanges {
          for url in urls {
            PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL: url)
          }
        } completionHandler: { success, error in
          if let error {
            promise.reject("E_PHOTO_SAVE", error.localizedDescription)
          } else if success {
            promise.resolve(nil)
          } else {
            promise.reject("E_PHOTO_SAVE", "The images could not be saved.")
          }
        }
      }
    }

    AsyncFunction("shareImages") { (uris: [String], promise: Promise) in
      let urls = uris.compactMap { URL(string: $0) }.filter {
        $0.isFileURL && FileManager.default.fileExists(atPath: $0.path)
      }
      guard !urls.isEmpty else {
        promise.reject("E_SHARE", "The exported image file is missing.")
        return
      }
      DispatchQueue.main.async {
        guard let presenter = Self.topViewController() else {
          promise.reject("E_SHARE", "No view controller is available to present the share sheet.")
          return
        }
        let activity = UIActivityViewController(activityItems: urls, applicationActivities: nil)
        if let popover = activity.popoverPresentationController {
          popover.sourceView = presenter.view
          popover.sourceRect = CGRect(
            x: presenter.view.bounds.midX,
            y: presenter.view.bounds.maxY - 1,
            width: 1,
            height: 1
          )
          popover.permittedArrowDirections = []
        }
        presenter.present(activity, animated: true) {
          promise.resolve(nil)
        }
      }
    }

    OnDestroy {
      DispatchQueue.main.async {
        self.capturer?.cancel()
        self.capturer = nil
      }
    }
  }

  private static func topViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let window = scenes.flatMap { $0.windows }.first { $0.isKeyWindow }
      ?? scenes.first?.windows.first
    var top = window?.rootViewController
    // A controller that is on its way out cannot present anything, and UIKit
    // answers that by never calling the completion handler — which left the
    // export promise pending forever. Hand the sheet to the controller
    // underneath instead.
    while let presented = top?.presentedViewController, !presented.isBeingDismissed {
      top = presented
    }
    return top
  }
}

private enum CaptureOutput {
  case single([String: Any])
  case slices([[String: Any]])
}

private enum CaptureMode {
  case long(ExportLongStyle)
  case split(ExportCardStyle, ranges: [(CGFloat, CGFloat)])
}

private enum LongImageError: LocalizedError {
  case loadFailed(String)
  case measureFailed
  case emptyContent
  case tooTall
  case pdfFailed(String)
  case encodeFailed

  var errorDescription: String? {
    switch self {
    case .loadFailed(let message): return "Could not load the document: \(message)"
    case .measureFailed: return "Could not measure the document."
    case .emptyContent: return "The document has no content to export."
    case .tooTall: return "This document is too long to export as one image."
    case .pdfFailed(let message): return "Could not render the document: \(message)"
    case .encodeFailed: return "Could not encode the image."
    }
  }
}

@MainActor
private final class LongImageCapturer: NSObject, WKNavigationDelegate {
  private let html: String
  private let width: CGFloat
  private let settleSeconds: Double
  private let mode: CaptureMode
  private let completion: (Result<CaptureOutput, Error>) -> Void

  private var webView: WKWebView?
  private var timeout: DispatchWorkItem?
  private var isFinished = false
  /// Rendered banner strip, shared by every card in one export.
  private var bannerImage: UIImage?
  private var bannerPrinter: BannerPrinter?

  private let maxPixelHeight: CGFloat = 30_000

  init(
    html: String,
    width: CGFloat,
    settleMs: Double,
    mode: CaptureMode,
    completion: @escaping (Result<CaptureOutput, Error>) -> Void
  ) {
    self.html = html
    self.width = width
    // Give script-driven previews time to paint. Markdown only needs a beat;
    // web previews can mount a whole client-side app after `didFinish`.
    self.settleSeconds = max(0.1, min(5.0, settleMs / 1000))
    self.mode = mode
    self.completion = completion
  }

  func start() {
    let configuration = WKWebViewConfiguration()
    let webView = WKWebView(
      frame: CGRect(x: 0, y: 0, width: width, height: 900),
      configuration: configuration
    )
    webView.navigationDelegate = self
    webView.isOpaque = true
    webView.backgroundColor = .white
    webView.isUserInteractionEnabled = false
    webView.scrollView.isScrollEnabled = false
    self.webView = webView

    let timeout = DispatchWorkItem { [weak self] in
      self?.finish(.failure(LongImageError.loadFailed("timed out")))
    }
    self.timeout = timeout
    DispatchQueue.main.asyncAfter(deadline: .now() + 25, execute: timeout)

    webView.loadHTMLString(html, baseURL: nil)
  }

  func cancel() {
    finish(.failure(LongImageError.loadFailed("cancelled")))
  }

  private func finish(_ result: Result<CaptureOutput, Error>) {
    guard !isFinished else { return }
    isFinished = true
    timeout?.cancel()
    timeout = nil
    bannerPrinter?.cancel()
    bannerPrinter = nil
    webView?.stopLoading()
    webView?.navigationDelegate = nil
    webView = nil
    completion(result)
  }

  // MARK: - WKNavigationDelegate

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    // Let images, fonts and any client-side rendering settle before measuring.
    DispatchQueue.main.asyncAfter(deadline: .now() + settleSeconds) { [weak self] in
      self?.prepareForCapture(webView)
    }
  }

  func webView(
    _ webView: WKWebView,
    didFail navigation: WKNavigation!,
    withError error: Error
  ) {
    finish(.failure(LongImageError.loadFailed(error.localizedDescription)))
  }

  func webView(
    _ webView: WKWebView,
    didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    finish(.failure(LongImageError.loadFailed(error.localizedDescription)))
  }

  // MARK: - Rendering

  private func prepareForCapture(_ webView: WKWebView) {
    // The document shell sizes itself to the viewport for interactive reading.
    // For an export we want the document's natural height, so neutralise the
    // viewport-height rules the shell sets on html/body/#kel-flash/#kel-root.
    let css = """
    @page { margin: 0; }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      background: #ffffff !important;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    html, body, #kel-flash, #kel-root.tiptap {
      height: auto !important;
      min-height: 0 !important;
      max-height: none !important;
      overflow: visible !important;
    }
    #kel-root.tiptap { width: 100% !important; max-width: none !important; }
    """
    let script = """
    (function () {
      var style = document.createElement('style');
      style.setAttribute('data-clacko-export', '1');
      style.textContent = \(Self.javaScriptString(css));
      (document.head || document.documentElement).appendChild(style);
      return true;
    })();
    """

    webView.evaluateJavaScript(script) { [weak self] _, error in
      guard let self else { return }
      if let error {
        self.finish(.failure(LongImageError.loadFailed(error.localizedDescription)))
        return
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
        self.measure(webView)
      }
    }
  }

  private func measure(_ webView: WKWebView) {
    let script = """
    (function () {
      var root = document.getElementById('kel-root');
      var rootHeight = root ? Math.ceil(root.getBoundingClientRect().height) : 0;
      var bodyHeight = Math.ceil(document.body.scrollHeight);
      var docHeight = Math.ceil(document.documentElement.scrollHeight);
      return Math.max(rootHeight, bodyHeight, docHeight);
    })();
    """
    webView.evaluateJavaScript(script) { [weak self] value, error in
      guard let self else { return }
      if error != nil {
        self.finish(.failure(LongImageError.measureFailed))
        return
      }
      let measured = (value as? NSNumber)?.doubleValue ?? 0
      let height = CGFloat(measured)
      guard height >= 1 else {
        self.finish(.failure(LongImageError.emptyContent))
        return
      }
      switch self.mode {
      case .split(let style, _):
        // The banner is a page like any other: JS supplies its HTML, and this
        // prints it once, then drops the same picture into every card.
        self.prepareBanner(style) {
          self.renderSplits(webView, contentHeight: height)
        }
      case .long:
        self.renderSingle(webView, contentHeight: height)
      }
    }
  }

  // MARK: - Single image

  private func renderSingle(_ webView: WKWebView, contentHeight: CGFloat) {
    let configuration = WKPDFConfiguration()
    configuration.rect = CGRect(x: 0, y: 0, width: width, height: contentHeight)

    webView.createPDF(configuration: configuration) { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(let data):
        do {
          let output = try self.composeSingle(data)
          self.finish(.success(.single(output)))
        } catch {
          self.finish(.failure(error))
        }
      case .failure(let error):
        self.finish(.failure(LongImageError.pdfFailed(error.localizedDescription)))
      }
    }
  }

  private func composeSingle(_ data: Data) throws -> [String: Any] {
    guard case .long = mode else {
      throw LongImageError.pdfFailed("wrong capture mode")
    }
    guard let document = PDFDocument(data: data), document.pageCount > 0 else {
      throw LongImageError.pdfFailed("empty PDF")
    }
    let pages = (0..<document.pageCount).compactMap { document.page(at: $0) }
    guard let first = pages.first else {
      throw LongImageError.pdfFailed("empty PDF")
    }

    let firstBox = first.bounds(for: .mediaBox)
    guard firstBox.width > 0 else {
      throw LongImageError.pdfFailed("empty page")
    }
    let scaleX = width / firstBox.width
    let pageHeights = pages.map { $0.bounds(for: .mediaBox).height * scaleX }
    let totalHeight = pageHeights.reduce(0, +)

    let targetScale = style.scale > 0 ? style.scale : UIScreen.main.scale
    let renderScale = min(targetScale, maxPixelHeight / totalHeight)
    guard renderScale >= 1 else {
      throw LongImageError.tooTall
    }

    let format = UIGraphicsImageRendererFormat.default()
    format.scale = renderScale
    format.opaque = true
    let renderer = UIGraphicsImageRenderer(
      size: CGSize(width: width, height: totalHeight),
      format: format
    )

    let composed = renderer.image { context in
      let cg = context.cgContext
      style.background.setFill()
      context.fill(CGRect(x: 0, y: 0, width: width, height: totalHeight))

      var y: CGFloat = 0
      for (index, page) in pages.enumerated() {
        let pageHeight = pageHeights[index]
        cg.saveGState()
        cg.translateBy(x: 0, y: y + pageHeight)
        cg.scaleBy(x: scaleX, y: -scaleX)
        page.draw(with: .mediaBox, to: cg)
        cg.restoreGState()
        y += pageHeight
      }
    }

    return try Self.writePNG(composed, name: "clacko-long")
  }

  // MARK: - Slices

  /// Prints the banner page at the card's width and keeps the picture. A
  /// failure costs the banner, not the export: the cards fall back to the
  /// card background.
  private func prepareBanner(_ style: ExportCardStyle, then: @escaping () -> Void) {
    guard style.banner.enabled, style.banner.height > 0, !style.banner.html.isEmpty
    else {
      then()
      return
    }
    let printer = BannerPrinter(
      html: style.banner.html,
      width: max(120, style.width),
      height: style.banner.height,
      scale: max(1, style.scale)
    ) { [weak self] image in
      guard let self, !self.isFinished else { return }
      self.bannerImage = image
      self.bannerPrinter = nil
      then()
    }
    bannerPrinter = printer
    printer.start()
  }

  private func renderSplits(_ webView: WKWebView, contentHeight: CGFloat) {
    // The slice plan comes from JS (it knows where the live document's blocks
    // end). Clamp it to the height the print layout actually measured so a
    // slightly different reflow cannot ask for empty or out-of-range pages.
    guard case .split(_, let ranges) = mode else {
      finish(.failure(LongImageError.emptyContent))
      return
    }
    let planned = ranges.compactMap { (start, end) -> (CGFloat, CGFloat)? in
      let lower = max(0, min(start, contentHeight))
      let upper = max(0, min(end, contentHeight))
      return upper > lower ? (lower, upper) : nil
    }
    let effective = planned.isEmpty ? [(0, contentHeight)] : planned
    guard !effective.isEmpty else {
      finish(.failure(LongImageError.emptyContent))
      return
    }
    renderSlice(webView, ranges: effective, index: 0, results: [])
  }

  private func renderSlice(
    _ webView: WKWebView,
    ranges: [(CGFloat, CGFloat)],
    index: Int,
    results: [[String: Any]]
  ) {
    guard index < ranges.count else {
      finish(.success(.slices(results)))
      return
    }
    let range = ranges[index]
    let configuration = WKPDFConfiguration()
    configuration.rect = CGRect(
      x: 0,
      y: range.0,
      width: width,
      height: range.1 - range.0
    )

    webView.createPDF(configuration: configuration) { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(let data):
        do {
          let image = try self.composeSlice(data)
          var next = results
          next.append(image)
          // Let the PDF completion stack unwind before the next print.
          DispatchQueue.main.async {
            self.renderSlice(webView, ranges: ranges, index: index + 1, results: next)
          }
        } catch {
          self.finish(.failure(error))
        }
      case .failure(let error):
        self.finish(.failure(LongImageError.pdfFailed(error.localizedDescription)))
      }
    }
  }

  private func composeSlice(_ data: Data) throws -> [String: Any] {
    guard case .split(let style, _) = mode else {
      throw LongImageError.pdfFailed("wrong capture mode")
    }
    guard let document = PDFDocument(data: data), document.pageCount > 0 else {
      throw LongImageError.pdfFailed("empty PDF")
    }
    let pages = (0..<document.pageCount).compactMap { document.page(at: $0) }
    guard let first = pages.first else {
      throw LongImageError.pdfFailed("empty PDF")
    }
    let firstBox = first.bounds(for: .mediaBox)
    guard firstBox.width > 0 else {
      throw LongImageError.pdfFailed("empty page")
    }

    let cardWidth = max(120, style.width)
    let cardHeight = max(120, style.height)
    let cardScale = max(1, style.scale)
    let bannerHeight = style.banner.enabled ? style.banner.height : 0
    let contentInset = style.contentInset
    let contentWidth = cardWidth - contentInset * 2
    let contentHeight = cardHeight - contentInset * 2 - bannerHeight
    guard contentWidth > 0, contentHeight > 0 else {
      throw LongImageError.pdfFailed("card is too small")
    }

    // Fit the printed range into the card's content window. "contain" is the
    // default; "width"/"height"/"cover" let a preset prefer a dimension and
    // clip the overflow.
    let pageHeights = pages.map { $0.bounds(for: .mediaBox).height }
    let sourceHeight = pageHeights.reduce(0, +)
    guard sourceHeight > 0 else {
      throw LongImageError.pdfFailed("empty page")
    }
    let widthScale = contentWidth / firstBox.width
    let heightScale = contentHeight / sourceHeight
    let fitScale: CGFloat
    switch style.contentFit.lowercased() {
    case "width":
      fitScale = widthScale
    case "height":
      fitScale = heightScale
    case "cover":
      fitScale = max(widthScale, heightScale)
    default:
      fitScale = min(widthScale, heightScale)
    }
    let drawnWidth = firstBox.width * fitScale
    let drawnX = contentInset + (contentWidth - drawnWidth) / 2
    let contentRect = CGRect(
      x: contentInset,
      y: contentInset,
      width: contentWidth,
      height: contentHeight
    )

    let format = UIGraphicsImageRendererFormat.default()
    format.scale = cardScale
    format.opaque = style.radius <= 0
    let renderer = UIGraphicsImageRenderer(
      size: CGSize(width: cardWidth, height: cardHeight),
      format: format
    )

    let composed = renderer.image { context in
      let cg = context.cgContext
      let cardRect = CGRect(x: 0, y: 0, width: cardWidth, height: cardHeight)

      if style.radius > 0 {
        cg.saveGState()
        UIBezierPath(roundedRect: cardRect, cornerRadius: style.radius).addClip()
        style.background.setFill()
        cg.fill(cardRect)
      } else {
        style.background.setFill()
        cg.fill(cardRect)
      }

      cg.saveGState()
      cg.clip(to: contentRect)
      var y = contentInset
      for (index, page) in pages.enumerated() {
        let pageHeight = pageHeights[index] * fitScale
        cg.saveGState()
        cg.translateBy(x: drawnX, y: y + pageHeight)
        cg.scaleBy(x: fitScale, y: -fitScale)
        page.draw(with: .mediaBox, to: cg)
        cg.restoreGState()
        y += pageHeight
      }
      cg.restoreGState()

      if style.banner.enabled, let banner = bannerImage {
        banner.draw(
          in: CGRect(
            x: 0,
            y: cardHeight - bannerHeight,
            width: cardWidth,
            height: bannerHeight
          )
        )
      }

      // Borders come after the banner so a whole-card border stays visible and
      // never hides the strip's text.
      for border in style.borders where border.width > 0 {
        let bottomInset = border.bottomInset ?? (contentInset + bannerHeight)
        let rect = CGRect(
          x: border.inset,
          y: border.inset,
          width: cardWidth - border.inset * 2,
          height: cardHeight - border.inset - bottomInset
        )
        guard rect.width > 0, rect.height > 0 else { continue }
        border.color.setStroke()
        cg.setLineWidth(border.width)
        if !border.dash.isEmpty {
          cg.setLineDash(phase: 0, lengths: border.dash)
        }
        cg.addPath(
          UIBezierPath(roundedRect: rect, cornerRadius: border.radius).cgPath
        )
        cg.strokePath()
        if !border.dash.isEmpty {
          cg.setLineDash(phase: 0, lengths: [])
        }
      }

      if style.radius > 0 {
        cg.restoreGState()
      }
    }

    return try Self.writePNG(composed, name: "clacko-slice")
  }

  private static func writePNG(
    _ image: UIImage,
    name: String
  ) throws -> [String: Any] {
    guard let png = image.pngData() else {
      throw LongImageError.encodeFailed
    }
    let filename = "\(name)-\(UUID().uuidString).png"
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(filename)
    try png.write(to: url, options: .atomic)
    return [
      "uri": url.absoluteString,
      "width": Double(image.size.width * image.scale),
      "height": Double(image.size.height * image.scale),
    ]
  }

  private static func javaScriptString(_ value: String) -> String {
    guard
      let data = try? JSONSerialization.data(withJSONObject: [value], options: []),
      let json = String(data: data, encoding: .utf8)
    else {
      return "\"\""
    }
    // JSONSerialization returns a one-element array: ["..."].
    return String(json.dropFirst().dropLast())
  }
}

/**
 * Prints one HTML page at a fixed size and hands back the picture.
 *
 * The banner is just a page: its wording, font, colour and wordmark all come
 * from JS, and this class only turns whatever it is given into pixels.
 */
@MainActor
private final class BannerPrinter: NSObject, WKNavigationDelegate {
  private let html: String
  private let width: CGFloat
  private let height: CGFloat
  private let scale: CGFloat
  private let completion: (UIImage?) -> Void

  private var webView: WKWebView?
  private var finished = false

  init(
    html: String,
    width: CGFloat,
    height: CGFloat,
    scale: CGFloat,
    completion: @escaping (UIImage?) -> Void
  ) {
    self.html = html
    self.width = width
    self.height = height
    self.scale = scale
    self.completion = completion
  }

  func start() {
    let webView = WKWebView(
      frame: CGRect(x: 0, y: 0, width: width, height: height),
      configuration: WKWebViewConfiguration()
    )
    webView.navigationDelegate = self
    webView.isOpaque = true
    webView.backgroundColor = .white
    webView.isUserInteractionEnabled = false
    webView.scrollView.isScrollEnabled = false
    self.webView = webView
    webView.loadHTMLString(html, baseURL: nil)
  }

  func cancel() {
    finish(nil)
  }

  private func finish(_ image: UIImage?) {
    guard !finished else { return }
    finished = true
    webView?.stopLoading()
    webView?.navigationDelegate = nil
    webView = nil
    completion(image)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    // One beat for the inline wordmark to decode; it is a data URI, so there
    // is no network wait to account for.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
      self?.render()
    }
  }

  func webView(
    _ webView: WKWebView,
    didFail navigation: WKNavigation!,
    withError error: Error
  ) {
    finish(nil)
  }

  func webView(
    _ webView: WKWebView,
    didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    finish(nil)
  }

  private func render() {
    guard let webView else {
      finish(nil)
      return
    }
    let configuration = WKPDFConfiguration()
    configuration.rect = CGRect(x: 0, y: 0, width: width, height: height)
    webView.createPDF(configuration: configuration) { [weak self] result in
      guard let self else { return }
      guard
        case .success(let data) = result,
        let document = PDFDocument(data: data),
        let page = document.page(at: 0)
      else {
        self.finish(nil)
        return
      }
      self.finish(Self.rasterize(page, width: self.width, height: self.height, scale: self.scale))
    }
  }

  private static func rasterize(
    _ page: PDFPage,
    width: CGFloat,
    height: CGFloat,
    scale: CGFloat
  ) -> UIImage {
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = scale
    format.opaque = true
    let renderer = UIGraphicsImageRenderer(
      size: CGSize(width: width, height: height),
      format: format
    )
    return renderer.image { context in
      let cg = context.cgContext
      UIColor.white.setFill()
      cg.fill(CGRect(x: 0, y: 0, width: width, height: height))
      let box = page.bounds(for: .mediaBox)
      guard box.width > 0, box.height > 0 else { return }
      cg.saveGState()
      cg.translateBy(x: 0, y: height)
      cg.scaleBy(x: width / box.width, y: -height / box.height)
      page.draw(with: .mediaBox, to: cg)
      cg.restoreGState()
    }
  }
}

