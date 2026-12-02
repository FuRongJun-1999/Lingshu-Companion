const path = require('node:path')
const { normalizeModelConfig, DEFAULTS, validateAssetLayout } = require('../../model-config.js')
let pass = 0
function ok(name, value) {
  if (!value) { console.error('FAIL:', name); process.exitCode = 1 }
  else { pass++; console.log('  ✓', name) }
}

ok('缺省配置保持原模型', normalizeModelConfig(null).modelPath === DEFAULTS.modelPath)
ok('允许相对 model3 路径', normalizeModelConfig({ modelPath: 'models/custom.model3.json' }).modelPath === 'models/custom.model3.json')
ok('空路径回到缺省', normalizeModelConfig({ modelPath: '' }).modelPath === DEFAULTS.modelPath)
ok('绝对 URL 回到缺省', normalizeModelConfig({ modelPath: 'https://evil.example/model.model3.json' }).modelPath === DEFAULTS.modelPath)
ok('协议相对 URL 回到缺省', normalizeModelConfig({ modelPath: '//evil.example/model.model3.json' }).modelPath === DEFAULTS.modelPath)
ok('路径穿越回到缺省', normalizeModelConfig({ modelPath: 'model/../../secret.model3.json' }).modelPath === DEFAULTS.modelPath)
ok('反斜杠路径穿越回到缺省', normalizeModelConfig({ modelPath: 'model\\..\\secret.model3.json' }).modelPath === DEFAULTS.modelPath)
ok('非 model3 文件回到缺省', normalizeModelConfig({ modelPath: 'model/readme.txt' }).modelPath === DEFAULTS.modelPath)
ok('路径空片段拒绝', normalizeModelConfig({ modelPath: 'model//custom.model3.json' }).modelPath === DEFAULTS.modelPath)
ok('百分号编码路径拒绝', normalizeModelConfig({ modelPath: '%2e%2e/secret.model3.json' }).modelPath === DEFAULTS.modelPath)
ok('路径空格保留给 URL 构造器编码', normalizeModelConfig({ modelPath: 'my models/a b.model3.json' }).modelPath === 'my models/a b.model3.json')
ok('隐藏部件过滤非法值', JSON.stringify(normalizeModelConfig({ hiddenParts: ['Part1', '../x', 3, 'A-B'] }).hiddenParts) === JSON.stringify(['Part1', 'A-B']))
ok('隐藏部件限制条数', normalizeModelConfig({ hiddenParts: Array.from({ length: 100 }, (_, i) => 'Part' + i) }).hiddenParts.length === 64)

const root = 'assets'
const existsAll = () => true
const all = validateAssetLayout(root, { modelPath: 'model/custom.model3.json', hiddenParts: [] }, existsAll)
ok('完整资源布局通过', all.ok && all.missing.length === 0)
ok('profile 模型文件参与启动检查', all.profile.modelPath === 'model/custom.model3.json')
const absent = path.join(root, 'model/custom.model3.json')
const missingModel = validateAssetLayout(root, { modelPath: 'model/custom.model3.json' }, (p) => p !== absent)
ok('模型描述文件缺失时列出具体文件', !missingModel.ok && missingModel.missing.includes('model/custom.model3.json'))
const missingCore = validateAssetLayout(root, null, (p) => !p.endsWith('live2dcubismcore.min.js'))
ok('Cubism Core 缺失时阻止启动', !missingCore.ok && missingCore.missing.includes('lib/live2dcubismcore.min.js'))
console.log('全部通过: ' + pass + ' 项')
