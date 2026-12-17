"""Run the installed pdf2zh_next engine with optional runtime policies."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def main():
    from importlib.metadata import distribution

    from utils.deepseek_thinking import EFFORT_PATCH_FLAG, FLASH_PATCH_FLAG
    from utils.math_compat import FLAG as MATH_FLAG
    from utils.table_mode import parse_table_mode
    from utils.table_process import install_table_process_policy
    from utils.table_runtime import (
        table_policy_supported,
        warn_native_table_fallback,
    )

    mode = sys.argv.pop(1)
    mode = None if mode == "none" else parse_table_mode(mode)
    flash_patch = len(sys.argv) > 1 and sys.argv[1] == FLASH_PATCH_FLAG
    if flash_patch:
        sys.argv.pop(1)
    # 校验绕过补丁与 flash 补丁走同一个安装器(后者已含 validate_settings 包裹)
    effort_patch = len(sys.argv) > 1 and sys.argv[1] == EFFORT_PATCH_FLAG
    if effort_patch:
        sys.argv.pop(1)
    math_compat = len(sys.argv) > 1 and sys.argv[1] == MATH_FLAG
    if math_compat:
        sys.argv.pop(1)
    if mode and not table_policy_supported():
        warn_native_table_fallback()
        # This runner owns the final selection in the job's private TOML.
        import tomlkit
        path = Path(sys.argv[sys.argv.index("--config-file") + 1])
        settings = tomlkit.parse(path.read_text(encoding="utf-8"))
        settings["pdf"]["translate_table_text"] = True
        path.write_text(tomlkit.dumps(settings), encoding="utf-8")
        mode = None
    # The parent handles debug/in-process translation. The composed process
    # policy reinstalls hooks in fork/spawn child workers.
    restore = install_table_process_policy(
        mode, flash_patch=flash_patch or effort_patch,
        math_compat=math_compat
    )
    try:
        entry = next(
            entry
            for entry in distribution("pdf2zh-next").entry_points
            if entry.group == "console_scripts" and entry.name == "pdf2zh_next"
        )
        sys.argv[0] = "pdf2zh_next"
        return entry.load()()
    finally:
        restore()


def standby():
    import json
    import os

    from babeldoc.const import TIKTOKEN_CACHE_FOLDER
    from pdf2zh_next import main as _engine  # noqa: F401 - preload CLI, without user settings
    from pdf2zh_next import prepared_worker

    prepared_worker.prepare()
    try:
        print('NEXT_STANDBY_READY', flush=True)
        line = sys.stdin.buffer.readline()
        if not line.endswith(b'\n'):
            return 0
        args, env = json.loads(line)
        os.environ.clear()
        os.environ.update(env)
        os.environ['TIKTOKEN_CACHE_DIR'] = str(TIKTOKEN_CACHE_FOLDER)
        sys.argv[1:] = args
        return main()
    finally:
        prepared_worker.close()


if __name__ == "__main__":
    sys.exit(standby() if sys.argv[1:] == ['--standby'] else main())
