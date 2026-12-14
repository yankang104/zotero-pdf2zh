@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0" || goto :folder_error
if not exist "server.py" goto :folder_error
if not exist "requirements.txt" goto :folder_error

set "PYTHONUTF8=1"
rem Keep global Python/Conda import paths out of the uv-managed runtime.
set "PYTHONHOME="
set "PYTHONPATH="
set "PYTHONNOUSERSITE=1"
set "PATH=%PATH%;%USERPROFILE%\.local\bin"
where uv.exe >nul 2>nul
if errorlevel 1 goto :uv_missing

:start
echo 正在准备 Python 3.12 和 Server 依赖。翻译时请保持此终端打开。
if not defined UV_HTTP_TIMEOUT set "UV_HTTP_TIMEOUT=30"
if not defined UV_HTTP_RETRIES set "UV_HTTP_RETRIES=1"
call :prepare
if not errorlevel 1 goto :run_server
set "UV_DEFAULT_INDEX=https://pypi.tuna.tsinghua.edu.cn/simple"
echo 环境准备失败，自动尝试清华 PyPI 镜像。
call :prepare
if not errorlevel 1 goto :run_server
set "UV_DEFAULT_INDEX=https://mirrors.ustc.edu.cn/pypi/simple"
echo 环境准备失败，自动尝试中科大 PyPI 镜像。
call :prepare
if not errorlevel 1 goto :run_server
set "UV_DEFAULT_INDEX=https://pypi.org/simple"
echo 环境准备失败，自动尝试官方 PyPI 源。
call :prepare
if not errorlevel 1 goto :run_server
echo 自动换源后仍无法准备环境。请查看上方错误：Python 下载、代理或目录权限问题不能通过更换 PyPI 源解决。
set "result=1"
goto :finish

:prepare
uv.exe run --no-python-downloads --no-project --python 3.12 --with-requirements requirements.txt python -E -s -X utf8 -c "import flask, toml, pypdf, pymupdf, packaging; import sys; print('Server Python: ' + sys.executable)"
exit /b %errorlevel%

:run_server
uv.exe run --offline --no-python-downloads --no-project --python 3.12 --with-requirements requirements.txt python -E -s -X utf8 server.py --reuse-running --update-mode=notify %*
set "result=%errorlevel%"
:finish
popd
pause
exit /b %result%

:folder_error
echo 请先完整解压 server.zip，启动文件应与 server.py、requirements.txt 位于同一个文件夹。
pause
exit /b 1

:uv_missing
echo 未找到 uv。请先手动安装 Python 3.12 和 uv，并重新打开终端后再启动。
echo 安装说明：https://docs.astral.sh/uv/getting-started/installation/
popd
pause
exit /b 1
