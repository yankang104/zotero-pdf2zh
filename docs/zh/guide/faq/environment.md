# 环境配置问题

关于 DLL 错误、路径配置、Python 版本等问题。

---

## Windows 提示 DLL 初始化失败

先查看终端中第一条加载失败的模块名。确认使用 Windows x64、Python 3.12 和同一版本 Server 自带的 `wheels`，再用新目录启动，排除旧环境干扰。若错误指向 Visual C++ 运行库，可从 Microsoft 获取 [x64 运行库](https://aka.ms/vs/17/release/vc_redist.x64.exe)。

若仍有问题，请记录 Python 路径、引擎版本和脱敏后的报错，在 [YK Issues](https://github.com/yankang104/zotero-pdf2zh/issues) 反馈。macOS 和 Linux 的准备步骤见[安装指南](../installation.md)。

## Python 版本不兼容

### 问题描述

提示 Python 版本不兼容或某些功能无法正常工作。

### 原因

项目的测试基线使用 Python 3.12，使用其他版本可能导致兼容性问题。

### 解决方案

1. **检查当前 Python 版本**
   ```shell
   python --version
   # 或
   python3 --version
   ```

2. **安装 Python 3.12**
   - 前往 [Python 官网](https://www.python.org/downloads/)
   - 下载并安装 Python 3.12 版本

3. **macOS 旧版本系统**
   - 先检查所装 Python 3.12 和依赖是否支持当前 macOS 版本
   - 在创建虚拟环境时指定 Python 版本

4. **使用虚拟环境指定版本**
   ```shell
   # conda
   conda create -n zotero-pdf2zh-next-venv python=3.12

   # uv
   uv venv --python 3.12
   ```

---

## 插件与 Zotero 版本不兼容

### 问题描述

插件安装后无法正常工作或 Zotero 提示不兼容。

### 原因

插件版本与 Zotero 版本不匹配。

### 解决方案

1. **确认 Zotero 版本**
   - 插件支持 Zotero 7 至 11
   - 请从 [最新 Release](https://github.com/yankang104/zotero-pdf2zh/releases/latest) 安装 XPI
   - Zotero 8 适配由 @[Aphcity](https://github.com/Aphcity) 完成

2. **下载正确的插件版本**
   - 最新版本：[最新版本](https://github.com/yankang104/zotero-pdf2zh/releases/latest/download/zotero-pdf-2-zh.xpi)
   - 旧版本 v2.4.3 / v3.0.x 可能存在兼容性问题

3. **在 Zotero 中检查更新**
   - 打开「工具 → 插件」
   - 点击"检查更新"按钮

---

## 路径包含中文或特殊字符

### 问题描述

安装或运行时出现与路径相关的错误。

### 原因

项目路径包含中文、空格或特殊字符，可能导致 Python 或其他工具无法正确识别路径。

### 解决方案

1. **避免使用中文路径**
   - 建议将项目放在纯英文路径下
   - 例如：`C:\Users\Username\zotero-pdf2zh` 而不是 `C:\Users\用户名\我的文件\zotero-pdf2zh`

2. **避免使用空格**
   - 路径中尽量不要包含空格
   - 如果必须包含空格，请用引号包裹路径

3. **重新创建项目**
   ```shell
   # 在英文路径下重新创建
   cd C:\Users\Username\
   mkdir zotero-pdf2zh && cd zotero-pdf2zh
   # 然后按照安装指南继续
   ```

---

## 权限问题

### 问题描述

安装或运行时提示权限不足（Permission denied）。

### 原因

1. 安装目录、缓存目录或输出目录对运行 Server 的账号只读
2. 文件或文件夹权限设置不当
3. macOS/Linux 需要执行权限

### 解决方案

### Windows

1. 根据报错路径确认是 Server 目录、翻译输出还是用户缓存。用日常运行 Server 的账号检查该目录的写权限和所在盘的可用空间。
2. 受保护目录无法写入时，选择当前用户可写的固定文件夹。迁移已有安装前保留配置和译文，并核对启动图标的目标、工作目录。仅在组织管理的目录确需授权时联系管理员。

### macOS/Linux

1. **添加执行权限**
   ```shell
   chmod +x install-with-uv.sh
   chmod +x install-with-conda.sh
   ```

2. **使用 sudo（如果必要）**
   ```shell
   sudo pip install -r requirements.txt
   ```

::: warning 警告
使用 sudo 需要谨慎，建议先尝试不使用 sudo 的方式。
:::

---

## 镜像源配置问题

### 问题描述

使用国内镜像源时安装失败或速度很慢。

### 原因

1. 镜像源地址配置错误
2. 镜像源暂时不可用
3. 网络连接问题

### 解决方案

1. **使用默认镜像**
   - 项目默认使用中科大镜像源
   - 如果有问题，可以尝试关闭镜像：
     ```shell
     python server.py --enable_mirror=False
     ```

2. **切换镜像源**
   ```shell
   # 使用清华镜像
   python server.py --mirror_source="https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple/"

   # 使用阿里云镜像
   python server.py --mirror_source="https://mirrors.aliyun.com/pypi/simple/"
   ```

3. **使用预热脚本时的镜像选项**
   ```shell
   # 不使用镜像
   ./install-with-uv.sh --no-mirror
   ```
