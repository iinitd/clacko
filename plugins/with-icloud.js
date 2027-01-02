const { withEntitlementsPlist, withInfoPlist } = require("expo/config-plugins");

// The iCloud container is app-specific and keyed by the build's bundle id, so
// Dev, Preview and production each keep their own container and never mix
// workspaces with the released app.
function containerIdentifierFor(config) {
  const bundleId = config.ios?.bundleIdentifier || config.slug;
  return `iCloud.${bundleId}`;
}

module.exports = function withICloud(config) {
  const containerId = containerIdentifierFor(config);
  const containerName = config.name || "Clacko";

  config = withEntitlementsPlist(config, (cfg) => {
    const entitlements = cfg.modResults;
    const services = new Set(entitlements["com.apple.developer.icloud-services"] || []);
    services.add("CloudDocuments");
    entitlements["com.apple.developer.icloud-services"] = [...services];

    const containers = new Set(entitlements["com.apple.developer.icloud-container-identifiers"] || []);
    containers.add(containerId);
    entitlements["com.apple.developer.icloud-container-identifiers"] = [...containers];

    const ubiquity = new Set(entitlements["com.apple.developer.ubiquity-container-identifiers"] || []);
    ubiquity.add(containerId);
    entitlements["com.apple.developer.ubiquity-container-identifiers"] = [...ubiquity];
    return cfg;
  });

  config = withInfoPlist(config, (cfg) => {
    const plist = cfg.modResults;
    const existing = plist.NSUbiquitousContainers || {};
    plist.NSUbiquitousContainers = {
      ...existing,
      [containerId]: {
        NSUbiquitousContainerIsDocumentScopePublic: true,
        NSUbiquitousContainerName: containerName,
        NSUbiquitousContainerSupportedFolderLevels: "Any",
      },
    };
    plist.ClackoICloudContainerIdentifier = containerId;
    return cfg;
  });

  return config;
};
