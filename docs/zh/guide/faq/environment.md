# 环境配置问题

Windows x64 用户先按[安装指南](../installation.md)双击启动。首次需要联网并允许向解压目录、用户缓存和临时目录写入文件。

## Windows 提示 DLL 初始化失败

记录首个无法加载的模块名。先确认系统为 Windows x64，使用同一版本的 `server.zip` 完整解压到新目录并启动，避免混用旧引擎。若明确缺少 Visual C++ 运行库，可从 Microsoft 获取 [x64 运行库](https://aka.ms/vs/17/release/vc_redist.x64.exe)。

## Python 版本不兼容

桌面启动器会自动寻找或下载 Python 3.12。以启动窗口打印的 Python 版本和路径为准，其他终端显示的版本可能不同。若提示 `os error 448`，随后出现「已找到下载的 Python，正在继续」，请等待启动器用实际解释器路径继续准备。若最终仍失败，请保留首条错误，检查下载网络和目录权限。

## 插件与 Zotero 版本不兼容

检查 Zotero 桌面版的插件管理器，确认安装的是与 Server 同版本的 YK 插件，按提示重启。YK 4.2.4 至 4.2.6 升级时需要[手动安装一次 XPI](../installation.md)。感谢 [@Aphcity](https://github.com/Aphcity) 对 Zotero 8 适配的贡献。

## 路径包含中文或特殊字符

先检查压缩包是否完整解压，启动文件、`server.py` 和 `requirements.txt` 应在同一目录。若只有桌面快捷方式失败，检查目标路径和工作目录。安装后移动过目录时，参见[虚拟环境路径问题](./virtual-env.md#failed-to-canonicalize-script-path)。

## 权限问题

选择当前账号长期可写的位置。确认安装盘和用户缓存所在盘都有足够空间。macOS 和 Linux 用户请准备 Rust、Cargo 和系统编译工具，必要时从 `server` 目录执行 `sh ./Start-Server.command`。

## 镜像源配置问题

启动器在包源不可用时会尝试其他源。切换 Python 包源无法解决 GitHub、Python 发行包或字体模型下载站点不可达的问题。请先核对首个失败地址和代理配置，见[网络问题](./network.md)。
