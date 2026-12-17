# 网络问题

## NetworkError when attempting to fetch resource

1. 确认启动窗口仍在运行，打开它显示的地址，查看任务监控页。默认地址是 `http://127.0.0.1:8891`，旧版占用端口时，新版会自动改用空闲端口。
2. 在实际地址后加 `/health`，核对 `edition`、`version` 和 `nextPreparation`。服务能连接时，依赖仍可能在下载。
3. 在 Zotero 的「设置 → PDF2zh → 服务连接」填写不含 `/health` 的地址，点击「检查连接」。账号池模式不会自动切换端口。地址变化后请重新读取账号池，核对所选池和当前资料库。远程部署请确认管理员提供的地址，Docker 以宿主机映射端口为准。
4. 若浏览器能打开但插件失败，核对插件版本、代理和访问权限。只在本机运行时无需向其他设备开放端口。

## 翻译卡在某个地方不动

首次启动会按依赖清单准备 Python、引擎、字体和模型。只要仍有文件下载，保持窗口打开。网络中断后检查首条错误和缓存盘剩余空间。恢复网络后，等正在执行的任务结束，关闭旧窗口并双击原启动文件重试。已下载的完整资源会继续使用。

## 预热步骤卡住

Python 和依赖需要访问包下载站点，YK 引擎需要访问 GitHub 发布附件，字体和模型使用各自的资源站。先定位具体失败的下载，再检查相应站点的网络。若窗口显示首次准备未完成，翻译时会尝试补齐资源。见[虚拟环境问题](./virtual-env.md)。

## 第一次翻译时进度条一直卡在某一处

当 `nextPreparation` 为 `preparing` 时，Next 任务会等待启动准备结束。若已为 `ready`，打开任务监控页查看当前阶段。服务商限流、额度不足或模型地址错误请按[翻译服务问题](./translation-service.md)排查。

## 更新提示 File is not a zip file

下载可能中断，或浏览器保存了错误页面。请从 [YK 正式发布](https://github.com/yankang104/zotero-pdf2zh/releases/latest)重新下载 `server.zip`，完整解压到新目录，确认 `server/` 中有 `server.py` 和 `requirements.txt`。

## 下载服务端失败

从 [GitHub 正式发布附件](https://github.com/yankang104/zotero-pdf2zh/releases/latest/download/server.zip)重新下载，检查网络能否访问 GitHub 及其附件站点。GitHub 生成的源码归档供开发和容器构建使用。Windows 桌面版只需 XPI 和 `server.zip`。

## bing/google 翻译报错或中止

查看服务商的第一条错误。若返回 429，请按提示等待，降低 QPS 和并发数后再试。切换到其他服务前，确认文档允许外发，并核对服务费用。
