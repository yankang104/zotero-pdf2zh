"""Install BabelDOC policies in both CLI and spawned workers.

No global patch leaks between PDF jobs; fork children undo inherited hooks and
spawn children install their own set. Order matters when both policies are on.
"""

from functools import partial

from utils.table_runtime import (
    install_table_policy,
    table_policy_supported,
    warn_native_table_fallback,
)
from utils.table_mode import parse_table_mode
from utils.math_compat import install_math_policy
from utils.deepseek_flash_patch import install_deepseek_flash_patch
from utils.reference_layout import (
    install_reference_layout_policy,
    reference_layout_supported,
)

_native_worker = None
_parent_restore = None


def _install_policies(mode, reference_layout, flash_patch=False, math_compat=False):
    restores = []
    try:
        if math_compat:
            restores.append(install_math_policy())
        # This must run in the child too: DeepSeekSettings.transform() executes
        # in create_babeldoc_config() inside pdf2zh_next's translation worker.
        if flash_patch:
            restores.append(install_deepseek_flash_patch())
        if reference_layout:
            restores.append(install_reference_layout_policy())
        if mode:
            restores.append(install_table_policy(mode))
    except Exception:
        for restore in reversed(restores):
            restore()
        raise

    def restore():
        for callback in reversed(restores):
            callback()

    return restore


def _run_table_worker(
    mode, *args, reference_layout=False, flash_patch=False, math_compat=False, **kwargs
):
    from pdf2zh_next import high_level

    native = _native_worker or high_level._translate_wrapper
    if _parent_restore is not None:
        _parent_restore()
    restore = _install_policies(mode, reference_layout, flash_patch, math_compat)
    try:
        return native(*args, **kwargs)
    finally:
        restore()


def install_table_process_policy(mode, flash_patch=False, math_compat=False):
    parse_table_mode(mode)
    if mode and not table_policy_supported():
        warn_native_table_fallback()
        mode = None
    reference_layout = reference_layout_supported()
    if not mode and not reference_layout and not flash_patch and not math_compat:
        return lambda: None

    from pdf2zh_next import high_level

    global _native_worker, _parent_restore
    if _native_worker is not None:
        raise RuntimeError("BabelDOC process policy is already installed")
    restore_policy = _install_policies(mode, reference_layout, flash_patch, math_compat)
    native = high_level._translate_wrapper
    _native_worker, _parent_restore = native, restore_policy
    high_level._translate_wrapper = partial(
        _run_table_worker, mode,
        reference_layout=reference_layout, flash_patch=flash_patch, math_compat=math_compat,
    )

    def restore():
        global _native_worker, _parent_restore
        high_level._translate_wrapper = native
        _native_worker = _parent_restore = None
        restore_policy()

    return restore
