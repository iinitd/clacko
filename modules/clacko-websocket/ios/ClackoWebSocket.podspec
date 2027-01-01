Pod::Spec.new do |s|
  s.name           = 'ClackoWebSocket'
  s.version        = '1.0.0'
  s.summary        = 'WebSocket client based on URLSessionWebSocketTask.'
  s.description    = 'Connects with custom request headers and does not add a browser Origin header, so native clients can reach servers that reject Origin.'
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
