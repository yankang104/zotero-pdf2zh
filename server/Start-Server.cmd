@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0" || goto :folder_error
if not exist "server.py" goto :missing_files
if not exist "requirements.txt" goto :missing_files

set "PYTHONUTF8=1"
rem Keep global Python/Conda import paths out of the uv-managed runtime.
set "PYTHONHOME="
set "PYTHONPATH="
set "PYTHONNOUSERSITE=1"
set "PATH=%CD%\.launcher-tools;%PATH%;%USERPROFILE%\.local\bin"
set "launcher_uv="
rem Search PATH only. The extracted folder may contain unrelated executables.
for %%I in (uv.exe) do set "launcher_uv=%%~$PATH:I"
if defined launcher_uv goto :start
echo 首次启动，正在下载启动工具。请保持网络连接。 Downloading uv for first use.
set "uv_url=https://files.pythonhosted.org/packages/59/e9/646732e4df8bf1bae092fc6ec6ba7342e761765e21be7abc9407d55d7212/uv-0.13.13-py3-none-win_amd64.whl"
set "uv_sha256=1ea07f3b99c765389a9373b132d221da89fe592571a10c561a7f0571c5a2292f"
set "uv_entry=uv-0.13.13.data/scripts/uv.exe"
call :download_uv
if not errorlevel 1 goto :uv_ready
echo 正在尝试备用下载地址。 Trying the uv mirror.
set "uv_sha256=b656d0fee47bfac6d2656743c74131b248aaadcfa7359fa0b0c05b07d8ed576a"
set "uv_entry=uv.exe"
set "uv_url=https://uv.agentsmirror.com/github/astral-sh/uv/releases/download/0.13.13/uv-x86_64-pc-windows-msvc.zip"
call :download_uv
if not errorlevel 1 goto :uv_ready
set "uv_url=https://github.com/astral-sh/uv/releases/download/0.13.13/uv-x86_64-pc-windows-msvc.zip"
call :download_uv
if errorlevel 1 goto :install_error
:uv_ready
set "launcher_uv=%CD%\.launcher-tools\uv.exe"
if not exist "%launcher_uv%" goto :install_error
goto :start

:download_uv
rem Only extract the SHA-256 verified release binary. No downloaded scripts or PATH changes outside this window.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command ^
  "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12;" ^
  "$dir=[IO.Directory]::CreateDirectory((Join-Path $PWD '.launcher-tools')); $tmp=Join-Path $dir.FullName ([Guid]::NewGuid().ToString('N')); $zip=$tmp+'.zip';" ^
  "try { Invoke-WebRequest -UseBasicParsing -Uri $env:uv_url -OutFile $zip -TimeoutSec 60; if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $env:uv_sha256) { throw 'uv checksum mismatch' };" ^
  "Add-Type -AssemblyName System.IO.Compression.FileSystem; $archive=[IO.Compression.ZipFile]::OpenRead($zip); try { [IO.Compression.ZipFileExtensions]::ExtractToFile($archive.GetEntry($env:uv_entry),$tmp) } finally { $archive.Dispose() };" ^
  "[IO.File]::Move($tmp,(Join-Path $dir.FullName 'uv.exe')) } finally { [IO.File]::Delete($zip); [IO.File]::Delete($tmp) }"
exit /b %errorlevel%

:start
echo 正在准备 Python 3.12 和 Server 依赖。翻译时请保持此终端打开。 Preparing Python 3.12 and dependencies. Keep this window open.
if not defined UV_HTTP_TIMEOUT set "UV_HTTP_TIMEOUT=30"
if not defined UV_HTTP_RETRIES set "UV_HTTP_RETRIES=1"
set "launcher_python=3.12"
call :find_python
call :prepare
if "%errorlevel%"=="0" goto :run_server
rem Managed Python can be complete even when Windows refuses uv's minor-version junction.
if not "%launcher_python%"=="3.12" goto :retry_index
call :find_python
if "%launcher_python%"=="3.12" goto :retry_index
echo 已找到下载的 Python，正在继续。 Continuing with the installed Python.
call :prepare
if "%errorlevel%"=="0" goto :run_server
:retry_index
set "UV_DEFAULT_INDEX=https://pypi.tuna.tsinghua.edu.cn/simple"
echo 环境准备失败，自动尝试清华 PyPI 镜像。 Retrying with the Tsinghua PyPI mirror.
call :prepare
if "%errorlevel%"=="0" goto :run_server
set "UV_DEFAULT_INDEX=https://mirrors.ustc.edu.cn/pypi/simple"
echo 环境准备失败，自动尝试中科大 PyPI 镜像。 Retrying with the USTC PyPI mirror.
call :prepare
if "%errorlevel%"=="0" goto :run_server
set "UV_DEFAULT_INDEX=https://pypi.org/simple"
echo 环境准备失败，自动尝试官方 PyPI 源。 Retrying with PyPI.
call :prepare
if "%errorlevel%"=="0" goto :run_server
echo 自动换源后仍无法准备环境。请查看上方错误：Python 下载、代理或目录权限问题不能通过更换 PyPI 源解决。 Setup failed. Check the Python download, proxy and folder permissions.
set "result=1"
goto :finish

:find_python
set "managed_dir=%UV_PYTHON_INSTALL_DIR%"
if not defined managed_dir set "managed_dir=%APPDATA%\uv\python"
for /d %%D in ("%managed_dir%\cpython-3.12.*-windows-x86_64-none") do if exist "%%~fD\python.exe" set "launcher_python=%%~fD\python.exe"
exit /b 0

:prepare
"%launcher_uv%" run --isolated --no-project --python "%launcher_python%" --with-requirements requirements.txt python -E -s -X utf8 -c "import flask, toml, pypdf, pymupdf, packaging; import sys; print('Server Python: ' + sys.executable)"
exit /b %errorlevel%

:run_server
"%launcher_uv%" run --offline --isolated --no-project --python "%launcher_python%" --with-requirements requirements.txt python -E -s -X utf8 -u server.py --reuse-running --update-mode=off --env_tool=uv --prepare-next %*
set "result=%errorlevel%"
:finish
popd
pause
exit /b %result%

:missing_files
popd
:folder_error
echo 请先完整解压 server.zip，启动文件应与 server.py、requirements.txt 位于同一个文件夹。 Extract all of server.zip. Keep the launcher beside server.py and requirements.txt.
pause
exit /b 1

:install_error
echo 启动工具下载失败。请检查网络和文件夹写入权限，再双击重试。 Check network access and folder permissions, then retry.
popd
pause
exit /b 1
