# wf-dd

按完整目录名查找依赖、缓存与构建产物，预览大小和最近修改日期，选中后移入回收站。需要 Node.js 22.18 或更高版本。

## 快速开始

以下用法针对 2.x。发布前可在仓库根目录执行 `pnpm run build`，用 `node packages/delete-dir/bin/wf-dd` 代替 `wf-dd`。

```sh
npm install -g wf-delete-dir-cli@2
wf-dd ~/code --dry-run
wf-dd ~/code
```

省略路径时扫描当前目录。交互模式下输入目标和排除目录名，使用上下键移动，空格切换，A 全选或清空，回车复核绝对路径和总大小。默认不勾选，最后一次确认默认为否。Ctrl+C 取消提示。

## 扫描与筛选

```sh
wf-dd ~/code --target node_modules,dist,build --exclude vendor,fixtures --dry-run
wf-dd ~/code --older-than 90d --min-size 500MB --sort mtime --dry-run
wf-dd ~/code --config ./cleanup.json --json
```

| 参数            | 行为                                                                                                                                         |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `-t, --target`  | 默认 `node_modules`。区分大小写，按名称精确匹配。逗号分隔，去重并忽略空项，不支持路径、通配符和版本库元数据目录                              |
| `-e, --exclude` | 默认跳过 `.git,.idea,.gradle,coverage,test,tests,src,dist`。显式列表替换默认值，传空字符串可清空。显式排除优先于目标，显式目标可覆盖默认排除 |
| `--older-than`  | 以目录及其内容中最新的修改时间计算，支持 h、d、w。日期按 UTC 展示，不代表上次使用时间                                                        |
| `--min-size`    | 最小逻辑大小，支持字节、KB 到 TB 和 KiB 到 TiB                                                                                               |
| `--sort`        | `size` 从大到小（默认），`mtime` 从旧到新，`name` 按路径                                                                                     |
| `--config`      | 只读取明确指定的 JSON 文件，命令行选项优先                                                                                                   |
| `--dry-run`     | 只预览，不能与 `--yes` 同用                                                                                                                  |
| `--json`        | 标准输出为单个 JSON 对象，默认仅预览                                                                                                         |
| `-y, --yes`     | 跳过选择和确认，处理全部匹配项。非交互执行清理时必须指定                                                                                     |
| `--permanent`   | 将回收站操作改为永久删除，仍需确认或显式传入 `--yes`                                                                                         |

配置文件示例，所有字段均为可选字符串。未知字段和执行开关都会被拒绝。

```json
{
  "target": "node_modules,build",
  "exclude": "src,tests,vendor",
  "minSize": "500MB",
  "olderThan": "90d",
  "sort": "size"
}
```

## 清理边界

- 不允许从文件系统根目录、当前用户主目录及其上级、受保护的系统目录或符号链接根目录启动。扫描不跟随符号链接，跳过其他设备和未明确指定的隐藏目录。
- 排除规则只作用于寻找目标的过程。命中后会把**整个目录**作为一项处理，包含其隐藏文件、内部链接本身和排除列表中的同名子目录。嵌套目标不会重复清理。
- 统计普通文件的逻辑字节数，不计算链接目标，硬链接可能重复计数。移入回收站通常要等清空后才释放空间。回收站操作失败时不会改用永久删除。
- 扫描最多同时处理 16 项，清理最多同时处理 4 个目录。读取不完整的候选会被跳过，其他候选可继续处理。操作前重新核对路径、设备、目录标识和目录变更时间。检查和执行并非原子操作，请在可信且停止写入的项目中使用。
- 从 1.x 升级时请注意精确匹配、默认移入回收站及失败退出码的变化。先用 `--dry-run` 检查，再在同样的条件下执行清理。每次调用都会重新扫描。

## 脚本与报告

```sh
wf-dd ~/code --target node_modules --older-than 90d --json
# 确认范围后，将全部匹配项移入回收站
wf-dd ~/code --target node_modules --older-than 90d --json --yes
```

报告包含 `root`、`action`、`dryRun`、遍历目录数 `visited`、筛选掉的数量 `filtered`、匹配数 `matched` 和逻辑总量 `bytes`。每条 `items` 包含绝对路径、字节数、修改时间及状态。预览时全部匹配项计入 `skipped`。实际处理结果见 `succeeded`、`processedBytes`、`failed`、`errors` 和 `scanErrors`。参数或配置错误返回含 `error` 的对象。

退出码 0 表示正常完成，也包括无匹配、空选择或拒绝确认。1 表示参数、读取或清理错误，可能已有部分目录处理成功。130 表示提示阶段被中断。
