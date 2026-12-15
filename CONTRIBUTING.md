# 开发者指南

面向贡献者与维护者的仓库结构、开发环境与发布流程说明。使用类问题请看
[README](README.md) 与[安装指南](docs/zh/guide/installation.md)。

## 仓库结构

| 位置 | 用途 |
| --- | --- |
| `.git/` | 本地 Git 历史、分支、暂存区和工作树信息。删除会破坏版本管理。 |
| `.github/` | `workflows/` 运行测试、构建和发布，`ISSUE_TEMPLATE/` 提供反馈模板。另有依赖更新配置。 |
| `plugin/` | Zotero 插件。`src/` 处理菜单和翻译任务，`addon/` 存放界面、图标及语言文件，`typings/` 声明类型，`tests/` 存放测试。 |
| `server/` | Python 翻译服务。`utils/` 处理队列、引擎和译文，`warmup/` 准备运行环境，`doc/` 记录技术细节，`tests/` 存放测试和样例。 |
| `server/config/`、`server/translated/` | 前者包含配置模板和本机设置，后者保存译文及任务状态。清理构建产物时保留这两处。 |
| `docker/` | 双服务部署，含 Compose 配置和更新脚本，构建翻译引擎时会读取 `docker2/Dockerfile`。 |
| `docker2/` | 单容器部署，提供独立的 Compose 配置和两种部署共用的引擎构建文件。 |
| `tools/` | 构建引擎安装包、打包 Server、核验发布文件和维护发布流程。`tests/` 验证这些工具。 |
| `docs/` | `zh/` 和 `en/` 存放中英文指南，`.vitepress/` 配置文档站，`public/yk/` 存放展示图，`releases/` 存放当前版本的发布说明。 |
| `i18n/` | README 的英语、日语、韩语、法语和意大利语版本。 |
| `dist/` | 本地打包和验证目录。`wheels/` 存放引擎安装包。清理前先检查本机脚本和文档是否引用样例、截图或发布文件。 |

`plugin/node_modules/` 和 `docs/node_modules/` 分别提供插件和文档的构建依赖，可在各自目录运行 `npm ci` 恢复。`plugin/build/` 保存开发版 XPI，运行 `npm run build` 可重建。`docs/.vitepress/dist/` 保存文档站静态页面，运行 `npm run docs:build` 可重建。Python 生成的 `__pycache__/` 和 `.pytest_cache/` 可随时清理。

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
