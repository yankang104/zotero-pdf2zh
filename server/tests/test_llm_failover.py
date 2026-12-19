import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
import toml

from utils import environment_lifecycle, execute, next_engine
from utils.config import Config
from utils.task_manager import TaskManager


def provider(name, protocol="openai-compatible"):
    return {
        "service": name,
        "apiType": protocol,
        "configMode": "replace",
        "model": "model-" + name,
        "apiUrl": "https://private.invalid/" + name,
        "apiKey": "test-key-" + name,
        "extraData": {},
    }


def job(**overrides):
    return Config(
        dict(
            {
                "engine": "pdf2zh_next",
                "next_service": "A",
                "llm_api": provider("A"),
                "llm_failover": True,
                "llm_fallbacks": [provider("B", "anthropic-messages")],
            },
            **overrides,
        )
    )


def test_scoped_providers_and_native_protocol_do_not_merge(tmp_path, caplog):
    source = tmp_path / "config.toml"
    source.write_text('[openaicompatible_detail]\nopenai_compatible_api_key="stale"\n')
    config = job()
    with config.runtime_config_file(source) as runtime:
        path = Path(runtime).with_name("providers.json")
        assert path.exists()
        pool = json.loads(path.read_text())
        assert [x["detail"]["openai_compatible_api_key"] for x in pool] == [
            "test-key-A",
            "test-key-B",
        ]
        assert (
            pool[1]["detail"]["openai_compatible_api_protocol"] == "anthropic-messages"
        )
        assert "test-key-B" not in Path(runtime).read_text()
        command, _ = next_engine._command(
            "paper.pdf",
            config,
            SimpleNamespace(need_mono=True, need_dual=False, dual_mode="LR"),
            tmp_path,
            runtime,
            None,
            False,
        )
        assert command[command.index("--llm-failover-file") + 1] == str(path)
        assert "test-key-" not in str(command) + caplog.text
        assert "private.invalid" not in str(command) + caplog.text
    assert not path.exists() and "stale" in source.read_text()


@pytest.mark.parametrize(
    "bad",
    [
        {"apiKey": ""},
        {"apiUrl": "file:///test"},
        {"configMode": "merge"},
        {"model": ""},
        {"service": "A"},
        {"apiType": None, "service": "bing"},
    ],
)
def test_reject_unsafe_candidates(bad):
    with pytest.raises(ValueError):
        job(llm_fallbacks=[dict(provider("B"), **bad)])


def test_off_never_passes_backups(tmp_path):
    source = tmp_path / "config.toml"
    source.write_text('[basic]\nllm_failover_file="stale"\n')
    with job(llm_failover=False).runtime_config_file(source) as runtime:
        assert "llm_failover_file" not in toml.load(runtime)["basic"]
        assert not Path(runtime).with_name("providers.json").exists()


def test_rpm_is_scoped_to_each_provider(tmp_path):
    source = tmp_path / "config.toml"
    source.write_text("[translation]\nrpm = 999\n")
    config = job(
        llm_api=dict(provider("A"), rpm=12),
        llm_fallbacks=[provider("B"), dict(provider("C", "anthropic-messages"), rpm=6)],
    )
    with config.runtime_config_file(source) as runtime:
        pool = json.loads(Path(runtime).with_name("providers.json").read_text())
        assert [entry.get("rpm") for entry in pool] == [12, None, 6]
        assert "rpm" not in pool[1]
        assert all("rpm" not in entry["detail"] for entry in pool)
        assert toml.load(runtime)["translation"]["rpm"] == 0


@pytest.mark.parametrize("invalid", [None, True, False, -1, 0, 1.5, "3", ""])
def test_rpm_requires_positive_json_integer(invalid):
    with pytest.raises(ValueError, match="RPM"):
        job(llm_failover=False, llm_api=dict(provider("A"), rpm=invalid))
    with pytest.raises(ValueError, match="RPM"):
        job(llm_fallbacks=[dict(provider("B"), rpm=invalid)])


@pytest.mark.parametrize("service", ["azure-openai", "silicon", "ollama", "xinference"])
def test_rpm_rejects_unmetered_adapters_only_when_configured(service):
    candidate = dict(provider(service), apiType=None)
    job(llm_fallbacks=[candidate])
    with pytest.raises(ValueError, match="RPM"):
        job(llm_fallbacks=[dict(candidate, rpm=12)])
    with pytest.raises(ValueError, match="RPM"):
        job(llm_failover=False, next_service=service, llm_api=dict(candidate, rpm=12))


@pytest.mark.parametrize("mode", ["old", "standalone", "delegated", "backup-only"])
def test_rpm_requires_support_before_launch(tmp_path, monkeypatch, mode):
    source = tmp_path / "config.toml"
    source.write_text("[translation]\n")
    options = SimpleNamespace(
        enable_venv=False, enable_winexe=mode == "standalone", winexe_path=sys.executable
    )
    config = (
        job(llm_fallbacks=[dict(provider("B"), rpm=5)])
        if mode == "backup-only"
        else job(llm_failover=False, llm_api=dict(provider("A"), rpm=7))
    )
    monkeypatch.setenv("ZOTERO_PDF2ZH_DELEGATED_NEXT", "1" if mode == "delegated" else "0")
    monkeypatch.setattr(
        environment_lifecycle, "_probe_next_runtime",
        lambda *args, **kwargs: SimpleNamespace(failover=True, rpm=False),
    )

    def unexpected_launch(*args):
        pytest.fail("unmetered worker launched")

    monkeypatch.setattr(execute, "_execute_with_pipes", unexpected_launch)
    monkeypatch.setattr(execute, "_execute_with_pty", unexpected_launch)
    monkeypatch.setattr(next_engine, "_run_standalone", unexpected_launch)
    with pytest.raises(ValueError, match="RPM"):
        next_engine.run_next(
            "paper.pdf", config, SimpleNamespace(need_mono=True, need_dual=False, dual_mode="LR"),
            None, args=options, manager=None, job_output=tmp_path, config_file=source, report=False,
            runner=execute.execute_with_progress,
        )


def test_rpm_cannot_be_overridden_by_child_environment():
    env = {"PDF2ZH_RPM": "999", "pdf2zh-rpm": "222", "OTHER_RPM": "1"}
    execute.scope_next_environment(env)
    assert env == {"OTHER_RPM": "1"}


def test_status_and_task_store_are_redacted(tmp_path):
    from utils.failover import read_status

    path = tmp_path / "failover-status.json"
    data = {
        "current": 1,
        "round": 2,
        "state": "exhausted",
        "apiKey": "sensitive",
        "history": [{"from": 0, "to": 1, "reason": "502", "url": "sensitive"}],
        "providers": [
            {
                "service": "sensitive",
                "requests": 1,
                "failures": 1,
                "tokens": 7,
                "reason": "502",
            },
            {"requests": 1, "failures": 1, "tokens": 0, "reason": "quota"},
        ],
    }
    path.write_text(json.dumps(data))
    safe = read_status(path, ["A", "B"])
    assert safe["current"] == "B" and safe["switches"] == 1
    assert safe["history"] == [{"from": "A", "to": "B", "reason": "502"}]
    assert "sensitive" not in str(safe)
    store = TaskManager()
    store.use_database(tmp_path / "tasks.sqlite")
    store.add_task("t", {"failover": safe})
    store.complete_task("t", "failed", result={"errorCode": "LLM_FAILOVER_EXHAUSTED"})
    assert store.get_history()[0]["failover"] == safe
    restarted = TaskManager()
    restarted.use_database(tmp_path / "tasks.sqlite")
    old = restarted.get_task_record("t")
    assert old["result"]["failover"] == safe
    assert "502" in old["error"] and "额度不足" in old["error"]
    data["providers"][0]["reason"] = "sensitive"
    path.write_text(json.dumps(data))
    assert read_status(path, ["A", "B"]) is None


def test_capability_requires_paired_runtime():
    with patch.object(
        environment_lifecycle,
        "_probe_next_runtime",
        return_value=SimpleNamespace(failover=False),
    ):
        assert not environment_lifecycle.supports_llm_failover(
            [sys.executable], os.environ
        )


def test_deepseek_backup_uses_compatible_runtime_policy(tmp_path):
    from utils.deepseek_thinking import FLASH_PATCH_FLAG

    backup = dict(provider("deepseek"), apiType=None, model="deepseek-flash")
    for candidate, expected in [(backup, True), (provider("B"), False)]:
        config = job(llm_fallbacks=[candidate])
        cmd, _ = next_engine._command(
            "paper.pdf",
            config,
            SimpleNamespace(need_mono=True, need_dual=False, dual_mode="LR"),
            tmp_path,
            str(tmp_path / "job.toml"),
            None,
            False,
        )
        assert (FLASH_PATCH_FLAG in cmd) is expected
        if expected:
            assert (
                config.failover_pool[1]["detail"]["deepseek_thinking_mode"]
                == "disabled"
            )


@pytest.mark.parametrize("state", ["active", "waiting", "exhausted", "missing"])
def test_watcher_blocks_delivery_unless_finished_with_an_active_provider(
    tmp_path, state
):
    from contextlib import nullcontext

    from utils.failover import watch_failover

    manager = TaskManager()
    manager.add_task("job", {"state": "running"})
    manager.start_task("job")
    expected = nullcontext() if state == "active" else pytest.raises(RuntimeError)
    with (
        patch("utils.task_manager.task_manager", manager),
        expected,
        watch_failover("job", ["A", "B"], tmp_path / "config.toml"),
    ):
        if state != "missing":
            (tmp_path / "failover-status.json").write_text(
                json.dumps(
                    {
                        "current": 0,
                        "state": state,
                        "round": 1,
                        "history": [],
                        "providers": [
                            {"requests": 0, "failures": 0, "tokens": 0, "reason": ""}
                        ]
                        * 2,
                    }
                )
            )
    if state != "missing":
        assert manager.get_task("job")["failover"]["state"] == state
