import ExpoModulesCore
import UIKit

public class ClackoAppearanceModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClackoAppearance")

    // A concrete colour, not a dynamic one: the app resolves its theme in JS
    // (which can have more than two appearances) and calls this again whenever
    // the theme changes.
    Function("setWindowTint") { (color: String) in
      let tint = UIColor(clackoHex: color)
      DispatchQueue.main.async {
        for scene in UIApplication.shared.connectedScenes {
          guard let windowScene = scene as? UIWindowScene else { continue }
          for window in windowScene.windows {
            window.tintColor = tint
          }
        }
      }
    }
  }
}

private extension UIColor {
  convenience init(clackoHex hex: String) {
    let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
    var value: UInt64 = 0
    Scanner(string: digits).scanHexInt64(&value)
    let red = CGFloat((value & 0xFF0000) >> 16) / 255
    let green = CGFloat((value & 0x00FF00) >> 8) / 255
    let blue = CGFloat(value & 0x0000FF) / 255
    self.init(red: red, green: green, blue: blue, alpha: 1)
  }
}
