import ExpoModulesCore
import Foundation

/// Access to the app's own iCloud Drive container. The JS file layer resolves
/// the container once at startup and routes workspace and synced app state
/// through it; this module only answers whether iCloud is usable and waits for
/// placeholder files to finish downloading.
public class ClackoICloudModule: Module {
  private var containerIdentifier: String? {
    Bundle.main.object(forInfoDictionaryKey: "ClackoICloudContainerIdentifier") as? String
  }

  public func definition() -> ModuleDefinition {
    Name("ClackoICloud")

    Events("onDownloadProgress")

    Constant("containerIdentifier") {
      self.containerIdentifier ?? ""
    }

    AsyncFunction("getStatusAsync") { (promise: Promise) in
      DispatchQueue.global(qos: .utility).async {
        let result = self.status()
        DispatchQueue.main.async { promise.resolve(result) }
      }
    }

    AsyncFunction("ensureDownloadedAsync") { (relativePath: String, timeoutMs: Double, promise: Promise) in
      DispatchQueue.global(qos: .utility).async {
        do {
          let ready = try self.ensureDownloaded(relativePath: relativePath, timeoutMs: timeoutMs)
          DispatchQueue.main.async { promise.resolve(ready) }
        } catch {
          DispatchQueue.main.async {
            promise.reject("E_ICLOUD_DOWNLOAD", error.localizedDescription)
          }
        }
      }
    }

    AsyncFunction("downloadAllAsync") { (timeoutMs: Double, promise: Promise) in
      DispatchQueue.global(qos: .utility).async {
        let ready = self.downloadAll(timeoutMs: timeoutMs)
        DispatchQueue.main.async { promise.resolve(ready) }
      }
    }

    AsyncFunction("getInfoAsync") { (uri: String, promise: Promise) in
      DispatchQueue.global(qos: .utility).async {
        DispatchQueue.main.async { promise.resolve(self.fileInfo(uri)) }
      }
    }

    AsyncFunction("readAsStringAsync") { (uri: String, encoding: String, promise: Promise) in
      DispatchQueue.global(qos: .utility).async {
        do {
          let url = URL(fileURLWithPath: self.pathFromUri(uri))
          let data = try self.readData(url)
          if encoding == "base64" {
            DispatchQueue.main.async { promise.resolve(data.base64EncodedString()) }
          } else if let text = String(data: data, encoding: .utf8) {
            DispatchQueue.main.async { promise.resolve(text) }
          } else {
            DispatchQueue.main.async {
              promise.reject("E_ICLOUD_FS", "File is not valid UTF-8.")
            }
          }
        } catch {
          DispatchQueue.main.async { promise.reject("E_ICLOUD_FS", error.localizedDescription) }
        }
      }
    }

    AsyncFunction("writeAsStringAsync") { (uri: String, content: String, encoding: String, promise: Promise) in
      DispatchQueue.global(qos: .utility).async {
        do {
          let url = URL(fileURLWithPath: self.pathFromUri(uri))
          let data: Data
          if encoding == "base64" {
            guard let decoded = Data(base64Encoded: content, options: .ignoreUnknownCharacters) else {
              throw NSError(domain: "ClackoICloud", code: 3, userInfo: [NSLocalizedDescriptionKey: "Invalid base64 content."])
            }
            data = decoded
          } else {
            guard let utf8 = content.data(using: .utf8) else {
              throw NSError(domain: "ClackoICloud", code: 3, userInfo: [NSLocalizedDescriptionKey: "Content is not valid UTF-8."])
            }
            data = utf8
          }
          try self.writeData(url, data: data)
          DispatchQueue.main.async { promise.resolve(true) }
        } catch {
          DispatchQueue.main.async { promise.reject("E_ICLOUD_FS", error.localizedDescription) }
        }
      }
    }

    AsyncFunction("readDirectoryAsync") { (uri: String, promise: Promise) in
      DispatchQueue.global(qos: .utility).async {
        do {
          let path = self.pathFromUri(uri)
          let names = try FileManager.default.contentsOfDirectory(atPath: path)
          DispatchQueue.main.async { promise.resolve(names) }
        } catch {
          DispatchQueue.main.async { promise.reject("E_ICLOUD_FS", error.localizedDescription) }
        }
      }
    }

    AsyncFunction("makeDirectoryAsync") { (uri: String, intermediates: Bool, promise: Promise) in
      DispatchQueue.global(qos: .utility).async {
        do {
          let path = self.pathFromUri(uri)
          try FileManager.default.createDirectory(
            atPath: path,
            withIntermediateDirectories: intermediates
          )
          DispatchQueue.main.async { promise.resolve(true) }
        } catch {
          DispatchQueue.main.async { promise.reject("E_ICLOUD_FS", error.localizedDescription) }
        }
      }
    }

    AsyncFunction("deleteAsync") { (uri: String, idempotent: Bool, promise: Promise) in
      DispatchQueue.global(qos: .utility).async {
        do {
          let path = self.pathFromUri(uri)
          let fm = FileManager.default
          if fm.fileExists(atPath: path) {
            try fm.removeItem(atPath: path)
          } else if !idempotent {
            throw NSError(domain: "ClackoICloud", code: 4, userInfo: [NSLocalizedDescriptionKey: "File does not exist: \(path)"])
          }
          DispatchQueue.main.async { promise.resolve(true) }
        } catch {
          DispatchQueue.main.async { promise.reject("E_ICLOUD_FS", error.localizedDescription) }
        }
      }
    }

    AsyncFunction("moveAsync") { (from: String, to: String, promise: Promise) in
      DispatchQueue.global(qos: .utility).async {
        do {
          try self.relocate(from: from, to: to, move: true)
          DispatchQueue.main.async { promise.resolve(true) }
        } catch {
          DispatchQueue.main.async { promise.reject("E_ICLOUD_FS", error.localizedDescription) }
        }
      }
    }

    AsyncFunction("copyAsync") { (from: String, to: String, promise: Promise) in
      DispatchQueue.global(qos: .utility).async {
        do {
          try self.relocate(from: from, to: to, move: false)
          DispatchQueue.main.async { promise.resolve(true) }
        } catch {
          DispatchQueue.main.async { promise.reject("E_ICLOUD_FS", error.localizedDescription) }
        }
      }
    }
  }

  private func downloadAll(timeoutMs: Double) -> Bool {
    guard let identifier = containerIdentifier, !identifier.isEmpty else { return false }
    guard let container = FileManager.default.url(forUbiquityContainerIdentifier: identifier) else {
      return false
    }
    let fm = FileManager.default
    try? fm.startDownloadingUbiquitousItem(at: container)
    let keys: Set<URLResourceKey> = [
      .isUbiquitousItemKey,
      .ubiquitousItemDownloadingStatusKey,
      .isDirectoryKey,
    ]
    var files: [URL] = []
    if let enumerator = fm.enumerator(
      at: container,
      includingPropertiesForKeys: Array(keys),
      options: [],
      errorHandler: nil
    ) {
      for case let fileURL as URL in enumerator {
        let values = try? fileURL.resourceValues(forKeys: keys)
        if values?.isDirectory == true { continue }
        files.append(fileURL)
      }
    }
    let total = files.count
    if total == 0 { return true }
    let deadline = Date().addingTimeInterval(max(0, timeoutMs) / 1000)
    var lastReady = -1
    while true {
      var pending = 0
      for fileURL in files {
        guard let values = try? fileURL.resourceValues(forKeys: keys) else { continue }
        if values.isUbiquitousItem == true {
          if let status = values.ubiquitousItemDownloadingStatus,
             status != .current && status != .downloaded {
            pending += 1
            try? fm.startDownloadingUbiquitousItem(at: fileURL)
          }
        }
      }
      let ready = total - pending
      if ready != lastReady {
        lastReady = ready
        DispatchQueue.main.async {
          self.sendEvent("onDownloadProgress", ["ready": ready, "total": total])
        }
      }
      if pending == 0 { return true }
      if Date() >= deadline { return false }
      Thread.sleep(forTimeInterval: 0.2)
    }
  }

  private func pathFromUri(_ value: String) -> String {
    if value.hasPrefix("file://") {
      return String(value.dropFirst(7))
    }
    return value
  }

  private func fileInfo(_ uri: String) -> [String: Any] {
    let path = pathFromUri(uri)
    let fm = FileManager.default
    var isDir: ObjCBool = false
    let exists = fm.fileExists(atPath: path, isDirectory: &isDir)
    if !exists {
      return ["exists": false]
    }
    let attributes = try? fm.attributesOfItem(atPath: path)
    var result: [String: Any] = ["exists": true, "isDirectory": isDir.boolValue]
    if let size = attributes?[.size] as? NSNumber {
      result["size"] = size.doubleValue
    }
    if let modified = attributes?[.modificationDate] as? Date {
      result["modificationTime"] = modified.timeIntervalSince1970
    }
    return result
  }

  private func startDownloadIfNeeded(_ url: URL) {
    if let values = try? url.resourceValues(forKeys: [.isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey]),
       values.isUbiquitousItem == true,
       let status = values.ubiquitousItemDownloadingStatus,
       status != .current,
       status != .downloaded {
      try? FileManager.default.startDownloadingUbiquitousItem(at: url)
    }
  }

  private func readData(_ url: URL) throws -> Data {
    // A coordinated read makes the iCloud file provider materialize the file
    // (or wait for its download) instead of polling a status that may stall.
    startDownloadIfNeeded(url)
    var coordinatorError: NSError?
    var data: Data?
    var innerError: Error?
    let coordinator = NSFileCoordinator(filePresenter: nil)
    coordinator.coordinate(readingItemAt: url, options: [], error: &coordinatorError) { coordinated in
      do {
        data = try Data(contentsOf: coordinated)
      } catch {
        innerError = error
      }
    }
    if let coordinatorError { throw coordinatorError }
    if let innerError { throw innerError }
    guard let data else {
      throw NSError(domain: "ClackoICloud", code: 5, userInfo: [NSLocalizedDescriptionKey: "Could not read file: \(url.path)"])
    }
    return data
  }

  private func writeData(_ url: URL, data: Data) throws {
    let fm = FileManager.default
    try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    if fm.fileExists(atPath: url.path) {
      var coordinatorError: NSError?
      var innerError: Error?
      let coordinator = NSFileCoordinator(filePresenter: nil)
      coordinator.coordinate(writingItemAt: url, options: [], error: &coordinatorError) { coordinated in
        do {
          try data.write(to: coordinated, options: .atomic)
        } catch {
          innerError = error
        }
      }
      if let coordinatorError { throw coordinatorError }
      if let innerError { throw innerError }
    } else {
      try data.write(to: url, options: .atomic)
    }
  }

  private func relocate(from: String, to: String, move: Bool) throws {
    let sourcePath = pathFromUri(from)
    let targetPath = pathFromUri(to)
    let fm = FileManager.default
    let fromICloud = sourcePath.contains("/Mobile Documents/") || sourcePath.contains("/iCloud~")
    // iCloud placeholders can exist without a local file until coordinated
    // read materializes them, so only require the file to exist for local paths.
    if !fromICloud && !fm.fileExists(atPath: sourcePath) {
      throw NSError(domain: "ClackoICloud", code: 6, userInfo: [NSLocalizedDescriptionKey: "Source does not exist: \(sourcePath)"])
    }
    if fm.fileExists(atPath: targetPath) {
      try fm.removeItem(atPath: targetPath)
    }
    let parent = (targetPath as NSString).deletingLastPathComponent
    if !parent.isEmpty {
      try fm.createDirectory(atPath: parent, withIntermediateDirectories: true)
    }
    if fromICloud {
      let sourceURL = URL(fileURLWithPath: sourcePath)
      startDownloadIfNeeded(sourceURL)
      var coordinatorError: NSError?
      var innerError: Error?
      let coordinator = NSFileCoordinator(filePresenter: nil)
      coordinator.coordinate(readingItemAt: sourceURL, options: [], error: &coordinatorError) { coordinated in
        do {
          let data = try Data(contentsOf: coordinated)
          try data.write(to: URL(fileURLWithPath: targetPath), options: .atomic)
        } catch {
          innerError = error
        }
      }
      if let coordinatorError { throw coordinatorError }
      if let innerError { throw innerError }
      if move {
        try? fm.removeItem(atPath: sourcePath)
      }
      return
    }
    if move {
      try fm.moveItem(atPath: sourcePath, toPath: targetPath)
    } else {
      try fm.copyItem(atPath: sourcePath, toPath: targetPath)
    }
  }

  private func status() -> [String: Any] {
    guard let identifier = containerIdentifier, !identifier.isEmpty else {
      return ["available": false, "reason": "notConfigured"]
    }
    if FileManager.default.ubiquityIdentityToken == nil {
      return ["available": false, "reason": "notSignedIn", "containerIdentifier": identifier]
    }
    guard let container = FileManager.default.url(forUbiquityContainerIdentifier: identifier) else {
      return ["available": false, "reason": "unavailable", "containerIdentifier": identifier]
    }
    let fileManager = FileManager.default
    let documents = container.appendingPathComponent("Documents", isDirectory: true)
    let state = container.appendingPathComponent("State", isDirectory: true)
    try? fileManager.createDirectory(at: documents, withIntermediateDirectories: true)
    try? fileManager.createDirectory(at: state, withIntermediateDirectories: true)
    return [
      "available": true,
      "containerIdentifier": identifier,
      "containerPath": container.path,
      "containerUri": "file://" + container.path,
      "workspacePath": documents.path,
      "workspaceUri": "file://" + documents.path,
      "statePath": state.path,
      "stateUri": "file://" + state.path,
    ]
  }

  private func resolve(_ relativePath: String, in container: URL) throws -> URL {
    let trimmed = relativePath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    let parts = trimmed.split(separator: "/").map(String.init)
    if parts.contains("..") {
      throw NSError(
        domain: "ClackoICloud",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "Path escapes the iCloud container."]
      )
    }
    var url = container
    for part in parts where !part.isEmpty && part != "." {
      url.appendPathComponent(part, isDirectory: false)
    }
    return url
  }

  private func isDownloaded(_ url: URL) -> Bool {
    let fileManager = FileManager.default
    guard let values = try? url.resourceValues(forKeys: [
      .isUbiquitousItemKey,
      .ubiquitousItemDownloadingStatusKey,
    ]) else {
      return fileManager.fileExists(atPath: url.path)
    }
    if values.isUbiquitousItem != true {
      return fileManager.fileExists(atPath: url.path)
    }
    if let status = values.ubiquitousItemDownloadingStatus {
      return status == .current || status == .downloaded
    }
    return false
  }

  private func ensureDownloaded(relativePath: String, timeoutMs: Double) throws -> Bool {
    guard let identifier = containerIdentifier, !identifier.isEmpty else { return false }
    guard let container = FileManager.default.url(forUbiquityContainerIdentifier: identifier) else {
      return false
    }
    let url = try resolve(relativePath, in: container)
    return try ensureDownloadedURL(url, timeoutMs: timeoutMs)
  }

  private func ensureDownloadedURL(_ url: URL, timeoutMs: Double) throws -> Bool {
    let fileManager = FileManager.default
    let deadline = Date().addingTimeInterval(max(0, timeoutMs) / 1000)
    while true {
      if isDownloaded(url) { return true }
      // A missing path is not a downloading placeholder; do not wait on it.
      guard fileManager.fileExists(atPath: url.path) else { return false }
      do {
        try fileManager.startDownloadingUbiquitousItem(at: url)
      } catch {
        // The item may already have been downloaded between the check and the
        // start call; re-check below before surfacing the error.
        if isDownloaded(url) { return true }
        if Date() >= deadline { throw error }
      }
      if Date() >= deadline { return false }
      Thread.sleep(forTimeInterval: 0.12)
    }
  }
}
