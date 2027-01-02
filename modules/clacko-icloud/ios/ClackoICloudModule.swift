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
      "containerUri": container.absoluteString,
      "workspacePath": documents.path,
      "workspaceUri": documents.absoluteString,
      "statePath": state.path,
      "stateUri": state.absoluteString,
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
