Pod::Spec.new do |s|
  s.name           = 'ClackoTap'
  s.version        = '1.0.0'
  s.summary        = 'Reports a quick tap over its content without cancelling the touch.'
  s.description    = 'A tap recogniser that coexists with the view it wraps, so the reader can page on a tap and still select text with a long press.'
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
