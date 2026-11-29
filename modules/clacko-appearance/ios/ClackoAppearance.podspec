Pod::Spec.new do |s|
  s.name           = 'ClackoAppearance'
  s.version        = '1.0.0'
  s.summary        = 'Tints native selection surfaces with the app accent colour.'
  s.description    = 'Sets the key window tint so text selection, carets and controls follow the app accent colour.'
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
