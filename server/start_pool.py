"""Interactive launch for the paired, local development checkout."""

import argparse
import json
import os
import runpy
import sys
from pathlib import Path

from utils.account_pool import AccountPools, take_pool_keys
from utils.execute import pool_runtime_available
from utils.port_discovery import is_port_available
from utils.server_prefs import clamp_max_concurrent_jobs, load_server_prefs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=18891)
    parser.add_argument('--jobs', type=int, choices=range(1, 9), help='本次启动的论文并行数，默认沿用控制台设置或 2')
    parser.add_argument('--check-only', action='store_true')
    args = parser.parse_args()
    folder = Path(__file__).resolve().parent / 'config'
    source = folder / 'account_pools.json'
    if not source.is_file():
        parser.error('请先复制并编辑 config/account_pools.json.example，另存为 account_pools.json。')
    if not 1 <= args.port <= 65535 or not is_port_available('127.0.0.1', args.port):
        parser.error('指定端口不可用，请为开发服务选择空闲端口。')
    try:
        jobs = args.jobs if args.jobs is not None else clamp_max_concurrent_jobs(
            load_server_prefs(folder).get('max_concurrent_jobs', 2)
        )
    except (OSError, ValueError):
        parser.error('请检查 config/server_prefs.json 中的并行任务数，或指定 --jobs 1 至 8。')
    # Check the paired runtime before prompting for secrets. Probes cannot inherit pool keys.
    saved = {k: os.environ.pop(k) for k in tuple(os.environ) if k.upper().startswith('ZOTERO_POOL_KEY_')}
    if not pool_runtime_available(args):
        parser.error('请检查 Next、BabelDOC 源码目录和开发环境。')
    try:
        raw = json.loads(source.read_text(encoding='utf-8-sig'))
        names = [item['apiKeyEnv'] for item in raw['accounts'].values()]
        if not all(isinstance(name, str) and name.startswith('ZOTERO_POOL_KEY_') for name in names):
            raise ValueError
        for i, name in enumerate(names):
            os.environ[name] = f'local-config-validation-{i}'
        pools = AccountPools.load(folder)
        if any(a.endpoint.hostname == 'api.example.com' for a in pools.accounts.values()) or any(
            pool['model'] == 'replace-with-authorized-model' for pool, _ in pools.pools.values()
        ):
            parser.error('请先将示例地址和模型替换为已授权的服务。')
    except (OSError, KeyError, ValueError, TypeError, AttributeError):
        parser.error('请检查 config/account_pools.json 的配置、资料库编号和额度。')
    finally:
        for name in tuple(os.environ):
            if name.upper().startswith('ZOTERO_POOL_KEY_'):
                del os.environ[name]
    print(f'POOL_CONFIG_OK  http://127.0.0.1:{args.port}  jobs={jobs}  layout={pools.layout_concurrency}', flush=True)
    if args.check_only:
        return
    resolve = take_pool_keys(saved)
    resolved = {name: resolve(name) for name in names}
    if not all(resolved.values()):
        parser.error('无法安全读取密钥，请在支持隐藏输入的终端重试或预设密钥变量。')
    try:
        AccountPools.load(folder, key_resolver=resolved.get)
    except ValueError as error:
        parser.error(str(error))
    os.environ.update(resolved)
    sys.argv = ['server.py', '--host', '127.0.0.1', '--port', str(args.port), '--max-concurrent-jobs', str(jobs),
                '--enable_venv', 'False', '--update-mode', 'off']
    # Keep the normal CLI startup and handle credentials in this process only.
    runpy.run_path(str(folder.parent / 'server.py'), run_name='__main__')


if __name__ == '__main__':
    main()
