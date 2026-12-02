'use strict'

const DEFAULTS = Object.freeze({
  modelPath: 'model/大肥鱼.model3.json',
  hiddenParts: ['Part46'],
})

function validateAssetLayout(assetDir, config, existsSync) {
  const exists = typeof existsSync === 'function' ? existsSync : require('node:fs').existsSync
  const profile = normalizeModelConfig(config)
  const required = [
    'lib/pixi.min.js',
    'lib/live2dcubismcore.min.js',
    'lib/cubism4.min.js',
    profile.modelPath,
  ]
  const missing = required.filter((rel) => !exists(require('node:path').join(assetDir, ...rel.split('/'))))
  return { ok: missing.length === 0, missing, profile }
}

function normalizeModelConfig(value) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const rawPath = typeof input.modelPath === 'string' ? input.modelPath.trim() : DEFAULTS.modelPath
  const parts = rawPath.replace(/\\/g, '/').split('/')
  const validPath = rawPath.length > 0 && rawPath.length <= 240 &&
    !rawPath.startsWith('/') && !/^[a-z][a-z0-9+.-]*:/i.test(rawPath) &&
    !rawPath.includes('?') && !rawPath.includes('#') && !rawPath.includes('%') &&
    parts.every((p) => p && p !== '.' && p !== '..') &&
    rawPath.toLowerCase().endsWith('.model3.json')
  const hiddenParts = Array.isArray(input.hiddenParts)
    ? input.hiddenParts.filter((p) => typeof p === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(p)).slice(0, 64)
    : DEFAULTS.hiddenParts.slice()
  return {
    modelPath: validPath ? parts.join('/') : DEFAULTS.modelPath,
    hiddenParts,
  }
}

module.exports = { DEFAULTS, normalizeModelConfig, validateAssetLayout }
