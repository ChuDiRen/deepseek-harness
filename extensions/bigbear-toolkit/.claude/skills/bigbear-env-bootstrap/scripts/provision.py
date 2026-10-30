#!/usr/bin/env python
"""大熊工具箱环境自举：一次性把工作区 Python 环境配置到可跑链路的状态。

幂等设计：每一步先探测再执行，重复运行安全。产物约定：
- 工作区根 .venv-bigbear：唯一 Python 虚拟环境，禁止向系统/用户环境安装。
- 工作区根 .playwright-browsers：Playwright 浏览器内核目录（--playwright 时）。
- 工作区根 .curlrc：绕过 schannel 吊销检查。
- 项目根 .env：从 DSH_BIGBEAR_* 别名补齐 AGENT_AI_* 明文键（runner 只认明文名）。

pip 已知怪癖：包装完可能在收尾阶段不退出（CPU 空转、stdout 不刷新）。因此所有
pip 调用都带超时；超时即杀进程树，再用 `pip show` 复核——装上了就视为成功。

用法：
  python provision.py --project-dir <项目根> [--apps test-runner,web-cli] [--playwright] [--json]

退出码：0 全部就绪；2 某步失败（stdout 末行 JSON 给出失败步骤与诊断）。
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

PIP_TIMEOUT_S = 240
PIP_FLAGS = ["--disable-pip-version-check"]

# 工具箱 app 目录名 → pip 安装后可 `pip show` 探测的分发名。
# 目录名与 extensions/bigbear-toolkit/apps/ 下一一对应。
APPS: dict[str, str] = {
    "test-runner": "bigbear-test-runner",
    "web-cli": "bigbear-web-cli",
    "web-record": "bigbear-web-record-cli",
    "mitmproxy-record": "bigbear-mitmproxy-record-cli",
    "android-cli": "bigbear-android-cli",
    "device-record": "bigbear-device-record",
}


def venv_python(project: Path) -> Path:
    """返回工作区 venv 的解释器全路径（Windows 为 Scripts，其余为 bin）。"""
    sub = "Scripts" if os.name == "nt" else "bin"
    return project / ".venv-bigbear" / sub / ("python.exe" if os.name == "nt" else "python")


def kill_tree(pid: int) -> None:
    """杀掉超时进程及其子进程（Windows 用 taskkill，POSIX 用进程组）。"""
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(pid)], capture_output=True)
        return
    try:
        os.killpg(pid, 9)
    except (ProcessLookupError, PermissionError):
        pass


def run_pip(python: Path, args: list[str], project: Path) -> tuple[bool, str]:
    """带超时跑一条 pip 命令；超时杀树，不视为失败（由调用方 pip show 复核）。"""
    cmd = [str(python), "-m", "pip", *PIP_FLAGS, *args]
    try:
        proc = subprocess.run(cmd, cwd=project, capture_output=True, text=True, timeout=PIP_TIMEOUT_S)
        return proc.returncode == 0, (proc.stdout + proc.stderr)[-2000:]
    except subprocess.TimeoutExpired as exc:
        kill_tree(exc.pid or 0)
        time.sleep(1)
        return False, f"pip 超时（{PIP_TIMEOUT_S}s）已杀进程树；按怪癖约定稍后用 pip show 复核。"


def pip_installed(python: Path, dist: str, project: Path) -> bool:
    """`pip show <dist>` 探测是否已安装；不依赖命令退出时机。"""
    proc = subprocess.run(
        [str(python), "-m", "pip", "show", dist], cwd=project, capture_output=True, text=True
    )
    return proc.returncode == 0 and bool(proc.stdout.strip())


def ensure_venv(project: Path, log: list[str]) -> Path:
    """不存在则创建 venv，存在直接复用；返回 venv 解释器路径。"""
    python = venv_python(project)
    if python.exists():
        log.append(f"venv 已存在，复用 {python}")
        return python
    proc = subprocess.run([sys.executable, "-m", "venv", str(project / ".venv-bigbear")], capture_output=True, text=True)
    if proc.returncode != 0 or not python.exists():
        raise RuntimeError(f"创建 .venv-bigbear 失败: {proc.stderr[-800:]}")
    log.append(f"venv 已创建 {python}")
    return python


def upgrade_pip(python: Path, project: Path, log: list[str]) -> None:
    ok, output = run_pip(python, ["install", "--upgrade", "pip"], project)
    if not ok and "超时" not in output:
        raise RuntimeError(f"pip self-upgrade 失败: {output[-800:]}")
    log.append("pip 已升级（或超时后按怪癖放行）")


def install_apps(python: Path, project: Path, apps: list[str], toolkit_root: Path, log: list[str]) -> None:
    """对每个选中的工具箱 app 做 `pip install -e`，装前先 pip show 跳过。"""
    for name in apps:
        if name not in APPS:
            raise RuntimeError(f"未知 app: {name}（可选: {', '.join(APPS)}）")
        dist = APPS[name]
        if pip_installed(python, dist, project):
            log.append(f"{dist} 已安装，跳过")
            continue
        app_dir = toolkit_root / "apps" / name
        if not (app_dir / "pyproject.toml").exists() and not (app_dir / "setup.py").exists():
            raise RuntimeError(f"app 源码目录不存在或缺安装清单: {app_dir}")
        ok, output = run_pip(python, ["install", "-e", str(app_dir)], project)
        if not pip_installed(python, dist, project):
            raise RuntimeError(f"{dist} 安装未通过 pip show 复核: {output[-800:]}")
        log.append(f"{dist} 安装{'成功' if ok else '成功（pip 收尾超时已杀树）'}")


def install_playwright(project: Path, log: list[str]) -> None:
    """浏览器内核必须装进工作区：默认用户目录在沙箱不可写。"""
    browsers = project / ".playwright-browsers"
    browsers.mkdir(exist_ok=True)
    env = {**os.environ, "PLAYWRIGHT_BROWSERS_PATH": str(browsers)}
    python = venv_python(project)
    try:
        proc = subprocess.run(
            [str(python), "-m", "playwright", "install", "chromium"],
            cwd=project, capture_output=True, text=True, timeout=600, env=env,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"playwright install chromium 失败: {proc.stderr[-800:]}")
    except subprocess.TimeoutExpired as exc:
        kill_tree(exc.pid or 0)
        raise RuntimeError("playwright install chromium 超时（600s），已杀进程") from exc
    log.append(f"Playwright chromium 就绪: {browsers}")


def write_curlrc(project: Path, log: list[str]) -> None:
    """本机 curl 的 schannel 吊销检查曾返回 000；落 .curlrc 放行 best-effort。"""
    curlrc = project / ".curlrc"
    if curlrc.exists():
        log.append(".curlrc 已存在，跳过")
        return
    curlrc.write_text("ssl-revoke-best-effort\n", encoding="utf-8")
    log.append(".curlrc 已写入")


def map_gateway_aliases(project: Path, log: list[str]) -> None:
    """把部署注入的 DSH_BIGBEAR_* 别名落进项目 .env 的明文名。

    工具箱部分 CLIs 只读明文名（如 bigbear-test-runner 的 executor 曾只认
    AGENT_AI_API_KEY），统一把已注入的别名按 `DSH_BIGBEAR_<NAME>` → `<NAME>`
    映射；.env 里已有的键不覆盖（python-dotenv override=False 语义一致）。
    """
    mapped: list[str] = []
    for name, value in sorted(os.environ.items()):
        if not name.startswith("DSH_BIGBEAR_") or not value.strip():
            continue
        plain = name.removeprefix("DSH_BIGBEAR_")
        if not plain or "=" in value:
            continue
        env_file = project / ".env"
        lines = env_file.read_text(encoding="utf-8").splitlines() if env_file.exists() else []
        existing = {line.split("=", 1)[0] for line in lines if "=" in line}
        if plain in existing:
            continue
        kept = lines + [f"{plain}={value.strip()}"]
        env_file.write_text("\n".join(kept) + "\n", encoding="utf-8")
        mapped.append(plain)
    if mapped:
        log.append(f"已把部署别名映射进项目 .env：{', '.join(mapped)}")
    else:
        log.append("无待映射的 DSH_BIGBEAR_* 别名（或 .env 已齐）")


def main() -> int:
    parser = argparse.ArgumentParser(description="大熊工具箱环境自举（幂等）")
    parser.add_argument("--project-dir", default=".", help="项目根（默认当前目录）")
    parser.add_argument("--apps", default="test-runner", help="逗号分隔的待安装 app，可选: " + ",".join(APPS))
    parser.add_argument("--playwright", action="store_true", help="额外安装 Playwright chromium 到工作区")
    parser.add_argument("--json", action="store_true", help="末行输出 JSON 摘要")
    args = parser.parse_args()

    project = Path(args.project_dir).resolve()
    project.mkdir(parents=True, exist_ok=True)
    toolkit_root = Path(__file__).resolve().parents[3]

    log: list[str] = []
    try:
        python = ensure_venv(project, log)
        upgrade_pip(python, project, log)
        apps = [name.strip() for name in args.apps.split(",") if name.strip()]
        install_apps(python, project, apps, toolkit_root, log)
        if args.playwright:
            install_playwright(project, log)
        write_curlrc(project, log)
        map_gateway_aliases(project, log)
    except RuntimeError as exc:
        print(f"✗ {exc}", file=sys.stderr)
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc), "steps": log}, ensure_ascii=False))
        return 2

    for line in log:
        print(f"✓ {line}")
    if args.json:
        print(json.dumps({"ok": True, "project": str(project), "steps": log}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
