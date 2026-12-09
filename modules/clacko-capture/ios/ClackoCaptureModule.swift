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
        bannerText: String,
        settleMs: Double,
        bannerHeight: Double,
        bannerFontSize: Double,
        promise: Promise
      ) in
      DispatchQueue.main.async {
        self.capturer?.cancel()
        let capturer = LongImageCapturer(
          html: html,
          width: CGFloat(max(240, width)),
          bannerText: bannerText,
          settleMs: settleMs,
          ranges: nil,
          frameInset: 0,
          frameBackgroundColor: .white,
          bannerHeight: CGFloat(max(20, bannerHeight)),
          bannerFontSize: CGFloat(max(8, bannerFontSize)),
          borderColor: .clear,
          cardWidth: 360,
          cardHeight: 480,
          cardScale: 3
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
        bannerText: String,
        settleMs: Double,
        flatRanges: [Double],
        frameInset: Double,
        frameBackgroundColor: String,
        bannerHeight: Double,
        bannerFontSize: Double,
        borderColor: String,
        cardWidth: Double,
        cardHeight: Double,
        cardScale: Double,
        promise: Promise
      ) in
      DispatchQueue.main.async {
        var ranges: [(CGFloat, CGFloat)] = []
        var index = 0
        while index + 1 < flatRanges.count {
          let start = CGFloat(flatRanges[index])
          let end = CGFloat(flatRanges[index + 1])
          if end > start { ranges.append((start, end)) }
          index += 2
        }
        self.capturer?.cancel()
        let capturer = LongImageCapturer(
          html: html,
          width: CGFloat(max(240, width)),
          bannerText: bannerText,
          settleMs: settleMs,
          ranges: ranges,
          frameInset: CGFloat(max(0, frameInset)),
          frameBackgroundColor: UIColor(clackoHex: frameBackgroundColor),
          bannerHeight: CGFloat(max(20, bannerHeight)),
          bannerFontSize: CGFloat(max(8, bannerFontSize)),
          borderColor: UIColor(clackoHex: borderColor),
          cardWidth: CGFloat(max(120, cardWidth)),
          cardHeight: CGFloat(max(120, cardHeight)),
          cardScale: CGFloat(max(1, cardScale))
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
    while let presented = top?.presentedViewController {
      top = presented
    }
    return top
  }
}

private enum CaptureOutput {
  case single([String: Any])
  case slices([[String: Any]])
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
  private let bannerText: String
  private let settleSeconds: Double
  private let ranges: [(CGFloat, CGFloat)]?
  private let frameInset: CGFloat
  private let frameBackgroundColor: UIColor
  private let bannerHeight: CGFloat
  private let bannerFontSize: CGFloat
  private let borderColor: UIColor
  private let cardWidth: CGFloat
  private let cardHeight: CGFloat
  private let cardScale: CGFloat
  private let completion: (Result<CaptureOutput, Error>) -> Void

  private var webView: WKWebView?
  private var timeout: DispatchWorkItem?
  private var isFinished = false

  private let maxPixelHeight: CGFloat = 30_000

  init(
    html: String,
    width: CGFloat,
    bannerText: String,
    settleMs: Double,
    ranges: [(CGFloat, CGFloat)]?,
    frameInset: CGFloat,
    frameBackgroundColor: UIColor,
    bannerHeight: CGFloat,
    bannerFontSize: CGFloat,
    borderColor: UIColor,
    cardWidth: CGFloat,
    cardHeight: CGFloat,
    cardScale: CGFloat,
    completion: @escaping (Result<CaptureOutput, Error>) -> Void
  ) {
    self.html = html
    self.width = width
    self.bannerText = bannerText
    // Give script-driven previews time to paint. Markdown only needs a beat;
    // web previews can mount a whole client-side app after `didFinish`.
    self.settleSeconds = max(0.1, min(5.0, settleMs / 1000))
    self.ranges = ranges
    self.frameInset = frameInset
    self.frameBackgroundColor = frameBackgroundColor
    self.bannerHeight = bannerHeight
    self.bannerFontSize = bannerFontSize
    self.borderColor = borderColor
    self.cardWidth = cardWidth
    self.cardHeight = cardHeight
    self.cardScale = cardScale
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
      if self.ranges != nil {
        self.renderSplits(webView, contentHeight: height)
      } else {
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
    let contentHeight = pageHeights.reduce(0, +)
    let totalHeight = contentHeight + bannerHeight

    let renderScale = min(UIScreen.main.scale, maxPixelHeight / totalHeight)
    guard renderScale >= 1.5 else {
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
      UIColor.white.setFill()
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

      Self.drawBanner(
        context: context,
        width: width,
        top: contentHeight,
        height: bannerHeight,
        fontSize: bannerFontSize,
        text: bannerText
      )
    }

    return try Self.writePNG(composed, name: "clacko-long")
  }

  // MARK: - Slices

  private func renderSplits(_ webView: WKWebView, contentHeight: CGFloat) {
    // The slice plan comes from JS (it knows where the live document's blocks
    // end). Clamp it to the height the print layout actually measured so a
    // slightly different reflow cannot ask for empty or out-of-range pages.
    let planned = (ranges ?? []).compactMap { (start, end) -> (CGFloat, CGFloat)? in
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
    let contentWidth = cardWidth - frameInset * 2
    let contentHeight = cardHeight - frameInset * 2 - bannerHeight
    guard contentWidth > 0, contentHeight > 0 else {
      throw LongImageError.pdfFailed("card is too small")
    }

    // Fit the printed range into the card's content window. A short range stays
    // at the top; a tall one is scaled down until it fits both dimensions.
    let pageHeights = pages.map { $0.bounds(for: .mediaBox).height }
    let sourceHeight = pageHeights.reduce(0, +)
    guard sourceHeight > 0 else {
      throw LongImageError.pdfFailed("empty page")
    }
    let fitScale = min(contentWidth / firstBox.width, contentHeight / sourceHeight)
    let drawnWidth = firstBox.width * fitScale
    let drawnX = frameInset + (contentWidth - drawnWidth) / 2

    let format = UIGraphicsImageRendererFormat.default()
    format.scale = cardScale
    format.opaque = true
    let renderer = UIGraphicsImageRenderer(
      size: CGSize(width: cardWidth, height: cardHeight),
      format: format
    )

    let composed = renderer.image { context in
      let cg = context.cgContext
      frameBackgroundColor.setFill()
      context.fill(CGRect(x: 0, y: 0, width: cardWidth, height: cardHeight))

      var y: CGFloat = frameInset
      for (index, page) in pages.enumerated() {
        let pageHeight = pageHeights[index] * fitScale
        cg.saveGState()
        cg.translateBy(x: drawnX, y: y + pageHeight)
        cg.scaleBy(x: fitScale, y: -fitScale)
        page.draw(with: .mediaBox, to: cg)
        cg.restoreGState()
        y += pageHeight
      }

      // A light border makes each slice read as a deliberate card instead of a
      // screenshot cut at arbitrary edges.
      if frameInset > 0, borderColor.cgColor.alpha > 0 {
        borderColor.setStroke()
        cg.setLineWidth(1)
        cg.stroke(
          CGRect(
            x: frameInset,
            y: frameInset,
            width: contentWidth,
            height: contentHeight
          )
        )
      }

      Self.drawBanner(
        context: context,
        width: cardWidth,
        top: frameInset + contentHeight + frameInset,
        height: bannerHeight,
        fontSize: bannerFontSize,
        text: bannerText
      )
    }

    return try Self.writePNG(composed, name: "clacko-slice")
  }

  // MARK: - Drawing

  private static func drawBanner(
    context: UIGraphicsImageRendererContext,
    width: CGFloat,
    top: CGFloat,
    height: CGFloat,
    fontSize: CGFloat,
    text: String
  ) {
    let bannerRect = CGRect(x: 0, y: top, width: width, height: height)
    UIColor.white.setFill()
    context.fill(bannerRect)

    // A hairline keeps the banner legible when the document already ends on
    // white; without it the text floats in an unexplained white band.
    UIColor(red: 0.89, green: 0.89, blue: 0.91, alpha: 1).setFill()
    context.fill(CGRect(x: 0, y: top, width: width, height: 1 / UIScreen.main.scale))

    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = .right
    let attributes: [NSAttributedString.Key: Any] = [
      .font: UIFont.systemFont(ofSize: fontSize, weight: .medium),
      .foregroundColor: UIColor(red: 0.09, green: 0.09, blue: 0.11, alpha: 1),
      .kern: 0.2,
      .paragraphStyle: paragraph,
    ]
    let value = text as NSString
    let textHeight = value.size(withAttributes: attributes).height
    let textRect = CGRect(
      x: 20,
      y: top + (height - textHeight) / 2,
      width: width - 40,
      height: textHeight
    )
    value.draw(in: textRect, withAttributes: attributes)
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

private extension UIColor {
  convenience init(clackoHex hex: String) {
    let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
    guard digits.count == 6, let value = UInt64(digits, radix: 16) else {
      self.init(red: 0.86, green: 0.86, blue: 0.88, alpha: 1)
      return
    }
    self.init(
      red: CGFloat((value & 0xFF0000) >> 16) / 255,
      green: CGFloat((value & 0x00FF00) >> 8) / 255,
      blue: CGFloat(value & 0x0000FF) / 255,
      alpha: 1
    )
  }
}
