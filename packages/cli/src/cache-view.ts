import { confirm, select } from '@inquirer/prompts'
import { type Cache, inspect, prune, tools } from './cache.js'
import { size } from './format.js'

const labels = {
  available: '可用',
  busy: '可能被占用',
  missing: '未找到',
  unknown: '归属未知',
  error: '读取失败',
}

function summary(item: Cache) {
  return [
    item.tool,
    item.version,
    labels[item.state],
    item.bytes === null ? '大小未知' : size(item.bytes),
  ]
    .filter(Boolean)
    .join('  ·  ')
}

async function details(item: Cache) {
  while (true) {
    console.log('\n用户级共享缓存 ·', summary(item))
    console.log('位置', JSON.stringify(item.path), '· 来源', JSON.stringify(item.source))
    if (!item.operation)
      console.log(
        '仅检查',
        item.state === 'available' ? '不支持限定范围的维护操作' : JSON.stringify(item.reason),
      )
    const action = await select({
      message: '缓存详情',
      choices: [
        ...(item.operation ? [{ name: '预览 pnpm store prune', value: 'preview' }] : []),
        { name: '返回缓存列表', value: 'back' },
        { name: '返回目录选择', value: 'browse' },
        { name: '退出 Space', value: 'exit' },
      ],
    })
    if (action !== 'preview') return action
    console.log(
      '将清理共享 store 中未引用的依赖和共享元数据。此操作不经过回收站，其他项目可能需要重新下载依赖，实际释放量未知。',
    )
    if (
      !(await confirm({
        message: `对 ${JSON.stringify(item.path)} 执行 pnpm store prune？`,
        default: false,
      }))
    )
      continue
    const result = await prune(item)
    if (result.status === 'failed') console.error('维护失败', JSON.stringify(result))
    else console.log('维护完成，实际释放量未知。')
    return 'refresh'
  }
}

export async function cacheView() {
  while (true) {
    console.log('\n正在检查用户级共享缓存，范围覆盖多个项目…')
    const entries = await Promise.all(tools.map((tool) => inspect(tool)))
    while (true) {
      const action = await select({
        message: '用户级共享缓存 · 选择工具查看详情',
        choices: [
          ...entries.map((item) => ({ name: summary(item), value: item.tool })),
          { name: '重新检查', value: 'refresh' },
          { name: '返回目录选择', value: 'browse' },
          { name: '退出 Space', value: 'exit' },
        ],
      })
      const item = entries.find((item) => item.tool === action)
      const result = item ? await details(item) : action
      if (result === 'refresh') break
      if (result !== 'back') return result
    }
  }
}
