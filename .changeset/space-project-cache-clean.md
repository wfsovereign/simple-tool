---
"@wfsovereign/space": minor
---

新增 `space project`，按工作区查看项目、Git 状态与闲置证据。新增 `space cache`，检查 npm、pnpm 与 Gradle 共享缓存，并可单独确认 pnpm store 维护。新增 `space clean`，默认预览闲置项目的可重建目录，交互选择后重新验证并移入回收站。

运行 `space` 可在启动目录内逐层浏览、筛选和切换子目录。支持从磁盘排行深入分析、在同一目录切换操作、复核待清理目录，以及单独检查用户级缓存。直接运行 `space project [目录]` 可查看中文空间排行、筛选闲置项目、查看明细、调整闲置天数并勾选项目复核清理。保留 `project list`、`project idle` 和 JSON 单次查询。
