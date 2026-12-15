# 按使用阶段排查

| 阶段 | 正常表现 | 遇到问题时 |
| --- | --- | --- |
| 下载 | 同一份正式发布中的 XPI 和 `server.zip` 已保存 | [下载和解压](./network.md#server-zip-下载失败) |
| 装插件 | 在「工具 → 插件」从文件安装 XPI，YK 已启用 | [安装与升级](../installation.md) |
| 启动 | 解压后双击 `server/Start-Server-Windows.cmd`，窗口开始准备环境 | [目录权限、Python 和 DLL](./environment.md) |
| 首次下载 | 字体和模型下载完成，窗口显示「翻译环境已就绪」 | [下载中断或等待时间长](./virtual-env.md#预热安装卡住或失败) |
| 连接 | 「检查连接」返回匹配的服务版本 | [连接错误与实际端口](./network.md) |
| 选择模型 | 已选中翻译服务，使用自己的 API 时已激活配置 | [翻译服务](./translation-service.md) |
| 试译 | 右键原文 PDF 后，监控页出现任务，完成后原条目下有新附件 | [菜单、扫描件和译文导入](./plugin-features.md) |

如果仍有问题，请按[反馈指南](./asking-questions.md)提供版本、复现步骤和脱敏后的第一条错误。
