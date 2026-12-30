/**
 * Dynamic config on top of app.json. APP_VARIANT=e2e produces the build the device suites run against:
 *  - cleartext HTTP allowed (CI backend is http://10.0.2.2:8000; Android 9+ blocks cleartext by default)
 *  - a distinct application id, so an e2e build never overwrites a real install on a shared test phone
 * Production builds never get either.
 */
module.exports = ({ config }) => {
  const e2e = process.env.APP_VARIANT === 'e2e';
  return {
    ...config,
    name: e2e ? 'FieldOps E2E' : config.name,
    android: { ...config.android, package: e2e ? 'com.example.fieldops.e2e' : config.android.package },
    ios: { ...config.ios, bundleIdentifier: e2e ? 'com.example.fieldops.e2e' : config.ios.bundleIdentifier },
    plugins: [
      ...(config.plugins ?? []),
      ['expo-build-properties', { android: { usesCleartextTraffic: e2e } }],
    ],
    extra: { ...config.extra, variant: e2e ? 'e2e' : 'production' },
  };
};
