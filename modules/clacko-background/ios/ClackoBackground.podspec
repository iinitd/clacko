Pod::Spec.new do |s|
  s.name           = 'ClackoBackground'
  s.version        = '1.0.0'
  s.summary        = 'Keeps an agent run alive for a short grace window in the background.'
  s.description    = 'Holds a UIApplication background task while a turn streams, so locking or leaving the app does not cut the request off immediately.'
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
