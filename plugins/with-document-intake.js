const { withAppDelegate, withInfoPlist } = require("expo/config-plugins");

// A document opened from another app arrives as a security-scoped URL. The
// grant lives on the URL instance the system hands to the app delegate; once the
// URL crosses the JS bridge as a string, that grant is gone, so JS can never
// read the file. Copy it into Documents/Inbox here and let the normal intake
// take over.
//
// Every step is written to Documents/intake-log.txt because the app is often
// launched straight from the document, before any JS runs.
const MARKER = "clackoImportOpenedDocument";
const INTAKE_VERSION = "2";

const SWIFT_HELPER = `
// Added by the Clacko document-intake config plugin (v${INTAKE_VERSION}).
private var clackoLastOpenedDocument: (path: String, date: Date)?

extension AppDelegate {
  func clackoIntakeLog(_ message: String) {
    let fileManager = FileManager.default
    guard let documents = fileManager.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
    let logURL = documents.appendingPathComponent("intake-log.txt")
    let stamp = ISO8601DateFormatter().string(from: Date())
    guard let data = ("\\(stamp) [native] \\(message)\\n").data(using: .utf8) else { return }
    if let handle = try? FileHandle(forWritingTo: logURL) {
      defer { try? handle.close() }
      handle.seekToEndOfFile()
      handle.write(data)
    } else {
      try? data.write(to: logURL)
    }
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

  func clackoImportOpenedDocument(_ url: URL, inPlace: Bool) {
    clackoIntakeLog("open \\(url.lastPathComponent) file=\\(url.isFileURL) inPlace=\\(inPlace)")
    guard url.isFileURL else { return }
    let fileManager = FileManager.default
    guard let documents = fileManager.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
    let containerPath = documents.standardizedFileURL.path
    let sourcePath = url.standardizedFileURL.path
    if sourcePath == containerPath || sourcePath.hasPrefix(containerPath + "/") {
      clackoIntakeLog("already inside the container")
      return
    }
    if let last = clackoLastOpenedDocument, last.path == sourcePath, Date().timeIntervalSince(last.date) < 3 {
      clackoIntakeLog("duplicate open, skipped")
      return
    }
    clackoLastOpenedDocument = (sourcePath, Date())

    let inbox = documents.appendingPathComponent("Inbox", isDirectory: true)
    try? fileManager.createDirectory(at: inbox, withIntermediateDirectories: true)

    let scope = url.startAccessingSecurityScopedResource()
    clackoIntakeLog("security scope \\(scope)")
    defer { if scope { url.stopAccessingSecurityScopedResource() } }

    let coordinator = NSFileCoordinator()
    var coordinationError: NSError?
    var copyFailure: String?
    coordinator.coordinate(readingItemAt: url, options: [], error: &coordinationError) { readableURL in
      do {
        let target = clackoUniqueTarget(in: inbox, for: readableURL)
        try fileManager.copyItem(at: readableURL, to: target)
        clackoIntakeLog("staged \\(target.lastPathComponent)")
      } catch {
        copyFailure = error.localizedDescription
      }
    }
    if let error = coordinationError {
      clackoIntakeLog("coordination failed \\(error.localizedDescription)")
    }
    if let failure = copyFailure {
      clackoIntakeLog("copy failed \\(failure)")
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
  return contents.replace(
    pattern,
    `$1\n    ${MARKER}(url, inPlace: options[.openInPlace] as? Bool ?? false)`,
  );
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
    `$1\n    clackoIntakeLog("launch keys \\(launchOptions?.keys.map { $0.rawValue }.sorted().joined(separator: ",") ?? "none")")\n    if let openedURL = launchOptions?[.url] as? URL {\n      ${MARKER}(openedURL, inPlace: true)\n    }`,
  );
}

module.exports = function withDocumentIntake(config) {
  config = withAppDelegate(config, (config) => {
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

  return withInfoPlist(config, (config) => {
    // Offline proof that prebuild ran this plugin: check the built Info.plist.
    config.modResults.ClackoDocumentIntake = INTAKE_VERSION;
    return config;
  });
};
