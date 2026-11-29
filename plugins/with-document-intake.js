const { withAppDelegate } = require("expo/config-plugins");

// iOS only copies a document into `Documents/Inbox` when the app does not open
// files in place. Clacko does support open-in-place (so its Documents folder can
// be browsed and edited from the Files app), which means a document opened from
// another app arrives as a security-scoped URL outside the sandbox instead. JS
// cannot read that URL, so copy it into the workspace from the app delegate.
//
// Anything this code does is written to `Documents/intake-log.txt`; the file is
// visible in the Files app, which is the only way to see what happened when the
// app is opened straight from a document and no JS is running yet.
const MARKER = "clackoImportOpenedDocument";

const SWIFT_HELPER = `
// Added by the Clacko document-intake config plugin.
private var clackoLastOpenedDocument: (path: String, date: Date)?

extension AppDelegate {
  func clackoIntakeLog(_ message: String) {
    let fileManager = FileManager.default
    guard let documents = fileManager.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
    let logURL = documents.appendingPathComponent("intake-log.txt")
    let stamp = ISO8601DateFormatter().string(from: Date())
    guard let data = ("\\(stamp) \\(message)\\n").data(using: .utf8) else { return }
    if let handle = try? FileHandle(forWritingTo: logURL) {
      defer { try? handle.close() }
      handle.seekToEndOfFile()
      handle.write(data)
    } else {
      try? data.write(to: logURL)
    }
  }

  func clackoUniqueTarget(in directory: URL, for source: URL) -> URL {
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
    clackoIntakeLog("[native] open \\(url.lastPathComponent) file=\\(url.isFileURL)")
    guard url.isFileURL else { return }
    let fileManager = FileManager.default
    guard let documents = fileManager.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
    let containerPath = documents.standardizedFileURL.path
    let sourcePath = url.standardizedFileURL.path
    if sourcePath == containerPath || sourcePath.hasPrefix(containerPath + "/") {
      clackoIntakeLog("[native] already in the container")
      return
    }
    // A cold launch reports the same document twice, once through the launch
    // options and once through openURL.
    if let last = clackoLastOpenedDocument, last.path == sourcePath, Date().timeIntervalSince(last.date) < 3 {
      clackoIntakeLog("[native] duplicate, skipped")
      return
    }
    clackoLastOpenedDocument = (sourcePath, Date())

    let scope = url.startAccessingSecurityScopedResource()
    clackoIntakeLog("[native] security scope \\(scope)")
    defer { if scope { url.stopAccessingSecurityScopedResource() } }

    let coordinator = NSFileCoordinator()
    var coordinationError: NSError?
    var copyFailure: String?
    coordinator.coordinate(readingItemAt: url, options: [], error: &coordinationError) { readableURL in
      do {
        let target = clackoUniqueTarget(in: documents, for: readableURL)
        try fileManager.copyItem(at: readableURL, to: target)
        clackoIntakeLog("[native] copied \\(target.lastPathComponent)")
      } catch {
        copyFailure = error.localizedDescription
      }
    }
    if let error = coordinationError {
      clackoIntakeLog("[native] coordination failed \\(error.localizedDescription)")
    }
    if let failure = copyFailure {
      clackoIntakeLog("[native] copy failed \\(failure)")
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
    `$1\n    if let openedURL = launchOptions?[.url] as? URL {\n      ${MARKER}(openedURL)\n    } else {\n      clackoIntakeLog("[native] launch without a document")\n    }`,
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
