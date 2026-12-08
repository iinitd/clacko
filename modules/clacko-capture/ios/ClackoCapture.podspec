Pod::Spec.new do |s|
  s.name           = 'ClackoCapture'
  s.version        = '1.0.0'
  s.summary        = 'Renders HTML into a shareable long image.'
  s.description    = 'Loads an HTML document offscreen in WKWebView, snapshots its full height, and appends the Clacko banner before writing a PNG.'
  s.author         = 'Clacko'
  s.homepage       = 'https://github.com/iinitd/clacko'
  s.license        = { :type => 'MIT' }
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { :git => 'https://github.com/iinitd/clacko.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
