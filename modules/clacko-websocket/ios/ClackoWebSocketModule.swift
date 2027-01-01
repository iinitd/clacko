import ExpoModulesCore
import Foundation

/// One URLSessionWebSocketTask per socket id. Unlike React Native's SocketRocket
/// path, URLSessionWebSocketTask does not add an Origin header, which Codex
/// app-server rejects outright.
public class ClackoWebSocketModule: Module {
  private let lock = NSLock()
  private var session: URLSession?
  private var tasks: [Int: URLSessionWebSocketTask] = [:]
  private var delegates: [Int: ClackoWebSocketDelegate] = [:]
  private var live: Set<Int> = []

  public func definition() -> ModuleDefinition {
    Name("ClackoWebSocket")

    Events("onOpen", "onMessage", "onClose")

    Function("connect") { (id: Int, url: String, headers: [String: String]) in
      self.connect(id: id, url: url, headers: headers)
    }

    Function("send") { (id: Int, text: String) in
      self.send(id: id, text: text)
    }

    Function("close") { (id: Int, code: Int, reason: String?) in
      self.close(id: id, code: code, reason: reason ?? "")
    }

    OnDestroy {
      self.shutdown()
    }
  }

  private func connect(id: Int, url: String, headers: [String: String]) {
    guard let parsed = URL(string: url),
          let scheme = parsed.scheme?.lowercased(),
          scheme == "ws" || scheme == "wss" else {
      sendEvent("onClose", ["id": id, "code": 1006, "reason": "Invalid WebSocket URL"])
      return
    }

    var request = URLRequest(url: parsed)
    for (name, value) in headers {
      request.setValue(value, forHTTPHeaderField: name)
    }

    let task: URLSessionWebSocketTask
    lock.lock()
    if session == nil {
      let configuration = URLSessionConfiguration.default
      configuration.waitsForConnectivity = false
      session = URLSession(configuration: configuration)
    }
    guard let currentSession = session else {
      lock.unlock()
      sendEvent("onClose", ["id": id, "code": 1006, "reason": "Could not create the WebSocket session."])
      return
    }
    task = currentSession.webSocketTask(with: request)
    let delegate = ClackoWebSocketDelegate(
      onOpen: { [weak self] in self?.handleOpen(id) },
      onClosed: { [weak self] code, reason in self?.handleClosed(id, code: code, reason: reason) },
      onFailed: { [weak self] message, status in self?.handleFailure(id, message: message, status: status) }
    )
    task.delegate = delegate
    tasks[id] = task
    delegates[id] = delegate
    live.insert(id)
    lock.unlock()

    task.resume()
    receive(id, task: task)
  }

  private func receive(_ id: Int, task: URLSessionWebSocketTask) {
    task.receive { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(let message):
        guard self.isLive(id) else { return }
        let text: String
        switch message {
        case .string(let value):
          text = value
        case .data(let data):
          text = String(decoding: data, as: UTF8.self)
        @unknown default:
          return
        }
        self.sendEvent("onMessage", ["id": id, "data": text])
        self.receive(id, task: task)
      case .failure:
        // Handshake and network failures are reported by the URLSession
        // delegate, which also has the HTTP status response.
        break
      }
    }
  }

  private func send(id: Int, text: String) {
    lock.lock()
    let task = tasks[id]
    lock.unlock()
    task?.send(.string(text)) { [weak self] error in
      guard let self, let error else { return }
      let ns = error as NSError
      if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
      let status = (task?.response as? HTTPURLResponse)?.statusCode
      self.handleFailure(id, message: error.localizedDescription, status: status)
    }
  }

  private func close(id: Int, code: Int, reason: String) {
    lock.lock()
    let task = tasks.removeValue(forKey: id)
    delegates.removeValue(forKey: id)
    live.remove(id)
    lock.unlock()
    let closeCode = URLSessionWebSocketTask.CloseCode(rawValue: code) ?? .normalClosure
    task?.cancel(with: closeCode, reason: Data(reason.utf8))
  }

  private func isLive(_ id: Int) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return live.contains(id)
  }

  private func handleOpen(_ id: Int) {
    guard isLive(id) else { return }
    sendEvent("onOpen", ["id": id])
  }

  private func handleClosed(_ id: Int, code: Int, reason: String) {
    lock.lock()
    guard live.remove(id) != nil else {
      lock.unlock()
      return
    }
    tasks.removeValue(forKey: id)
    delegates.removeValue(forKey: id)
    lock.unlock()
    sendEvent("onClose", ["id": id, "code": code, "reason": reason])
  }

  private func handleFailure(_ id: Int, message: String, status: Int?) {
    lock.lock()
    guard live.remove(id) != nil else {
      lock.unlock()
      return
    }
    tasks.removeValue(forKey: id)
    delegates.removeValue(forKey: id)
    lock.unlock()
    let reason = status.map { "HTTP \($0)" } ?? message
    sendEvent("onClose", ["id": id, "code": 1006, "reason": reason])
  }

  private func shutdown() {
    lock.lock()
    let active = Array(tasks.values)
    tasks.removeAll()
    delegates.removeAll()
    live.removeAll()
    let currentSession = session
    session = nil
    lock.unlock()
    for task in active {
      task.cancel(with: .goingAway, reason: nil)
    }
    currentSession?.invalidateAndCancel()
  }
}

private final class ClackoWebSocketDelegate: NSObject, URLSessionWebSocketDelegate {
  private let onOpen: () -> Void
  private let onClosed: (Int, String) -> Void
  private let onFailed: (String, Int?) -> Void

  init(
    onOpen: @escaping () -> Void,
    onClosed: @escaping (Int, String) -> Void,
    onFailed: @escaping (String, Int?) -> Void
  ) {
    self.onOpen = onOpen
    self.onClosed = onClosed
    self.onFailed = onFailed
  }

  func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didOpenWithProtocol protocol: String?
  ) {
    onOpen()
  }

  func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
    reason: Data?
  ) {
    onClosed(Int(closeCode.rawValue), String(decoding: reason ?? Data(), as: UTF8.self))
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let error else { return }
    let ns = error as NSError
    if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled {
      return
    }
    let status = (task.response as? HTTPURLResponse)?.statusCode
    onFailed(error.localizedDescription, status)
  }
}
