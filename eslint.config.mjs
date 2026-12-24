import js from '@eslint/js'
import { defineConfig } from 'eslint/config'
import tseslint from 'typescript-eslint'

export default defineConfig(
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'build/**',
      'coverage/**',
    ],
  },
  {
    files: ['**/*.{js,mjs,cjs,ts,mts,cts}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
    ],
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
    },
  },
  {
    files: ['desktop/admin/*.cjs'],
    languageOptions: {
      globals: { require: 'readonly', __dirname: 'readonly' },
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['desktop/admin/renderer.js'],
    languageOptions: {
      globals: { document: 'readonly', localStorage: 'readonly', Option: 'readonly', window: 'readonly' },
    },
  },
  {
    files: ['public/notification-worker.js', 'public/ops-worker.js'],
    languageOptions: {
      globals: { clients: 'readonly', self: 'readonly', URL: 'readonly' },
    },
  },
  {
    files: ['public/scripts/**/*.js'],
    languageOptions: {
      globals: {
        AbortController: 'readonly',
        atob: 'readonly',
        escapeMarket: 'readonly',
        marketMoney: 'readonly',
        document: 'readonly',
        fetch: 'readonly',
        getComputedStyle: 'readonly',
        history: 'readonly',
        location: 'readonly',
        localStorage: 'readonly',
        console: 'readonly',
        navigator: 'readonly',
        Notification: 'readonly',
        URLSearchParams: 'readonly',
        URL: 'readonly',
        window: 'readonly',
        performance: 'readonly',
        requestAnimationFrame: 'readonly',
        setTimeout: 'readonly',
        setInterval: 'readonly',
        AudioContext: 'readonly',
        authReady: 'readonly',
        setNavCurrent: 'readonly',
        showLeaderboard: 'readonly',
        showOwnProfile: 'readonly',
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { varsIgnorePattern: '^(authReady|setNavCurrent|showLeaderboard|showOwnProfile)$' },
      ],
    },
  },
)
