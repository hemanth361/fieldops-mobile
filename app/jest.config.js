/** Two projects: `core` is plain TypeScript in Node (fast, no React Native); `ui` uses the jest-expo preset. */
module.exports = {
  testTimeout: 20000,
  projects: [
    {
      displayName: 'core',
      testEnvironment: 'node',
      roots: ['<rootDir>/src/core'],
      testMatch: ['**/*.test.ts'],
      transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: { module: 'commonjs', moduleResolution: 'node', target: 'ES2020', strict: true, esModuleInterop: true, isolatedModules: true } }] },
    },
    {
      displayName: 'ui',
      preset: 'jest-expo',
      roots: ['<rootDir>/src/ui', '<rootDir>/src/services', '<rootDir>/src/i18n'],
      testMatch: ['**/*.test.ts?(x)'],
      setupFiles: ['<rootDir>/jest.setup.ui.js'],
      setupFilesAfterEnv: ['@testing-library/react-native/extend-expect'],
      transformIgnorePatterns: [
        'node_modules/(?!((jest-)?react-native|@react-native(-community)?|expo(nent)?|@expo(nent)?/.*|@react-navigation/.*|react-native-screens|react-native-safe-area-context))',
      ],
    },
  ],
  coverageThreshold: { global: { lines: 90, branches: 80 } },
  collectCoverageFrom: ['src/core/**/*.ts', '!src/core/**/__tests__/**'],
};
