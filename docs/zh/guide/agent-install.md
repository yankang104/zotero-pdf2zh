# 让 Agent 协助安装 Zotero PDF2zh (YK)

可以将这段话交给能操作本机的助手。

> 请按 [YK 安装指南](https://github.com/yankang104/zotero-pdf2zh/blob/main/docs/zh/guide/installation.md) 安装插件和配套服务，保留我现有的配置、文献和译文。Windows 上请用包内的双击启动文件。请确认下次也能正常启动，核对插件连接并用一页可公开的 PDF 试译。需要模型密钥时由我在 Zotero 里填写。

## 先检查已有安装

核对 Zotero 中启用的插件名称、版本和服务地址。旧版仍有任务时先等它完成，保留旧服务目录。使用团队已有的可信服务时，确认地址和版本，只安装配套 XPI。使用容器时查看 [Docker 部署](./docker.md)。

## 下载和启动

1. 从[同一份 YK 正式发布](https://github.com/yankang104/zotero-pdf2zh/releases/latest)下载 `zotero-pdf-2-zh.xpi` 和 `server.zip`。在 Zotero 的「工具 → 插件」中点齿轮，选择「从文件安装插件」，打开原始 XPI。确认 YK 插件已启用。
2. Windows x64 上完整解压 ZIP 到新的可写目录。双击 `server/Start-Server-Windows.cmd`，保持联网。启动器按清单准备运行环境、字体和模型。若需桌面入口，为该文件创建快捷方式，保留原目录。macOS 和 Linux 需要编译工具，见[安装指南](./installation.md)。
3. 等启动窗口显示「翻译环境已就绪」。打开窗口显示的地址，在末尾加 `/health`，核对 `edition` 为 `YK`、`version` 与 XPI 一致、`nextPreparation` 为 `ready`。在 Zotero 里点击「检查连接」。如需手动填写地址，去掉 `/health`。默认端口被旧版占用时，以新窗口显示的地址为准。

## 试译和验收

确认目标语言和输出形式。默认 `pdf2zh_next` 与 `siliconflowfree` 可用于免密钥试译，实际可用性取决于服务商。用户有自己的模型时，在「进阶设置 → LLM API 配置管理」选择协议、地址和模型，由用户填写密钥并激活配置。再到翻译方向中选中该服务。在线服务会收到文档内容，测试和翻译都可能计费。

用获准外发的一页原文 PDF，在 Zotero 中右键选择双语对照或单语翻译。查看监控页，打开原条目下新增的 PDF，检查译文、页数和版面。重启服务时等任务完成后再关闭原窗口，使用同一个启动文件确认环境可复用。

## 按第一条错误排查

| 现象 | 下一步 |
| --- | --- |
| 启动文件闪退、目录拒绝写入 | 检查完整解压、文件权限和剩余空间，见[环境配置](./faq/environment.md)。 |
| 仍在下载或首次准备失败 | 查看 `nextPreparation` 和第一条下载错误，检查网络后重试，见[虚拟环境](./faq/virtual-env.md)。 |
| 服务能访问，插件连接失败 | 对照实际地址、版本和宿主机端口，见[网络问题](./faq/network.md)。 |
| 服务返回 401、403 或 429 | 由用户核查当前配置、模型权限、额度和请求速率，见[翻译服务](./faq/translation-service.md)。 |
| 找不到菜单或译文 | 核对 PDF 附件是否已下载、输出形式及原条目，见[插件功能](./faq/plugin-features.md)。 |

记录已验证的步骤、实际版本及脱敏后的首条错误。不要分享密钥、私人文献、完整配置或完整日志。参见[问题反馈](./faq/asking-questions.md)。
