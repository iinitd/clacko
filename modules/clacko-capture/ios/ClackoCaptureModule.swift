import ExpoModulesCore
import ImageIO
import PDFKit
import Photos
import UIKit
import UniformTypeIdentifiers
import WebKit

/**
 * Renders an HTML document into one tall PNG.
 *
 * The document renderer already produces a complete HTML page, including its
 * own CSS and inlined images. We load that page into an offscreen WKWebView,
 * let WebKit lay the whole thing out, and print it to a PDF with a custom
 * content rect. WebKit paginates the PDF at its 14,400-point page limit; the
 * pages are continuous, so we rasterise them into one tall image and append the
 * white Clacko banner in the same pass.
 *
 * PDF is used instead of `takeSnapshot` because a WKWebView that is not on
 * screen can lay out but does not paint: snapshotting it produced a correctly
 * sized but blank image. `createPDF` renders the page tree offscreen and is
 * reliable without parking a web view over the app.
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
        promise: Promise
      ) in
      DispatchQueue.main.async {
        // One capture at a time: the panel closes on tap and the share sheet
        // owns the screen, so a second concurrent renderer would only compete
        // for memory.
        self.capturer?.cancel()
        let capturer = LongImageCapturer(
          html: html,
          width: CGFloat(max(240, width)),
          bannerText: bannerText,
          settleMs: settleMs
        ) { result in
          self.capturer = nil
          switch result {
          case .success(let value):
            promise.resolve(value)
          case .failure(let error):
            promise.reject("E_LONG_IMAGE", error.localizedDescription)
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

      // Add-only access is enough: the app writes the finished long image and
      // never reads the user's library.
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

    AsyncFunction("sliceLongImage") {
      (uri: String, maxSliceHeight: Double, promise: Promise) in
      guard
        let url = URL(string: uri),
        url.isFileURL,
        let source = CGImageSourceCreateWithURL(url as CFURL, nil),
        let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
      else {
        promise.reject("E_SLICE", "The exported image could not be read.")
        return
      }

      let width = image.width
      let height = image.height
      let sliceHeight = max(1, Int(maxSliceHeight.rounded()))

      DispatchQueue.global(qos: .userInitiated).async {
        var results: [[String: Any]] = []
        var offset = 0
        var index = 0
        while offset < height {
          let slice = min(sliceHeight, height - offset)
          guard let cropped = image.cropping(
            to: CGRect(x: 0, y: offset, width: width, height: slice)
          ) else {
            promise.reject("E_SLICE", "Could not slice the image.")
            return
          }
          let output = FileManager.default.temporaryDirectory
            .appendingPathComponent("clacko-slice-\(index)-\(UUID().uuidString).png")
          guard
            let destination = CGImageDestinationCreateWithURL(
              output as CFURL,
              UTType.png.identifier as CFString,
              1,
              nil
            )
          else {
            promise.reject("E_SLICE", "Could not create a slice file.")
            return
          }
          CGImageDestinationAddImage(destination, cropped, nil)
          guard CGImageDestinationFinalize(destination) else {
            promise.reject("E_SLICE", "Could not write a slice file.")
            return
          }
          results.append([
            "uri": output.absoluteString,
            "width": width,
            "height": slice,
          ])
          offset += slice
          index += 1
        }
        promise.resolve(results)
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
  private let completion: (Result<[String: Any], Error>) -> Void

  private var webView: WKWebView?
  private var timeout: DispatchWorkItem?
  private var isFinished = false

  // 390 pt at 3x is a 1170 px wide share image. Cap the pixel height so a book
  // chapter cannot allocate a multi-hundred-megabyte bitmap in one go.
  private let maxPixelHeight: CGFloat = 30_000
  private let bannerHeight: CGFloat = 48

  init(
    html: String,
    width: CGFloat,
    bannerText: String,
    settleMs: Double,
    completion: @escaping (Result<[String: Any], Error>) -> Void
  ) {
    self.html = html
    self.width = width
    self.bannerText = bannerText
    // Give script-driven previews time to paint. Markdown only needs a beat;
    // web previews can mount a whole client-side app after `didFinish`.
    self.settleSeconds = max(0.1, min(5.0, settleMs / 1000))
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

  private func finish(_ result: Result<[String: Any], Error>) {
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
      self?.prepareForSnapshot(webView)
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

  private func prepareForSnapshot(_ webView: WKWebView) {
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
      self.renderPDF(webView, contentHeight: height)
    }
  }

  private func renderPDF(_ webView: WKWebView, contentHeight: CGFloat) {
    let configuration = WKPDFConfiguration()
    configuration.rect = CGRect(x: 0, y: 0, width: width, height: contentHeight)

    webView.createPDF(configuration: configuration) { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(let data):
        do {
          let output = try self.composePDF(data)
          self.finish(.success(output))
        } catch {
          self.finish(.failure(error))
        }
      case .failure(let error):
        self.finish(.failure(LongImageError.pdfFailed(error.localizedDescription)))
      }
    }
  }

  private func composePDF(_ data: Data) throws -> [String: Any] {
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
      // The page itself decides its background; paint white first so any
      // transparency in the PDF resolves to paper, not black.
      UIColor.white.setFill()
      context.fill(CGRect(x: 0, y: 0, width: width, height: totalHeight))

      var y: CGFloat = 0
      for (index, page) in pages.enumerated() {
        let pageHeight = pageHeights[index]
        cg.saveGState()
        // PDF coordinates start at the bottom-left; flip into the UIKit
        // context before drawing each page at its own vertical offset.
        cg.translateBy(x: 0, y: y + pageHeight)
        cg.scaleBy(x: scaleX, y: -scaleX)
        page.draw(with: .mediaBox, to: cg)
        cg.restoreGState()
        y += pageHeight
      }

      let bannerRect = CGRect(x: 0, y: contentHeight, width: width, height: bannerHeight)
      UIColor.white.setFill()
      context.fill(bannerRect)

      // A hairline keeps the banner legible when the document already ends on
      // white; without it the text floats in an unexplained white band.
      UIColor(red: 0.89, green: 0.89, blue: 0.91, alpha: 1).setFill()
      context.fill(CGRect(x: 0, y: contentHeight, width: width, height: 1 / renderScale))

      let paragraph = NSMutableParagraphStyle()
      paragraph.alignment = .right
      let attributes: [NSAttributedString.Key: Any] = [
        .font: UIFont.systemFont(ofSize: 13, weight: .medium),
        .foregroundColor: UIColor(red: 0.09, green: 0.09, blue: 0.11, alpha: 1),
        .kern: 0.2,
        .paragraphStyle: paragraph,
      ]
      let text = bannerText as NSString
      let textHeight = text.size(withAttributes: attributes).height
      let textRect = CGRect(
        x: 20,
        y: contentHeight + (bannerHeight - textHeight) / 2,
        width: width - 40,
        height: textHeight
      )
      text.draw(in: textRect, withAttributes: attributes)
    }

    guard let png = composed.pngData() else {
      throw LongImageError.encodeFailed
    }
    let name = "clacko-long-\(UUID().uuidString).png"
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(name)
    try png.write(to: url, options: .atomic)

    return [
      "uri": url.absoluteString,
      "width": Double(composed.size.width * composed.scale),
      "height": Double(composed.size.height * composed.scale),
    ]
  }

  // MARK: - Helpers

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
