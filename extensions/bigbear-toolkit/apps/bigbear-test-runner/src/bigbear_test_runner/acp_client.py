"""ACP 执行器:把单个 Task 委派给一个真实的 dsh agent(acp profile)。

替代 agentscope 迷你 harness 的路径:每 task 通过 ACP stdio JSON-RPC 把
Task 消息发给 `dsh --profile acp` 的一个持久会话,拿回 agent 最终文本。
协议与 `packages/acp/acp` 一致(initialize → session/new → session/prompt,
`session/update` 通知流)。复用同一 acp 服务进程跑多 task,进程开销摊薄。

返回契约与 agent.run_streaming 完全一致:agent 最终文本(内含
[task-result] 行),由 pytest_flow_case 的既有解析消费。
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import uuid
from pathlib import Path
from typing import Any

DEFAULT_TIMEOUT_S = 600.0


class AcpExecutorError(RuntimeError):
    """ACP 执行器不可用(server 启动失败/协议错误/超时)。"""


class AcpTaskExecutor:
    """管理与一个 acp server 进程的连接,串行委派 task。"""

    def __init__(self, harness_dir: str, *, model: str | None = None, debug: bool = False) -> None:
        self._harness_dir = harness_dir
        self._model = model
        self._debug = debug
        self._proc: asyncio.subprocess.Process | None = None
        self._pending: dict[str, asyncio.Future[Any]] = {}
        self._buffer = ""
        self._final_text = ""
        self._reader_task: asyncio.Task[None] | None = None
        self._session_id: str | None = None
        self._lock = asyncio.Lock()

    async def _ensure_started(self) -> None:
        if self._proc is not None and self._proc.returncode is None:
            return
        command = [
            "node", "--import", "tsx/esm",
            str(Path(self._harness_dir) / "apps" / "cli" / "src" / "bin.ts"),
            "--profile", "acp",
        ]
        self._proc = await asyncio.create_subprocess_exec(
            *command,
            cwd=self._harness_dir,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            limit=8 * 1024 * 1024,
        )
        self._reader_task = asyncio.create_task(self._read_loop())
        if self._debug:
            print(f"[acp] spawned pid={self._proc.pid}", file=sys.stderr, flush=True)
        await self._request("initialize", {"protocolVersion": 1, "clientCapabilities": {}})
        if self._debug:
            print(f"[acp] initialize ok, returncode={self._proc.returncode}", file=sys.stderr, flush=True)
        session = await self._request(
            "session/new",
            {"cwd": os.environ.get("AIQE_PROJECT_DIR", os.getcwd()), "mcpServers": []},
        )
        self._session_id = session["sessionId"]
        if self._model:
            await self._request(
                "session/set_config_option",
                {"sessionId": self._session_id, "configOptionId": "model", "value": self._model},
            )

    async def _read_loop(self) -> None:
        assert self._proc is not None and self._proc.stdout is not None
        while True:
            line = await self._proc.stdout.readline()
            if not line:
                break
            text = line.decode("utf-8", errors="replace").strip()
            if not text:
                continue
            try:
                message = json.loads(text)
            except ValueError:
                continue
            if message.get("id") is not None and ("result" in message or "error" in message):
                future = self._pending.pop(str(message["id"]), None)
                if future is not None and not future.done():
                    if "error" in message:
                        future.set_exception(AcpExecutorError(f"{message['error']}"))
                    else:
                        future.set_result(message["result"])
                continue
            if message.get("method") == "session/update":
                update = (message.get("params") or {}).get("update") or {}
                if update.get("sessionUpdate") == "agent_message_chunk":
                    block = update.get("content")
                    if isinstance(block, dict) and block.get("text"):
                        self._final_text += block["text"]
                    elif isinstance(block, list):
                        for part in block:
                            if isinstance(part, dict) and part.get("text"):
                                self._final_text += part["text"]

    async def _request(self, method: str, params: dict[str, Any]) -> Any:
        assert self._proc is not None and self._proc.stdin is not None
        request_id = uuid.uuid4().hex
        future: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        self._pending[request_id] = future
        payload = json.dumps({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params})
        self._proc.stdin.write((payload + "\n").encode("utf-8"))
        await self._proc.stdin.drain()
        return await future

    async def run_task(self, task_message: str, *, timeout_s: float | None = None) -> str:
        """委派单个 Task,返回 agent 最终文本(含 [task-result] 行)。"""
        async with self._lock:
            await self._ensure_started()
            assert self._session_id is not None
            self._final_text = ""
            timeout = timeout_s or float(os.environ.get("AIQE_TASK_TIMEOUT_S", DEFAULT_TIMEOUT_S))
            try:
                await asyncio.wait_for(
                    self._request(
                        "session/prompt",
                        {"sessionId": self._session_id, "prompt": [{"type": "text", "text": task_message}]},
                    ),
                    timeout=timeout,
                )
            except asyncio.TimeoutError as error:
                raise AcpExecutorError(f"task 超时(>{timeout:.0f}s)") from error
            return self._final_text

    async def close(self) -> None:
        if self._proc is not None and self._proc.returncode is None:
            try:
                if self._session_id:
                    await asyncio.wait_for(
                        self._request("session/close", {"sessionId": self._session_id}), timeout=15,
                    )
            except Exception:
                pass
            self._proc.kill()
        if self._reader_task is not None:
            self._reader_task.cancel()
        self._proc = None
        self._session_id = None
