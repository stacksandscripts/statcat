import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';
import prettier from 'eslint-config-prettier';

// eslint-config-next 16 ships native flat config arrays, so no eslintrc
// compatibility layer is required.
const config = [
  {
    ignores: [
      '.next/**',
      '.bridge/**',
      'node_modules/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      'next-env.d.ts',
    ],
  },
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    rules: {
      // Money and dates are easy to get wrong silently. An unused value or a
      // loose comparison is usually a sign a calculation was dropped.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      eqeqeq: ['error', 'always'],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },
  {
    // Command-line tools: printing to stdout is their entire purpose.
    files: ['scripts/**/*.{ts,mjs}', 'tests/e2e/seed-users.ts'],
    rules: { 'no-console': 'off' },
  },
  // Must stay last so it can switch off stylistic rules Prettier owns.
  prettier,
];

export default config;
