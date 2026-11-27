# -*- coding: utf-8 -*-
"""Browser connection management via Playwright CDP"""
import io
import base64
import json
import os
import subprocess
import tempfile
import time
import sys
from pathlib import Path
from typing import Optional

import requests
from PIL import Image
from loguru import logger
from playwright.sync_api import sync_playwright, Browser, Page

# 配置日志级别，默认只输出 WARNING 及以上
logger.remove()
logger.add(sys.stderr, level="WARNING", format="{time:HH:mm:ss} | {level} | {message}", colorize=False)


def resolve_browser_executable() -> tuple[Optional[str], str]:
    """按确定性顺序解析浏览器可执行文件，返回 (路径, 来源说明)。

    旧实现裸名启动 chrome.exe，依赖 PATH 里恰好有 Chrome——没有 Chrome 的
    机器上 Web 链执行层整体瘫痪（实测教训）。解析顺序：
    ① 环境变量 BIGBEAR_BROWSER_EXECUTABLE（部署显式指定）
    ② 工作区环境清单 .venv-bigbear/.bigbear-provisioned.json 的 env.chromium
       （bigbear-env-bootstrap 写入的确定性路径）
    ③ 本机 Edge/Chrome 常见安装路径
    ④ 都没有则返回 None，由调用方报可行动错误。
    """
    env_exe = os.environ.get("BIGBEAR_BROWSER_EXECUTABLE", "").strip()
    if env_exe and Path(env_exe).exists():
        return env_exe, "环境变量 BIGBEAR_BROWSER_EXECUTABLE"
    manifest = Path.cwd() / ".venv-bigbear" / ".bigbear-provisioned.json"
    if manifest.exists():
        try:
            exe = (json.loads(manifest.read_text(encoding="utf-8")).get("env") or {}).get("chromium", "")
            if exe and Path(exe).exists():
                return exe, "工作区环境清单 .bigbear-provisioned.json"
        except (OSError, ValueError):
            pass
    program_files = Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
    program_files_x86 = Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"))
    candidates = [
        program_files_x86 / "Microsoft" / "Edge" / "Application" / "msedge.exe",
        program_files / "Microsoft" / "Edge" / "Application" / "msedge.exe",
        program_files / "Google" / "Chrome" / "Application" / "chrome.exe",
        program_files_x86 / "Google" / "Chrome" / "Application" / "chrome.exe",
    ]
    for cand in candidates:
        if cand.exists():
            return str(cand), f"本机浏览器安装路径（{cand.parent.parent.parent.name}）"
    return None, "未找到浏览器（设 BIGBEAR_BROWSER_EXECUTABLE 或先跑 bigbear-env-bootstrap --playwright）"


class PlaywrightBrowser:
    """Browser connection manager using Playwright CDP"""

    _instance = None

    def __init__(self, debugger_address: str = None, headless: bool = False):
        self.playwright = None
        self.browser: Optional[Browser] = None
        self.page: Optional[Page] = None
        self.debugger_address = debugger_address
        self.headless = headless
        self._owns_browser = debugger_address is None
        self._port = 9222

    @classmethod
    def get_instance(cls, debugger_address: str = None, headless: bool = False):
        """Get or create a singleton browser instance"""
        if cls._instance is not None:
            try:
                if cls._instance.page is not None and not cls._instance.page.is_closed():
                    cls._instance.page.title()
                    if cls._instance.playwright is not None:
                        return cls._instance
            except Exception:
                pass
            try:
                cls._instance._close_sync()
            except Exception:
                pass
            cls._instance = None

        cls._instance = cls(debugger_address, headless)
        return cls._instance

    @classmethod
    def reset_instance(cls):
        """Reset the singleton instance"""
        if cls._instance is not None:
            try:
                cls._instance._close_sync()
            except:
                pass
        cls._instance = None

    def _get_cdp_url(self, address: str) -> str:
        """Get CDP WebSocket URL from debugging address"""
        resp = requests.get(f"http://{address}/json/version", timeout=5)
        return resp.json()["webSocketDebuggerUrl"]

    def connect(self, debugger_address: str = None, port: int = 9222, auto_launch: bool = True, user_data_dir: str = None) -> Page:
        """Connect to browser via CDP

        Args:
            debugger_address: CDP 调试地址
            port: 端口号
            auto_launch: 是否自动启动浏览器
            user_data_dir: 用户数据目录（用于保持会话、Cookie 等）
        """
        if debugger_address:
            self.debugger_address = debugger_address
        self._port = port
        self._user_data_dir = user_data_dir

        if self.page is not None and not self.page.is_closed():
            try:
                self.page.title()
                return self.page
            except Exception:
                self.page = None

        if auto_launch:
            return self._check_and_relaunch_if_needed(port)

        try:
            return self._connect_sync()
        except Exception as e:
            raise

    def verify_browser_scale(self) -> bool:
        """检测浏览器DPI缩放设置是否符合要求"""
        try:
            dpr = self.page.evaluate("window.devicePixelRatio")
            logger.debug("检测到 devicePixelRatio: {}", dpr)
            if dpr != 1:
                logger.warning("浏览器DPI缩放不等于1，当前为 {}，可能导致坐标计算错误", dpr)
                return False
            return True
        except Exception as e:
            logger.warning("无法获取 devicePixelRatio: {}", e)
            return False

    def _check_and_relaunch_if_needed(self, port: int = 9222) -> Page:
        """连接浏览器，进程不在则启动。

        DPI 缩放非 100% 时只警告不重启：--force-device-scale-factor=1 已在
        启动参数里，远程页面 evaluate 到的 devicePixelRatio 反映系统缩放，
        重启改变不了它（本机 125% 缩放曾致重启循环并炸掉连接状态）。
        """
        try:
            return self._connect_sync()
        except Exception:
            logger.info("未检测到运行中的浏览器，正在启动新浏览器...")
            self._launch_and_disconnect(port=port, user_data_dir=self._user_data_dir)
            page = self.page
            self.verify_browser_scale()  # 警告性检测，不触发重启
            return page

    def get_dpr(self) -> float:
        """获取当前浏览器的 devicePixelRatio"""
        try:
            return self.page.evaluate("window.devicePixelRatio")
        except Exception as e:
            logger.warning("无法获取 devicePixelRatio: {}", e)
            return 1.0

    def _connect_sync(self):
        """Synchronous connection"""
        self.playwright = sync_playwright().start()
        cdp_url = self._get_cdp_url(self.debugger_address or f"127.0.0.1:{self._port}")
        self.browser = self.playwright.chromium.connect_over_cdp(cdp_url)
        if not self.browser.contexts:
            self.page = self.browser.new_page()
        else:
            ctx = self.browser.contexts[0]
            self.page = ctx.pages[0] if ctx.pages else ctx.new_page()
        self.page.wait_for_load_state('load')
        self.page.title()
        return self.page

    def _launch_and_disconnect(self, port: int = 9222, user_data_dir: str = None):
        """Launch browser using subprocess, then connect via CDP"""
        chrome, source = resolve_browser_executable()
        if not chrome:
            raise RuntimeError(f"浏览器启动失败：{source}；可设 BIGBEAR_BROWSER_EXECUTABLE 后重试")

        cmd = [
            chrome,
            f"--remote-debugging-port={port}",
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--high-dpi-support=1",
            "--force-device-scale-factor=1",
        ]

        if self.headless:
            cmd.append("--headless")

        if user_data_dir:
            cmd.append(f"--user-data-dir={user_data_dir}")
        else:
            # 必须始终带独立 user-data-dir：机器上有用户日常 Edge/Chrome 实例时，
            # 裸启动会把启动参数交给已有实例然后退出，remote-debugging-port 被
            # 吞掉、CDP 永远不监听（doctor 实启验证 FAIL 的真根因）。
            # fallback 目录按端口隔离：并行 Flow 各占一个 CDP 端口但都不传
            # user-data-dir 时，共享目录会触发 Chromium 单例锁——后启动方把
            # 启动参数转交给先启动方后退出，自己的 CDP 永不监听（一次并行
            # 回归 9300/9330 两组整列环境故障的真根因）。
            fallback_dir = Path(tempfile.gettempdir()) / f"bigbear-web-cli-profile-{port}"
            fallback_dir.mkdir(parents=True, exist_ok=True)
            cmd.append(f"--user-data-dir={fallback_dir}")

        # Launch browser as separate process (keeps running after python exits)
        subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        # 固定 sleep(2) 在 Edge/Chrome 冷启动（首启 profile 初始化）下不够，
        # CDP 未监听就连接会 ConnectionError。轮询就绪至多 20 秒。
        cdp_ready = False
        deadline = time.time() + 20
        last_error: Exception | None = None
        while time.time() < deadline:
            try:
                requests.get(f"http://127.0.0.1:{port}/json/version", timeout=2)
                cdp_ready = True
                break
            except requests.RequestException as poll_error:
                last_error = poll_error
                time.sleep(0.5)
        if not cdp_ready:
            raise RuntimeError(
                f"浏览器已启动但 CDP 端口 {port} 20 秒内未就绪: {last_error}"
            )

        # Connect to the running browser via CDP
        cdp_url = self._get_cdp_url(f"127.0.0.1:{port}")
        self.browser = self.playwright.chromium.connect_over_cdp(cdp_url)
        if not self.browser.contexts:
            self.page = self.browser.new_page()
        else:
            ctx = self.browser.contexts[0]
            self.page = ctx.pages[0] if ctx.pages else ctx.new_page()
        self.page.wait_for_load_state('load')
        self.page.title()

    def get_screenshot(self, timeout: int = 30000, use_jpeg: bool = True) -> tuple:
        """Get screenshot as base64, PIL Image and DPR

        Args:
            timeout: 截图超时时间(ms)，默认30秒
            use_jpeg: 是否使用JPEG格式（更快），默认True
        """
        if not self.page or self.page.is_closed():
            raise Exception("Browser not connected")
        screenshot_options = {
            'timeout': timeout,
            'animations': 'disabled',
            'type': 'jpeg' if use_jpeg else 'png',
        }
        if use_jpeg:
            screenshot_options['quality'] = 85
        img_bytes = self.page.screenshot(**screenshot_options)
        img_base64_str = base64.b64encode(img_bytes).decode('ascii')
        original_image = Image.open(io.BytesIO(img_bytes))
        viewport_size = self.page.viewport_size
        dpr = self.get_dpr()
        logger.debug("截图信息 - PIL尺寸: {}x{}, Viewport: {}, DPR: {}, 字节数: {}",
                    original_image.size[0], original_image.size[1], viewport_size, dpr, len(img_bytes))
        return img_base64_str, original_image, dpr

    def navigate(self, url: str):
        """Navigate to URL"""
        if not self.page or self.page.is_closed():
            raise Exception("Browser not connected")
        self.page.goto(url)

    def is_connected(self) -> bool:
        """检查浏览器连接是否正常"""
        try:
            if self.page and not self.page.is_closed():
                self.page.title()
                return self.playwright is not None
        except Exception:
            pass
        return False

    def _close_sync(self):
        """Synchronous close"""
        try:
            if self.page and not self.page.is_closed():
                self.page.close()
        except Exception:
            pass
        try:
            if self.browser:
                self.browser.close()
        except Exception:
            pass
        try:
            if self.playwright:
                self.playwright.stop()
        except Exception:
            pass

        self.page = None
        self.browser = None
        self.playwright = None
        PlaywrightBrowser._instance = None

    def close(self):
        """Close the browser connection"""
        self._close_sync()

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        self.close()
