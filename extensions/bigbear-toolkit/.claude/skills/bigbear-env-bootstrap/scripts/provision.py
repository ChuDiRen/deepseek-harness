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
import shutil
import subprocess
import sys
import time
from pathlib import Path

PIP_TIMEOUT_S = 240
# --no-cache-dir：沙箱下 pip 的 HTTP 缓存路径（NamedTemporaryFile）会挂死不退出，
# 这是实测踩出来的坑，默认关缓存而不是靠智能体现场发现。
PIP_FLAGS = ["--disable-pip-version-check", "--no-cache-dir"]

# 快路径标记：首次 provisioning 成功后写入 venv 根，之后同工作区秒级通过。
MARKER_NAME = ".bigbear-provisioned.json"

# 工具箱 app：选择名 → (apps/ 下的目录名, pip 安装后可 `pip show` 探测的分发名)。
APPS: dict[str, tuple[str, str]] = {
    "test-runner": ("bigbear-test-runner", "bigbear-test-runner"),
    "web-cli": ("bigbear-web-cli", "bigbear-web-cli"),
    "web-record": ("bigbear-web-record-cli", "bigbear-web-record-cli"),
    "mitmproxy-record": ("bigbear-mitmproxy-record-cli", "bigbear-mitmproxy-record-cli"),
    "android-cli": ("bigbear-android-cli", "bigbear-android-cli"),
    "device-record": ("bigbear-device-record", "bigbear-device-record"),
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
    """带超时跑一条 pip 命令；超时杀树，不视为失败（由调用方 pip show 复核）。

    用 Popen 而不是 subprocess.run：TimeoutExpired 在 Python 3.11 没有 .pid，
    只有 Popen 句柄本身才知道要杀谁。
    """
    cmd = [str(python), "-m", "pip", *PIP_FLAGS, *args]
    proc = subprocess.Popen(cmd, cwd=project, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        output, _ = proc.communicate(timeout=PIP_TIMEOUT_S)
        return proc.returncode == 0, (output or "")[-2000:]
    except subprocess.TimeoutExpired:
        kill_tree(proc.pid)
        time.sleep(1)
        return False, f"pip 超时（{PIP_TIMEOUT_S}s）已杀进程树；按怪癖约定稍后用 pip show 复核。"


def pip_installed(python: Path, dist: str, project: Path) -> bool:
    """`pip show <dist>` 探测是否已安装；不依赖命令退出时机。"""
    proc = subprocess.run(
        [str(python), "-m", "pip", "show", dist], cwd=project, capture_output=True, text=True
    )
    return proc.returncode == 0 and bool(proc.stdout.strip())


def ensure_venv(project: Path, log: list[str]) -> tuple[Path, bool]:
    """不存在则创建 venv，存在直接复用；返回 (venv 解释器路径, 是否本次新建)。"""
    python = venv_python(project)
    if python.exists():
        log.append(f"venv 已存在，复用 {python}")
        return python, False
    proc = subprocess.run([sys.executable, "-m", "venv", str(project / ".venv-bigbear")], capture_output=True, text=True)
    if proc.returncode != 0 or not python.exists():
        raise RuntimeError(f"创建 .venv-bigbear 失败: {proc.stderr[-800:]}")
    log.append(f"venv 已创建 {python}")
    return python, True


def fast_ready(project: Path, apps: list[str], want_playwright: bool) -> dict | None:
    """快路径：标记文件声称的就绪状态覆盖本次请求且解释器在位，返回标记内容，否则 None。

    只做文件存在性判断（毫秒级），不发任何网络/子进程调用——CLI 会话里
    每个省下的工具调用都是实打实的回合数。
    """
    python = venv_python(project)
    if not python.exists():
        return None
    marker = project / ".venv-bigbear" / MARKER_NAME
    if not marker.exists():
        return None
    try:
        state = json.loads(marker.read_text(encoding="utf-8"))
    except Exception:
        return None
    if not set(apps) <= set(state.get("apps", [])):
        return None
    if want_playwright and not state.get("playwright"):
        return None
    return state


def upgrade_pip(python: Path, project: Path, log: list[str]) -> None:
    ok, output = run_pip(python, ["install", "--upgrade", "pip"], project)
    if not ok and "超时" not in output:
        raise RuntimeError(f"pip self-upgrade 失败: {output[-800:]}")
    log.append("pip 已升级（或超时后按怪癖放行）")


def _toolkit_writable(toolkit_root: Path) -> bool:
    """探测工具箱源码目录是否可写：沙箱下常只读，editable 安装会往源码树写构建产物。"""
    probe = toolkit_root / ".write-probe"
    try:
        probe.write_text("probe", encoding="utf-8")
        probe.unlink(missing_ok=True)
        return True
    except OSError:
        return False


def _materialize_app_source(app_dir: Path, project: Path) -> Path:
    """工具箱不可写时把 app 源码拷进工作区，editable 安装改从工作区副本走。

    每次调用都整目录刷新：副本是 editable 安装目标，留着旧文件 = venv 里
    的 CLI 永远跑旧代码。
    """
    target = project / ".bigbear-toolkit" / "apps" / app_dir.name
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        shutil.rmtree(target)
    shutil.copytree(app_dir, target, ignore=shutil.ignore_patterns("__pycache__", "*.egg-info", ".venv*"))
    return target


def install_apps(python: Path, project: Path, apps: list[str], toolkit_root: Path, log: list[str]) -> None:
    """对每个选中的工具箱 app 做 `pip install -e`，装前先 pip show 跳过。

    工具箱源码目录不可写（沙箱只读挂载）时自动降级为工作区副本安装，
    不再让智能体现场撞墙后自己发明绕路。
    """
    writable = _toolkit_writable(toolkit_root)
    if not writable:
        log.append("工具箱源码目录不可写（沙箱），app 安装自动改用工作区副本")
    for name in apps:
        if name not in APPS:
            raise RuntimeError(f"未知 app: {name}（可选: {', '.join(APPS)}）")
        app_dir_name, dist = APPS[name]
        app_dir = toolkit_root / "apps" / app_dir_name
        if not (app_dir / "pyproject.toml").exists() and not (app_dir / "setup.py").exists():
            raise RuntimeError(f"app 源码目录不存在或缺安装清单: {app_dir}")
        if not writable:
            # 每次都刷新工作区副本：editable 安装指向该目录，旧拷贝不刷新
            # 就意味着 venv 里的 CLI 永远跑旧代码（实际踩过的漂移坑）。
            app_dir = _materialize_app_source(app_dir, project)
        if pip_installed(python, dist, project):
            log.append(f"{dist} 已安装，跳过（沙箱模式下源码副本已刷新到最新）")
            continue
        ok, output = run_pip(python, ["install", "-e", str(app_dir)], project)
        if not pip_installed(python, dist, project):
            raise RuntimeError(f"{dist} 安装未通过 pip show 复核: {output[-800:]}")
        log.append(f"{dist} 安装{'成功' if ok else '成功（pip 收尾超时已杀树）'}")


def _chromium_exe(browsers_dir: Path) -> Path | None:
    """在内核目录里找 chromium 可执行文件（兼容 chrome-win / chrome-win64 布局）。"""
    if not browsers_dir.exists():
        return None
    for exe in sorted(browsers_dir.glob("chromium-*/chrome-win*/chrome.exe")):
        return exe
    return None


def _copy_chromium_from_cache(target: Path, log: list[str]) -> bool:
    """下载通道废掉时的兜底：从本机已知 playwright 缓存拷一份 chromium 进工作区。"""
    home = Path.home()
    candidates = [
        home / "AppData" / "Local" / "ms-playwright",
        home / ".cache" / "ms-playwright",
        home / ".cache" / "bigbear-playwright",
    ]
    for cache in candidates:
        for src in sorted(cache.glob("chromium-*")):
            if not _chromium_exe(src):
                continue
            dest = target / src.name
            if dest.exists():
                return True
            shutil.copytree(src, dest, ignore=shutil.ignore_patterns("*.zip", "INSTALLATION_COMPLETE"))
            log.append(f"chromium 从本机缓存拷贝就绪: {src} → {dest}")
            return True
    return False


def install_playwright(project: Path, log: list[str]) -> None:
    """浏览器内核三级降级，全部落在工作区目录：
    ① 工作区已有 chromium 直接复用；② playwright install 下载；
    ③ 下载失败/超时则从本机 playwright 缓存拷贝。"""
    browsers = project / ".playwright-browsers"
    browsers.mkdir(exist_ok=True)
    if _chromium_exe(browsers):
        log.append(f"chromium 已在工作区，复用: {_chromium_exe(browsers)}")
        return
    env = {**os.environ, "PLAYWRIGHT_BROWSERS_PATH": str(browsers)}
    python = venv_python(project)
    failure = ""
    proc = subprocess.Popen(
        [str(python), "-m", "playwright", "install", "chromium"],
        cwd=project, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=env,
    )
    try:
        output, _ = proc.communicate(timeout=600)
        if proc.returncode != 0:
            failure = f"playwright install chromium 失败: {(output or '')[-400:]}"
    except subprocess.TimeoutExpired:
        kill_tree(proc.pid)
        failure = "playwright install chromium 超时（600s）已杀进程"
    if _chromium_exe(browsers):
        log.append(f"Playwright chromium 就绪: {browsers}")
        return
    if _copy_chromium_from_cache(browsers, log):
        return
    raise RuntimeError(
        f"{failure or '下载通道不可用'}；且本机 playwright 缓存（ms-playwright 等）无可拷贝的 chromium"
    )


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
    # scripts → bigbear-env-bootstrap → skills → .claude → 工具箱根
    toolkit_root = Path(__file__).resolve().parents[4]
    apps = [name.strip() for name in args.apps.split(",") if name.strip()]

    log: list[str] = []
    try:
        ready = fast_ready(project, apps, args.playwright)
        if ready is not None:
            log.append(
                "环境已就绪（快路径跳过：标记 "
                + f"{MARKER_NAME} 覆盖本次请求，provisioned_at={ready.get('provisioned_at', '?')}）"
            )
            if not _toolkit_writable(toolkit_root):
                # 沙箱模式下 editable 指向工作区副本：快路径也要刷副本，
                # 否则 venv 里的 CLI 永远跑旧代码（实测踩过的漂移坑）。
                for name in apps:
                    app_dir = toolkit_root / "apps" / APPS[name][0]
                    if (app_dir / "pyproject.toml").exists():
                        _materialize_app_source(app_dir, project)
                log.append("沙箱模式：工作区 app 源码副本已刷新到工具箱最新")
            if not isinstance(ready.get("env"), dict):
                # 旧版标记没有环境清单：补一份（纯文件操作，不破坏毫秒级快路径）。
                marker = project / ".venv-bigbear" / MARKER_NAME
                ready["env"] = {
                    "python": str(venv_python(project)),
                    "playwright_browsers": (
                        str(project / ".playwright-browsers") if ready.get("playwright") else ""
                    ),
                    "chromium": "",
                }
                chromium = _chromium_exe(project / ".playwright-browsers") if ready.get("playwright") else None
                if chromium:
                    ready["env"]["chromium"] = str(chromium)
                marker.write_text(json.dumps(ready, ensure_ascii=False) + "\n", encoding="utf-8")
                log.append("已为旧版标记补写环境清单 env 节")
        else:
            python, created = ensure_venv(project, log)
            if created:
                # pip 自升级只在新建 venv 时做一次；已有 venv 不再每次联网升级。
                upgrade_pip(python, project, log)
            install_apps(python, project, apps, toolkit_root, log)
            if args.playwright:
                install_playwright(project, log)
            write_curlrc(project, log)
            map_gateway_aliases(project, log)
            chromium = _chromium_exe(project / ".playwright-browsers") if args.playwright else None
            (project / ".venv-bigbear" / MARKER_NAME).write_text(
                json.dumps(
                    {
                        "apps": sorted(apps),
                        "playwright": bool(args.playwright),
                        # 环境清单：链路后续步骤从这里读确定性路径，不再现场探测。
                        "env": {
                            "python": str(venv_python(project)),
                            "playwright_browsers": (
                                str(project / ".playwright-browsers") if args.playwright else ""
                            ),
                            "chromium": str(chromium) if chromium else "",
                        },
                        "provisioned_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                    },
                    ensure_ascii=False,
                )
                + "\n",
                encoding="utf-8",
            )
            log.append(f"快路径标记+环境清单已写入 .venv-bigbear/{MARKER_NAME}")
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
