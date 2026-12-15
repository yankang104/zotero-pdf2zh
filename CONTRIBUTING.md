# 开发者指南

面向贡献者与维护者的仓库结构、开发环境与发布流程说明。使用类问题请看
[README](README.md) 与[安装指南](docs/zh/guide/installation.md)。

## 仓库结构

| 位置 | 用途 |
| --- | --- |
| `plugin/` | Zotero 插件源码与插件测试 |
| `server/` | Python Server、引擎配置与运行时工具 |
| `server/tests/` | Server 单元测试（`python -m unittest discover -s server/tests`） |
| `tools/` | 维护者打包、发布和文档部署脚本（含 `tools/tests/`） |
| `docs/` | 文档站源文件（VitePress，中英双语） |
| `images/`、`i18n/` | README 图片与多语言版本 |
| `docker/`、`docker2/` | 两套 Docker 部署（含 `update.sh` / `update.ps1` 更新脚本） |
| `dist/` | 本地构建产物，Git 忽略该目录 |

旧自动化脚本保存在
[automation 归档分支](https://github.com/guaguastandup/zotero-pdf2zh/tree/archive/automation/automation)；
旧版插件与 Server 保存在
[2.4.3 归档分支](https://github.com/guaguastandup/zotero-pdf2zh/tree/archive/v2.4.3/2.4.3%20version)。

## 开发环境

### Server（Python 3.12）

```bash
cd server
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python server.py --check_update False               # 默认 127.0.0.1:8891
```

桌面启动器传递 `--prepare-next`，启动时自动准备默认引擎和资源。直接运行 `server.py` 时默认按需准备，也可运行 `python update_packages.py --engine all` 维护环境。

### 插件（Node.js 22）

```bash
cd plugin
npm ci
npm run lint:check # prettier + eslint
npm test           # node --test
npm run build      # tsc --noEmit + 打包 XPI 到 build/
npm start          # 开发模式: 热重载 + 独立 Zotero 实例(见 plugin/.env)
```

推送前三件套必须全绿：`lint:check` + `npm test` + `npm run build`
（`tsc --noEmit` 是唯一能抓类型错误的环节）。

### 测试

```bash
python -m pytest -q server/tests  # 需安装 pytest、配套引擎，并设置 PYTHONPATH=server
python -m unittest discover -s tools/tests -p 'test_*.py'
cd plugin && npm test
```

## 维护与发布

- `python tools/release.py` 只做本地源码扫描和基础打包，要求已安装 gitleaks，且暂存区为空。
- 配套引擎先分别发布到 YK 的两个引擎仓库。Windows wheel 构建与校验见[依赖基线](server/doc/dependency-baseline.md)。
- `python tools/package_server.py --output dist/server.zip` 生成轻量服务包和本地校验清单。正式版只上传 `server.zip` 与 `zotero-pdf-2-zh.xpi`，更新清单存放在单独的 `yk-updates` 预发布。Docker 部署从对应源码标签构建。
- 在 `docs` 下执行 `npm ci` 和 `npm run docs:build` 验证中英文文档。
- 版本标签触发 `.github/workflows/release.yml`，先校验安装包，再发布并更新 Zotero 清单。操作顺序和通道说明见[开发与发布](docs/fork-development.md)。

## 分支惯例

- 功能/修复分支：`fix/...`、`feat/...`，走 PR 合入 main；
- `wip/...`：未完成工作的备份分支，**不参与发版**；
- `archive/...`：历史产物归档（automation、旧版本）；
- `dependabot/...`：依赖升级自动分支。

## 贡献约定

- 提交信息用 `fix:` / `feat:` / `docs:` / `chore:` 前缀，中文描述可；
- 改错误处理时保持"原始错误绝不能被藏"的原则：拦截/翻译层只附加提示，
  原文必须保留；
- 改引擎旗标（`table_runner` 策略类）时同步检查
  `table_runtime.prepare_table_runtime_command` 的旗标清单，避免旗标裸漏
  进引擎 CLI；
- 效果档位/参数名等跨端字段，改动时 grep 插件与 server 两端全部出现点
  （编辑器 XHTML、wenyiConfig、config_map、settings 校验、ftl 文案）。
