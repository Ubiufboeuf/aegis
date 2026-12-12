import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import json from '@eslint/json'
import { defineConfig } from 'eslint/config'
import stylistic from '@stylistic/eslint-plugin'

const codeFiles = ['**/*.{js,mjs,cjs,ts,mts,cts}']

export default defineConfig([
  {
    files: codeFiles,
    plugins: { js },
    extends: ['js/recommended', tseslint.configs.recommended],
    languageOptions: {
      globals: globals.node
    }
  },
  {
    files: ['**/*.json'],
    plugins: { json },
    language: 'json/json',
    extends: ['json/recommended']
  },
  {
    files: codeFiles,
    plugins: {
      '@stylistic': stylistic
    },
    rules: {
      'no-empty-pattern': 'off',
      '@stylistic/quotes': ['error', 'single'],
      'semi': ['error', 'never'],
      'comma-dangle': ['error', 'never'],
      '@stylistic/eol-last': ['error', 'always'],
      '@typescript-eslint/consistent-type-imports': 'error',
      'space-before-function-paren': ['error', 'always'],
      '@stylistic/arrow-parens': ['error', 'always'],
      '@typescript-eslint/no-unused-vars': 'warn'
    }
  }
])
