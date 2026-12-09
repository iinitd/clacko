import ExpoModulesCore
import UIKit

public class ClackoTapModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClackoTap")

    // A wrapper that reports a quick tap without taking the touch from the view
    // inside it. The reader pages on that tap, and a long press or a drag still
    // reaches the web content underneath for text selection.
    View(ClackoTapView.self) {
      Events("onTap")
    }
  }
}

final class ClackoTapView: ExpoView {
  let onTap = EventDispatcher()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)

    let recognizer = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
    // The web view keeps every touch it would otherwise receive: selection,
    // scrolling and link taps all behave as if this view were not here.
    recognizer.cancelsTouchesInView = false
    recognizer.delegate = self
    addGestureRecognizer(recognizer)
  }

  @objc private func handleTap(_ recognizer: UITapGestureRecognizer) {
    let point = recognizer.location(in: self)
    onTap(["x": Double(point.x), "y": Double(point.y)])
  }
}

extension ClackoTapView: UIGestureRecognizerDelegate {
  // The web view has its own recognisers for links and selection; running ours
  // alongside them is what makes a tap page without breaking them.
  public func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    true
  }
}
