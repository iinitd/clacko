const { withAppDelegate } = require("expo/config-plugins");

// A document opened from another app arrives as a security-scoped URL. The grant
// lives on the URL instance the system hands to the app delegate; once the URL
// crosses the JS bridge as a string, the grant is gone, so JS can never read the
// file. Copy it into the workspace here, before the app finishes launching.
const MARKER = "clackoImportOpenedDocument";

const SWIFT_HELPER = `
// Added by the Clacko document-intake config plugin.
private var clackoLastOpenedDocument: (path: String, date: Date)?

extension AppDelegate {
  private func clackoSize(_ url: URL) -> Int? {
    guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path) else { return nil }
    return (attributes[.size] as? NSNumber)?.intValue
  }

  // The document URL is delivered to the app delegate while JS is still booting,
  // so the name is left in a marker file for the app to pick up afterwards.
  private func clackoRememberImport(_ name: String, in documents: URL) {
    try? name.write(to: documents.appendingPathComponent(".last-import"), atomically: true, encoding: .utf8)
  }

  private func clackoUniqueTarget(in directory: URL, for source: URL) -> URL {
    let fileManager = FileManager.default
    let base = source.deletingPathExtension().lastPathComponent
    let suffix = source.pathExtension
    var target = directory.appendingPathComponent(source.lastPathComponent)
    var index = 2
    while fileManager.fileExists(atPath: target.path) {
      let name = suffix.isEmpty ? "\\(base) \\(index)" : "\\(base) \\(index).\\(suffix)"
      target = directory.appendingPathComponent(name)
      index += 1
    }
    return target
  }

  func clackoImportOpenedDocument(_ url: URL) {
    guard url.isFileURL else { return }
    let fileManager = FileManager.default
    guard let documents = fileManager.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
    let containerPath = documents.standardizedFileURL.path
    let sourcePath = url.standardizedFileURL.path
    // Already inside the app container: nothing to copy in.
    if sourcePath == containerPath || sourcePath.hasPrefix(containerPath + "/") {
      return
    }
    // A cold launch reports the same document through the launch options and
    // again through openURL.
    if let last = clackoLastOpenedDocument, last.path == sourcePath, Date().timeIntervalSince(last.date) < 3 {
      return
    }
    clackoLastOpenedDocument = (sourcePath, Date())

    let existing = documents.appendingPathComponent(url.lastPathComponent)
    if let sourceSize = clackoSize(url), let existingSize = clackoSize(existing), sourceSize == existingSize {
      clackoRememberImport(existing.lastPathComponent, in: documents)
      return
    }

    let scope = url.startAccessingSecurityScopedResource()
    defer { if scope { url.stopAccessingSecurityScopedResource() } }

    let target = clackoUniqueTarget(in: documents, for: url)
    do {
      try fileManager.copyItem(at: url, to: target)
      clackoRememberImport(target.lastPathComponent, in: documents)
    } catch {
      // A file provider can refuse the copy while its bytes are still readable.
      if let data = try? Data(contentsOf: url) {
        try? data.write(to: target)
        clackoRememberImport(target.lastPathComponent, in: documents)
      }
    }
  }
}
`;

function injectOpenURL(contents) {
  const pattern =
    /(func application\(\s*_ app: UIApplication,\s*open url: URL,[\s\S]*?\) -> Bool \{)/;
  if (!pattern.test(contents)) {
    throw new Error(
      "[with-document-intake] Could not find application(_:open:options:) in AppDelegate.",
    );
  }
  return contents.replace(pattern, `$1\n    ${MARKER}(url)`);
}

function injectLaunchURL(contents) {
  const pattern =
    /(func application\(\s*_ application: UIApplication,\s*didFinishLaunchingWithOptions launchOptions: \[UIApplication\.LaunchOptionsKey: Any\]\? = nil\s*\) -> Bool \{)/;
  if (!pattern.test(contents)) {
    throw new Error(
      "[with-document-intake] Could not find didFinishLaunchingWithOptions in AppDelegate.",
    );
  }
  return contents.replace(
    pattern,
    `$1\n    if let openedURL = launchOptions?[.url] as? URL {\n      ${MARKER}(openedURL)\n    }`,
  );
}

module.exports = function withDocumentIntake(config) {
  return withAppDelegate(config, (config) => {
    if (config.modResults.language !== "swift") {
      throw new Error("[with-document-intake] AppDelegate must be Swift.");
    }
    let contents = config.modResults.contents;
    if (contents.includes(MARKER)) return config;
    contents = injectLaunchURL(contents);
    contents = injectOpenURL(contents);
    config.modResults.contents = `${contents}${SWIFT_HELPER}`;
    return config;
  });
};
