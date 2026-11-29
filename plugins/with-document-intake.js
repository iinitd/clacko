const { withAppDelegate } = require("expo/config-plugins");

// iOS only copies a document into `Documents/Inbox` when the app does not open
// files in place. Clacko does support open-in-place (so its Documents folder can
// be browsed and edited from the Files app), which means a document opened from
// another app arrives as a security-scoped URL outside the sandbox instead. The
// app cannot read that URL from JS, so copy it into Inbox here and let the
// normal intake take over.
const MARKER = "clackoImportOpenedDocument";

const SWIFT_HELPER = `
// Added by the Clacko document-intake config plugin.
private var clackoLastOpenedDocument: (path: String, date: Date)?

extension AppDelegate {
  func clackoImportOpenedDocument(_ url: URL) {
    guard url.isFileURL else { return }
    let fileManager = FileManager.default
    guard let documents = fileManager.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
    let containerPath = documents.standardizedFileURL.path
    let sourcePath = url.standardizedFileURL.path
    // Already inside the app container: the JS intake handles it.
    if sourcePath == containerPath || sourcePath.hasPrefix(containerPath + "/") { return }
    // A cold launch reports the same document twice, once through the launch
    // options and once through openURL.
    if let last = clackoLastOpenedDocument, last.path == sourcePath, Date().timeIntervalSince(last.date) < 3 { return }
    clackoLastOpenedDocument = (sourcePath, Date())

    let inbox = documents.appendingPathComponent("Inbox", isDirectory: true)
    let scope = url.startAccessingSecurityScopedResource()
    defer { if scope { url.stopAccessingSecurityScopedResource() } }

    do {
      try fileManager.createDirectory(at: inbox, withIntermediateDirectories: true)
      let base = url.deletingPathExtension().lastPathComponent
      let suffix = url.pathExtension
      var target = inbox.appendingPathComponent(url.lastPathComponent)
      var index = 2
      while fileManager.fileExists(atPath: target.path) {
        let name = suffix.isEmpty ? "\\(base) \\(index)" : "\\(base) \\(index).\\(suffix)"
        target = inbox.appendingPathComponent(name)
        index += 1
      }
      try fileManager.copyItem(at: url, to: target)
    } catch {
      // The JS intake reports the failed import to the reader.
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
