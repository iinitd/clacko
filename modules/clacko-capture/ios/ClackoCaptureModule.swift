import ExpoModulesCore
import Photos
import UIKit
import WebKit

/**
 * Renders an HTML document into one tall PNG.
 *
 * The document renderer already produces a complete HTML page, including its
 * own CSS and inlined images. We load that page into an offscreen WKWebView,
 * let WebKit lay the whole thing out, snapshot the full content rect, and
 * append the white Clacko banner in the same pass. The result is written to
 * the temporary directory and handed back as a file URL so the JS side can
 * open the system share sheet without another native dependency.
 *
 * The web view is mounted behind the app's root view while it renders. WebKit
 * only takes snapshots for a view that is attached to a window; parking it at
 * the back keeps it out of sight without a second UIWindow fighting the scene.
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

    AsyncFunction("saveToPhotoLibrary") { (uri: String, promise: Promise) in
      guard
        let url = URL(string: uri),
        url.isFileURL,
        FileManager.default.fileExists(atPath: url.path)
      else {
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
          PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL: url)
        } completionHandler: { success, error in
          if let error {
            promise.reject("E_PHOTO_SAVE", error.localizedDescription)
          } else if success {
            promise.resolve(nil)
          } else {
            promise.reject("E_PHOTO_SAVE", "The image could not be saved.")
          }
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
}

private enum LongImageError: LocalizedError {
  case noWindow
  case loadFailed(String)
  case measureFailed
  case emptyContent
  case tooTall
  case snapshotFailed(String)
  case encodeFailed

  var errorDescription: String? {
    switch self {
    case .noWindow: return "No window is available to render the document."
    case .loadFailed(let message): return "Could not load the document: \(message)"
    case .measureFailed: return "Could not measure the document."
    case .emptyContent: return "The document has no content to export."
    case .tooTall: return "This document is too long to export as one image."
    case .snapshotFailed(let message): return "Could not capture the document: \(message)"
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
    guard let window = Self.keyWindow() else {
      finish(.failure(LongImageError.noWindow))
      return
    }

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
    // Behind every app surface: WebKit needs a window, the reader must not see
    // the intermediate page.
    window.insertSubview(webView, at: 0)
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
    webView?.removeFromSuperview()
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
    html, body { margin: 0 !important; padding: 0 !important; background: #ffffff !important; }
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
      let scale = UIScreen.main.scale
      // Shrink the raster scale rather than refuse a long note. Below 1.5x the
      // text stops being pleasant to read, so that is the hard floor.
      let renderScale = max(1.5, min(scale, self.maxPixelHeight / (height + self.bannerHeight)))
      if (height + self.bannerHeight) * renderScale > self.maxPixelHeight + 1 {
        self.finish(.failure(LongImageError.tooTall))
        return
      }

      webView.frame = CGRect(
        x: webView.frame.origin.x,
        y: webView.frame.origin.y,
        width: self.width,
        height: height
      )
      // Yield once so WebKit adopts the new bounds before it renders the
      // snapshot.
      DispatchQueue.main.async {
        self.snapshot(webView, contentHeight: height, renderScale: renderScale)
      }
    }
  }

  private func snapshot(_ webView: WKWebView, contentHeight: CGFloat, renderScale: CGFloat) {
    let configuration = WKSnapshotConfiguration()
    configuration.rect = CGRect(x: 0, y: 0, width: width, height: contentHeight)
    configuration.afterScreenUpdates = true

    webView.takeSnapshot(with: configuration) { [weak self] image, error in
      guard let self else { return }
      if let error {
        self.finish(.failure(LongImageError.snapshotFailed(error.localizedDescription)))
        return
      }
      guard let image else {
        self.finish(.failure(LongImageError.snapshotFailed("empty snapshot")))
        return
      }
      do {
        let output = try self.compose(image, bannerText: self.bannerText, scale: renderScale)
        self.finish(.success(output))
      } catch {
        self.finish(.failure(error))
      }
    }
  }

  private func compose(
    _ image: UIImage,
    bannerText: String,
    scale: CGFloat
  ) throws -> [String: Any] {
    let width = image.size.width
    let contentHeight = image.size.height
    let banner = bannerHeight
    let totalHeight = contentHeight + banner

    if totalHeight * scale > maxPixelHeight + 1 {
      throw LongImageError.tooTall
    }

    let format = UIGraphicsImageRendererFormat.default()
    format.scale = scale
    format.opaque = true
    let renderer = UIGraphicsImageRenderer(
      size: CGSize(width: width, height: totalHeight),
      format: format
    )

    let composed = renderer.image { context in
      // The page itself decides its background; paint white first so any
      // transparency in the snapshot resolves to paper, not black.
      UIColor.white.setFill()
      context.fill(CGRect(x: 0, y: 0, width: width, height: totalHeight))
      image.draw(in: CGRect(x: 0, y: 0, width: width, height: contentHeight))

      let bannerRect = CGRect(x: 0, y: contentHeight, width: width, height: banner)
      UIColor.white.setFill()
      context.fill(bannerRect)

      // A hairline keeps the banner legible when the document already ends on
      // white; without it the text floats in an unexplained white band.
      UIColor(red: 0.89, green: 0.89, blue: 0.91, alpha: 1).setFill()
      context.fill(CGRect(x: 0, y: contentHeight, width: width, height: 1 / scale))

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
        y: contentHeight + (banner - textHeight) / 2,
        width: width - 40,
        height: textHeight
      )
      text.draw(in: textRect, withAttributes: attributes)
    }

    guard let data = composed.pngData() else {
      throw LongImageError.encodeFailed
    }
    let name = "clacko-long-\(UUID().uuidString).png"
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(name)
    try data.write(to: url, options: .atomic)

    return [
      "uri": url.absoluteString,
      "width": Double(composed.size.width * composed.scale),
      "height": Double(composed.size.height * composed.scale),
    ]
  }

  // MARK: - Helpers

  private static func keyWindow() -> UIWindow? {
    let scenes = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
    let active = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
    let windows = active?.windows ?? UIApplication.shared.windows
    return windows.first { $0.isKeyWindow } ?? windows.first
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
