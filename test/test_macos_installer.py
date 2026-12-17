import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

from kiro_crew.subprocess_utf8 import UTF8_TEXT

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.skipif(not shutil.which("bash"), reason="Bash required")
@pytest.mark.parametrize(
    "system,expected", [("darwin", "/source[workflow-github]"), ("linux", "/source")]
)
def test_desktop_install_target(system: str, expected: str) -> None:
    script = (ROOT / "packaging/build-desktop.sh").read_text(encoding="utf-8")
    setup = script.split("build_backend() {", 1)[1].split("# Each voice provider", 1)[0]
    commands = setup[setup.index("  local install_target=") :]
    probe = 'ROOT=/source; out=/dest; OS=$1; env() { printf "%s" "${!#}"; }\n'
    probe += "install_target_probe() {\n" + commands + "\n}\ninstall_target_probe"
    result = subprocess.run(
        ["bash", "-eu", "-c", probe, "test", system],
        **UTF8_TEXT,
        capture_output=True,
        check=True,
    )
    assert result.stdout == expected


def test_macos_installer_is_manual_and_read_only() -> None:
    workflow = yaml.safe_load(
        (ROOT / ".github/workflows/macos-installer.yml").read_text(encoding="utf-8")
    )
    assert set(workflow[True]) == {"workflow_dispatch"}
    assert workflow["permissions"] == {"contents": "read"}
    steps = workflow["jobs"]["installer"]["steps"]
    build = next(step for step in steps if step.get("run") == "bash packaging/build-desktop.sh")
    assert build["env"]["TARGET_ARCH"] == "arm64"
    assert build["env"]["UNIVERSAL"] == "0"
    assert steps[-1]["uses"].startswith("actions/upload-artifact@")
    assert steps[-1]["with"]["if-no-files-found"] == "error"
