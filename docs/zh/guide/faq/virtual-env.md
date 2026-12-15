# 虚拟环境问题

## Windows 需要自己安装 Python 吗？

Windows x64 只需按[安装指南](../installation.md)安装 XPI，完整解压 ZIP，双击 `server/Start-Server-Windows.cmd`。启动器会在需要时下载 uv 到 `.launcher-tools`，准备 Python 3.12，再按 `requirements.txt` 和 `config/venv.json.example` 下载依赖与配套引擎。首次启动请保持联网，等窗口显示「翻译环境已就绪」。

## 预热安装卡住或失败

在启动窗口显示的地址后加 `/health`，查看 `nextPreparation`。`preparing` 说明服务已启动，正在安装依赖或检查字体和模型。此时提交的 Next 任务会等待，取消某一任务不会停止其他任务共用的下载。`ready` 表示资源准备完成。`retry-on-demand` 表示首次准备未完成，恢复网络后可发起翻译重试，或在原目录重启。

先看失败的文件或站点。安装引擎需要能访问 YK 的两个 GitHub 发布页，Python 包和模型也有各自的下载地址。检查安装目录、用户缓存的写权限及磁盘空间。完整资源可复用。详见[网络问题](./network.md)。

## Failed to canonicalize script path

虚拟环境会记录创建时的路径。若移动或改名后无法启动，可恢复原路径，或将 `server.zip` 解压到新的固定目录再启动。保留配置和译文，不要把旧虚拟环境复制到新目录。桌面快捷方式应指向新目录中的启动文件。

## conda/uv 安装后命令不识别

双击启动器下载的 uv 只在启动窗口中可用，在另一个 PowerShell 窗口输入 `uv` 可能找不到它。日常使用直接双击原启动文件即可。自建环境请确认在对应终端中运行命令，参见[引擎环境维护](../package-update.md)。

## Windows Conda 提示没有 Python 可执行文件

手动使用 Conda 时，解释器通常位于环境根目录的 `python.exe`，uv 环境则位于 `Scripts/python.exe`。可以用 `conda run -n zotero-pdf2zh-next-venv python --version` 核实所选环境。保留已有环境和配置，按[维护指南](../package-update.md)检查已安装版本。

## subprocess.CalledProcessError 错误

这条消息只表示子进程退出。向上查看最早的依赖、资源、路径或服务商错误。分享前遮盖密钥和个人信息，参见[反馈指南](./asking-questions.md)。
