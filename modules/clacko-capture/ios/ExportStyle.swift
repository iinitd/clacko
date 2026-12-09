import UIKit

/**
 * The visual contract between JS and the native renderer.
 *
 * Everything that can vary between export presets lives here: card size and
 * scale, card and content backgrounds, content fit, a list of borders (so
 * double/inset/dashed frames are just data), and the full banner treatment.
 * Adding a new preset on the JS side does not change the native method
 * signature; it only sends a different style object.
 */

struct ExportBorderStyle {
  var inset: CGFloat = 0
  /// Distance from the card's bottom edge. Defaults to the content area's
  /// bottom, which frames the content and leaves the banner outside.
  var bottomInset: CGFloat?
  var color: UIColor = UIColor(red: 0.86, green: 0.86, blue: 0.88, alpha: 1)
  var width: CGFloat = 1
  var radius: CGFloat = 0
  var dash: [CGFloat] = []
}

struct ExportBannerStyle {
  var enabled: Bool = true
  var text: String = "Crafted with Clacko"
  var height: CGFloat = 48
  var background: UIColor = .white
  var color: UIColor = UIColor(red: 0.09, green: 0.09, blue: 0.11, alpha: 1)
  var fontSize: CGFloat = 13
  var fontWeight: UIFont.Weight = .medium
  var align: NSTextAlignment = .right
  var paddingHorizontal: CGFloat = 20
  var letterSpacing: CGFloat = 0.2
}

struct ExportCardStyle {
  var width: CGFloat = 360
  var height: CGFloat = 480
  var scale: CGFloat = 3
  var background: UIColor = .white
  var contentInset: CGFloat = 16
  var radius: CGFloat = 0
  /// "contain", "cover", "width" or "height".
  var contentFit: String = "contain"
  var borders: [ExportBorderStyle] = []
  var banner: ExportBannerStyle = ExportBannerStyle()

  static func parse(_ json: String) -> ExportCardStyle {
    var style = ExportCardStyle()
    let dict = styleObject(json)
    style.width = styleNumber(dict, "width", style.width)
    style.height = styleNumber(dict, "height", style.height)
    style.scale = styleNumber(dict, "scale", style.scale)
    style.background = styleColor(dict["background"], style.background)
    style.contentInset = styleNumber(dict, "contentInset", style.contentInset)
    style.radius = styleNumber(dict, "radius", style.radius)
    style.contentFit = styleString(dict, "contentFit", style.contentFit)
    style.banner = parseBanner(dict["banner"] as? [String: Any])
    if let raw = dict["borders"] as? [[String: Any]] {
      style.borders = raw.map(parseBorder)
    }
    return style
  }
}

struct ExportLongStyle {
  var scale: CGFloat = 3
  var background: UIColor = .white
  var banner: ExportBannerStyle = ExportBannerStyle()

  static func parse(_ json: String) -> ExportLongStyle {
    var style = ExportLongStyle()
    let dict = styleObject(json)
    style.scale = styleNumber(dict, "scale", style.scale)
    style.background = styleColor(dict["background"], style.background)
    style.banner = parseBanner(dict["banner"] as? [String: Any])
    return style
  }
}

// MARK: - Parsing helpers

private func styleObject(_ json: String) -> [String: Any] {
  guard
    let data = json.data(using: .utf8),
    let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
  else {
    return [:]
  }
  return object
}

private func styleNumber(
  _ dict: [String: Any],
  _ key: String,
  _ fallback: CGFloat
) -> CGFloat {
  guard let value = dict[key] as? NSNumber else { return fallback }
  return CGFloat(value.doubleValue)
}

private func styleBool(
  _ dict: [String: Any],
  _ key: String,
  _ fallback: Bool
) -> Bool {
  (dict[key] as? NSNumber)?.boolValue ?? fallback
}

private func styleString(
  _ dict: [String: Any],
  _ key: String,
  _ fallback: String
) -> String {
  (dict[key] as? String) ?? fallback
}

private func styleColor(_ value: Any?, _ fallback: UIColor) -> UIColor {
  guard let hex = value as? String, !hex.isEmpty else { return fallback }
  return UIColor(clackoHex: hex)
}

private func styleWeight(_ value: Any?) -> UIFont.Weight {
  switch (value as? String)?.lowercased() {
  case "regular": return .regular
  case "semibold": return .semibold
  case "bold": return .bold
  default: return .medium
  }
}

private func styleAlign(_ value: Any?) -> NSTextAlignment {
  switch (value as? String)?.lowercased() {
  case "left": return .left
  case "center": return .center
  default: return .right
  }
}

private func parseBanner(_ dict: [String: Any]?) -> ExportBannerStyle {
  var banner = ExportBannerStyle()
  guard let dict else { return banner }
  banner.enabled = styleBool(dict, "enabled", banner.enabled)
  banner.text = styleString(dict, "text", banner.text)
  banner.height = styleNumber(dict, "height", banner.height)
  banner.background = styleColor(dict["background"], banner.background)
  banner.color = styleColor(dict["color"], banner.color)
  banner.fontSize = styleNumber(dict, "fontSize", banner.fontSize)
  banner.fontWeight = styleWeight(dict["fontWeight"])
  banner.align = styleAlign(dict["align"])
  banner.paddingHorizontal = styleNumber(
    dict,
    "paddingHorizontal",
    banner.paddingHorizontal
  )
  banner.letterSpacing = styleNumber(dict, "letterSpacing", banner.letterSpacing)
  return banner
}

private func parseBorder(_ dict: [String: Any]) -> ExportBorderStyle {
  var border = ExportBorderStyle()
  border.inset = styleNumber(dict, "inset", border.inset)
  if let value = dict["bottomInset"] as? NSNumber {
    border.bottomInset = CGFloat(value.doubleValue)
  }
  border.color = styleColor(dict["color"], border.color)
  border.width = styleNumber(dict, "width", border.width)
  border.radius = styleNumber(dict, "radius", border.radius)
  if let raw = dict["dash"] as? [NSNumber] {
    border.dash = raw.map { CGFloat($0.doubleValue) }
  }
  return border
}

extension UIColor {
  convenience init(clackoHex hex: String) {
    let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
    guard digits.count == 6, let value = UInt64(digits, radix: 16) else {
      self.init(red: 0.86, green: 0.86, blue: 0.88, alpha: 1)
      return
    }
    self.init(
      red: CGFloat((value & 0xFF0000) >> 16) / 255,
      green: CGFloat((value & 0x00FF00) >> 8) / 255,
      blue: CGFloat(value & 0x0000FF) / 255,
      alpha: 1
    )
  }
}
