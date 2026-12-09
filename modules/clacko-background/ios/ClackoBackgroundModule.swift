import ExpoModulesCore
import UIKit

/**
 * Holds one `UIApplication` background task while an agent turn is streaming.
 *
 * iOS normally suspends a backgrounded app within seconds. A background task
 * buys roughly 30 seconds after the app leaves the foreground — enough for a
 * short tail of a turn to finish, persist, and report, instead of being cut
 * mid-request. It is not a way to run a turn for minutes; that has to live on a
 * server.
 *
 * Begin while the app is still active: the system spends the window when the
 * app actually moves to the background, not when the task is created.
 */
public class ClackoBackgroundModule: Module {
  private var task: UIBackgroundTaskIdentifier = .invalid

  public func definition() -> ModuleDefinition {
    Name("ClackoBackground")

    Function("begin") {
      DispatchQueue.main.async {
        self.endTask()
        self.task = UIApplication.shared.beginBackgroundTask(withName: "ClackoAgentRun") {
          // Expired: let iOS suspend us again. The turn stays resumable in the
          // session history, but the request itself is gone.
          self.endTask()
        }
      }
    }

    Function("end") {
      DispatchQueue.main.async {
        self.endTask()
      }
    }

    OnDestroy {
      DispatchQueue.main.async {
        self.endTask()
      }
    }
  }

  private func endTask() {
    guard task != .invalid else { return }
    UIApplication.shared.endBackgroundTask(task)
    task = .invalid
  }
}
