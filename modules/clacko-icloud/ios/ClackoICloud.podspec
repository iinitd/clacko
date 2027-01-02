Pod::Spec.new do |s|
  s.name           = 'ClackoICloud'
  s.version        = '1.0.0'
  s.summary        = 'Resolves the app iCloud container and downloads ubiquitous files.'
  s.description    = 'Exposes the Clacko iCloud Drive container root and ensures placeholder files are downloaded before reading them.'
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
