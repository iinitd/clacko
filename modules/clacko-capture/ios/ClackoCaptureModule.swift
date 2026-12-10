import ExpoModulesCore
import PDFKit
import Photos
import UIKit
import WebKit

/**
 * A headless page renderer.
 *
 * Everything about the exported image lives in JS: how the document is cut,
 * what a card looks like, its borders, its banner. This module only turns a
 * page into pixels — it loads markup or a local file, measures it, prints the
 * rectangles it is asked for, and writes PNGs into the directory it is handed.
 */
public class ClackoCaptureModule: Module {
  private var renderer: PageRenderer?

  public func definition() -> ModuleDefinition {
    Name("ClackoCapture")

    AsyncFunction("measureHtml") {
      (html: String, width: Double, settleMs: Double, promise: Promise) in
      DispatchQueue.main.async {
        self.start(
          .markup(html),
          width: width,
          settleMs: settleMs,
          mode: .measure,
          promise: promise
        )
      }
    }

    AsyncFunction("renderHtml") {
      (
        html: String,
        width: Double,
        rects: [Double],
        scale: Double,
        settleMs: Double,
        outputDir: String,
        promise: Promise
      ) in
      DispatchQueue.main.async {
        self.start(
          .markup(html),
          width: width,
          settleMs: settleMs,
          mode: .render(rects: rects, scale: scale, outputDir: outputDir),
          promise: promise
        )
      }
    }

    AsyncFunction("renderFile") {
      (
        fileUri: String,
        width: Double,
        rects: [Double],
        scale: Double,
        settleMs: Double,
        outputDir: String,
        promise: Promise
      ) in
      guard let url = URL(string: fileUri), url.isFileURL else {
        promise.reject("E_RENDER", "Only a local HTML file can be printed.")
        return
      }
      DispatchQueue.main.async {
        self.start(
          .file(url),
          width: width,
          settleMs: settleMs,
          mode: .render(rects: rects, scale: scale, outputDir: outputDir),
          promise: promise
        )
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
        self.renderer?.cancel()
        self.renderer = nil
      }
    }
  }

  /// Main-actor: it builds the renderer and touches the module's reference to
  /// it. Callers reach it from a main-queue hop.
  @MainActor
  private func start(
    _ source: RenderSource,
    width: Double,
    settleMs: Double,
    mode: RenderMode,
    promise: Promise
  ) {
    renderer?.cancel()
    let renderer = PageRenderer(
      source: source,
      width: CGFloat(max(120, width)),
      settleMs: settleMs,
      mode: mode
    ) { [weak self] result in
      guard let self else { return }
      self.renderer = nil
      switch result {
      case .success(.height(let height)):
        promise.resolve(height)
      case .success(.images(let images)):
        promise.resolve(images)
      case .failure(let error):
        promise.reject("E_RENDER", error.localizedDescription)
      }
    }
    self.renderer = renderer
    renderer.start()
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

private enum RenderSource {
  case markup(String)
  case file(URL)
}

private enum RenderMode {
  case measure
  /// Flat `y, height` pairs. An empty list prints the whole document.
  case render(rects: [Double], scale: Double, outputDir: String)
}

private enum RenderResult {
  case height(Double)
  case images([[String: Any]])
}

private enum RenderError: LocalizedError {
  case loadFailed(String)
  case measureFailed
  case emptyContent
  case tooTall
  case pdfFailed(String)
  case encodeFailed
  case badDirectory

  var errorDescription: String? {
    switch self {
    case .loadFailed(let message): return "Could not load the page: \(message)"
    case .measureFailed: return "Could not measure the page."
    case .emptyContent: return "The page has no content to print."
    case .tooTall: return "This page is too long to print as one image."
    case .pdfFailed(let message): return "Could not print the page: \(message)"
    case .encodeFailed: return "Could not encode the image."
    case .badDirectory: return "The output directory is not available."
    }
  }
}

@MainActor
private final class PageRenderer: NSObject, WKNavigationDelegate {
  private let source: RenderSource
  private let width: CGFloat
  private let settleSeconds: Double
  private let mode: RenderMode
  private let completion: (Result<RenderResult, Error>) -> Void

  private var webView: WKWebView?
  private var timeout: DispatchWorkItem?
  private var isFinished = false
  /// Taller than this and the print is downscaled instead of refused: EAS
  /// memory on a phone is the real limit, not the page.
  private let maxPixelHeight: CGFloat = 30_000

  init(
    source: RenderSource,
    width: CGFloat,
    settleMs: Double,
    mode: RenderMode,
    completion: @escaping (Result<RenderResult, Error>) -> Void
  ) {
    self.source = source
    self.width = width
    // Give script-driven previews time to paint. Markdown only needs a beat;
    // web previews can mount a whole client-side app after `didFinish`.
    self.settleSeconds = max(0.1, min(5.0, settleMs / 1000))
    self.mode = mode
    self.completion = completion
  }

  func start() {
    let webView = WKWebView(
      frame: CGRect(x: 0, y: 0, width: width, height: 900),
      configuration: WKWebViewConfiguration()
    )
    webView.navigationDelegate = self
    webView.isOpaque = true
    webView.backgroundColor = .white
    webView.isUserInteractionEnabled = false
    webView.scrollView.isScrollEnabled = false
    self.webView = webView

    let timeout = DispatchWorkItem { [weak self] in
      self?.finish(.failure(RenderError.loadFailed("timed out")))
    }
    self.timeout = timeout
    DispatchQueue.main.asyncAfter(deadline: .now() + 30, execute: timeout)

    switch source {
    case .markup(let html):
      webView.loadHTMLString(html, baseURL: nil)
    case .file(let url):
      // Read access to the page's own folder is what lets a card reference the
      // slice PNG the caller wrote next to it.
      webView.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
    }
  }

  func cancel() {
    finish(.failure(RenderError.loadFailed("cancelled")))
  }

  private func finish(_ result: Result<RenderResult, Error>) {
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
      self?.prepare(webView)
    }
  }

  func webView(
    _ webView: WKWebView,
    didFail navigation: WKNavigation!,
    withError error: Error
  ) {
    finish(.failure(RenderError.loadFailed(error.localizedDescription)))
  }

  func webView(
    _ webView: WKWebView,
    didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    finish(.failure(RenderError.loadFailed(error.localizedDescription)))
  }

  // MARK: - Rendering

  private func prepare(_ webView: WKWebView) {
    // A page that is loaded for reading sizes itself to the viewport. For a
    // print we want its natural height, so neutralise the viewport-height rules
    // the document shell sets on html/body/#kel-flash/#kel-root.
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
        self.finish(.failure(RenderError.loadFailed(error.localizedDescription)))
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
        self.finish(.failure(RenderError.measureFailed))
        return
      }
      let height = CGFloat((value as? NSNumber)?.doubleValue ?? 0)
      guard height >= 1 else {
        self.finish(.failure(RenderError.emptyContent))
        return
      }
      switch self.mode {
      case .measure:
        self.finish(.success(.height(Double(height))))
      case .render(let rects, let scale, let outputDir):
        self.startPrinting(
          webView,
          documentHeight: height,
          rects: rects,
          scale: scale,
          outputDir: outputDir
        )
      }
    }
  }

  private func startPrinting(
    _ webView: WKWebView,
    documentHeight: CGFloat,
    rects: [Double],
    scale: Double,
    outputDir: String
  ) {
    // An empty request means "the whole page"; otherwise the caller's flat
    // `y, height` pairs decide what is printed, clamped to the real height.
    var requests: [(CGFloat, CGFloat)] = []
    var index = 0
    while index + 1 < rects.count {
      let y = CGFloat(rects[index])
      let height = CGFloat(rects[index + 1])
      let lower = max(0, min(y, documentHeight))
      let upper = max(0, min(y + height, documentHeight))
      if upper > lower { requests.append((lower, upper - lower)) }
      index += 2
    }
    if requests.isEmpty {
      requests = [(0, documentHeight)]
    }

    guard let directory = Self.directory(for: outputDir) else {
      finish(.failure(RenderError.badDirectory))
      return
    }
    printNext(
      webView,
      requests: requests,
      index: 0,
      directory: directory,
      scale: CGFloat(scale),
      results: []
    )
  }

  private func printNext(
    _ webView: WKWebView,
    requests: [(CGFloat, CGFloat)],
    index: Int,
    directory: URL,
    scale: CGFloat,
    results: [[String: Any]]
  ) {
    guard index < requests.count else {
      finish(.success(.images(results)))
      return
    }
    let request = requests[index]
    let configuration = WKPDFConfiguration()
    configuration.rect = CGRect(x: 0, y: request.0, width: width, height: request.1)

    webView.createPDF(configuration: configuration) { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(let data):
        do {
          let image = try self.compose(data, scale: scale)
          let output = try self.write(image, into: directory)
          // Let the PDF completion stack unwind before the next print.
          DispatchQueue.main.async {
            self.printNext(
              webView,
              requests: requests,
              index: index + 1,
              directory: directory,
              scale: scale,
              results: results + [output]
            )
          }
        } catch {
          self.finish(.failure(error))
        }
      case .failure(let error):
        self.finish(.failure(RenderError.pdfFailed(error.localizedDescription)))
      }
    }
  }

  /// Stitches the pages WebKit produces for one request into a single image.
  private func compose(_ data: Data, scale: CGFloat) throws -> UIImage {
    guard let document = PDFDocument(data: data), document.pageCount > 0 else {
      throw RenderError.pdfFailed("empty PDF")
    }
    let pages = (0..<document.pageCount).compactMap { document.page(at: $0) }
    guard let first = pages.first else {
      throw RenderError.pdfFailed("empty PDF")
    }
    let firstBox = first.bounds(for: .mediaBox)
    guard firstBox.width > 0 else {
      throw RenderError.pdfFailed("empty page")
    }

    let scaleX = width / firstBox.width
    let pageHeights = pages.map { $0.bounds(for: .mediaBox).height * scaleX }
    let totalHeight = pageHeights.reduce(0, +)
    let renderScale = min(scale, maxPixelHeight / totalHeight)
    guard renderScale >= 1 else {
      throw RenderError.tooTall
    }

    let format = UIGraphicsImageRendererFormat.default()
    format.scale = renderScale
    format.opaque = true
    let renderer = UIGraphicsImageRenderer(
      size: CGSize(width: width, height: totalHeight),
      format: format
    )

    return renderer.image { context in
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
    }
  }

  private func write(_ image: UIImage, into directory: URL) throws -> [String: Any] {
    guard let png = image.pngData() else {
      throw RenderError.encodeFailed
    }
    let filename = "clacko-\(UUID().uuidString).png"
    let url = directory.appendingPathComponent(filename)
    try png.write(to: url, options: .atomic)
    return [
      "uri": url.absoluteString,
      "width": Double(image.size.width * image.scale),
      "height": Double(image.size.height * image.scale),
    ]
  }

  private static func directory(for value: String) -> URL? {
    guard let url = URL(string: value), url.isFileURL else { return nil }
    let fileManager = FileManager.default
    if !fileManager.fileExists(atPath: url.path) {
      try? fileManager.createDirectory(at: url, withIntermediateDirectories: true)
    }
    return fileManager.fileExists(atPath: url.path) ? url : nil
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
