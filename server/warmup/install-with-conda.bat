@echo off
setlocal EnableExtensions
chcp 65001 >nul
set "PYTHONUTF8=1"
set "RESOLVER=%~dp0..\utils\engine_sources.py"
set "REQFILE=%TEMP%\zotero-pdf2zh-%RANDOM%-%RANDOM%.txt"
set "INDEX_OPT=--index-url https://pypi.tuna.tsinghua.edu.cn/simple"
set "RUN_WARMUP=0"
set "UPGRADE=0"

:parse
if "%~1"=="" goto main
if /I "%~1"=="--no-mirror" (set "INDEX_OPT=") else if /I "%~1"=="--warmup" (
    set "RUN_WARMUP=1"
) else if /I "%~1"=="--upgrade" (
    set "UPGRADE=1"
) else (
    echo 未知参数 %~1
    exit /b 1
)
shift
goto parse

:main
where conda >nul 2>&1 || (echo 请先安装 conda 并加入 PATH。& exit /b 1)
call :create_env zotero-pdf2zh-venv pdf2zh || goto failed
call :create_env zotero-pdf2zh-next-venv pdf2zh_next || goto failed
del /q "%REQFILE%"
echo conda 环境创建并安装完成！
exit /b 0

:failed
if exist "%REQFILE%" del /q "%REQFILE%"
exit /b 1

:create_env
set "ENV_NAME=%~1"
echo 正在创建 %ENV_NAME% 并安装依赖…
call conda create -n "%ENV_NAME%" python=3.12 -y
if errorlevel 1 exit /b 1
call conda run -n "%ENV_NAME%" python "%RESOLVER%" --manager conda --engine "%~2" > "%REQFILE%"
if errorlevel 1 exit /b 1
set "ATTEMPT=1"
:retry
call conda run -n "%ENV_NAME%" python -m pip install %INDEX_OPT% -r "%REQFILE%"
if errorlevel 1 (
    if %ATTEMPT% geq 3 (echo %ENV_NAME% 安装失败。& exit /b 1)
    echo 安装失败，3 秒后重试…
    timeout /t 3 /nobreak >nul
    set /a ATTEMPT+=1
    goto retry
)
if not "%~2"=="pdf2zh_next" exit /b 0
if "%UPGRADE%"=="1" (
    call conda run -n "%ENV_NAME%" python "%RESOLVER%" --manager conda --engines-only > "%REQFILE%"
    if errorlevel 1 exit /b 1
    call conda run -n "%ENV_NAME%" python -m pip install %INDEX_OPT% --upgrade -r "%REQFILE%"
    if errorlevel 1 exit /b 1
)
if "%RUN_WARMUP%"=="0" exit /b 0
call conda run -n "%ENV_NAME%" babeldoc --warmup
exit /b %errorlevel%
