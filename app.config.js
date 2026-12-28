// Non-production variants get their own bundle identifier and URL scheme so
// they can sit on a device next to the TestFlight build instead of replacing
// it. EAS sets APP_VARIANT from the build profile in eas.json.
const VARIANTS = {
  dev: {
    name: "Clacko Dev",
    scheme: "puff-dev",
    bundleIdentifier: "lol.milio.puff.dev",
  },
  preview: {
    name: "Clacko Preview",
    scheme: "puff-preview",
    bundleIdentifier: "lol.milio.puff.preview",
  },
};

module.exports = ({ config }) => {
  const variant = VARIANTS[process.env.APP_VARIANT];
  if (!variant) {
    return config;
  }

  return {
    ...config,
    name: variant.name,
    scheme: variant.scheme,
    ios: {
      ...config.ios,
      bundleIdentifier: variant.bundleIdentifier,
    },
  };
};
