"""软件更新实体：让 HA 自己发现「长安启源」集成（含卡片）有新版本，并能一键升级。

以前升级要手工三步：下载仓库 / 覆盖 `custom_components/changan_qiyuan` / 重启 HA。
现在集成在 HA 里注册一个 `update` 实体：

* **检测**：每 15 分钟（HA `update` 平台的固定轮询）查一次 GitHub Releases，
  比较 `manifest.json` 里的 `installed_version` 与最新 tag；
* **升级**：`update.install` 直接把 GitHub tag 的 zip 下载下来，
  只解出 `custom_components/changan_qiyuan/` 覆盖安装目录，然后重启 HA。
  覆盖前会先备份到 `config/.changan_qiyuan_backup/`，失败自动回滚；
* **说明**：`release_summary` / 发布说明取自 Release 正文（就是 CHANGELOG 那段）。

不需要 HACS，也不需要 Git。下载走 `codeload` 的公开 zip，不消耗 API 配额；
只有检查版本会调一次 GitHub API（未登录 60 次/小时，15 分钟一次完全够用）。
"""
from __future__ import annotations

import io
import json
import logging
import pathlib
import shutil
import time
import zipfile
from typing import Any

from aiohttp import ClientError, ClientTimeout

from homeassistant.components.update import UpdateEntity, UpdateEntityFeature
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.device_registry import DeviceEntryType
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import (
    DOMAIN,
    GITHUB_RELEASES_API,
    GITHUB_TAG_ZIP,
    INTEGRATION_VERSION,
)

_LOGGER = logging.getLogger(__name__)

DATA_KEY = f"{DOMAIN}_update"
_FLAG_ENTITY = "entity_added"

REQUEST_HEADERS = {
    "Accept": "application/vnd.github+json",
    "User-Agent": f"home-assistant-changan-qiyuan/{INTEGRATION_VERSION}",
}
RELEASE_CACHE_TTL = 30 * 60  # 秒；HA 15 分钟轮询一次，这里再兜一层，避免连点刷爆配额
INTEGRATION_SUBDIR = "custom_components/changan_qiyuan/"
BACKUP_DIRNAME = ".changan_qiyuan_backup"
MAX_RELEASE_SUMMARY = 250

_RELEASE_CACHE: dict[str, Any] = {"at": 0.0, "data": None}


def version_from_tag(tag: str | None) -> str | None:
    """`v0.10.0` → `0.10.0`（也容忍没打 v 前缀的 tag）。"""
    if not tag:
        return None
    return str(tag).strip().lstrip("vV") or None


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """只创建一次（多个配置条目共用同一个「集成更新」实体）。"""
    data = hass.data.setdefault(DATA_KEY, {})
    if data.get(_FLAG_ENTITY):
        return
    data[_FLAG_ENTITY] = True
    async_add_entities([ChanganQiyuanUpdateEntity(entry)])


async def _async_fetch_latest_release(hass: HomeAssistant, *, force: bool = False) -> dict:
    """取 GitHub 最新 Release（带 30 分钟缓存）。"""
    now = time.monotonic()
    cached = _RELEASE_CACHE.get("data")
    if not force and cached and now - float(_RELEASE_CACHE.get("at") or 0) < RELEASE_CACHE_TTL:
        return cached

    session = async_get_clientsession(hass)
    async with session.get(
        GITHUB_RELEASES_API, headers=REQUEST_HEADERS, timeout=ClientTimeout(total=20)
    ) as resp:
        if resp.status == 404:
            raise HomeAssistantError("仓库还没有发布任何 Release")
        if resp.status == 403:
            raise HomeAssistantError("GitHub API 触发限流，稍后再试")
        if resp.status != 200:
            raise HomeAssistantError(f"GitHub API 返回 HTTP {resp.status}")
        payload = await resp.json(content_type=None)
    if not isinstance(payload, dict) or not payload.get("tag_name"):
        raise HomeAssistantError("GitHub 返回的 Release 结构不认识")

    _RELEASE_CACHE["data"] = payload
    _RELEASE_CACHE["at"] = now
    return payload


class ChanganQiyuanUpdateEntity(UpdateEntity):
    """「长安启源 集成」的更新实体。"""

    _attr_has_entity_name = False
    _attr_name = "长安启源 集成"
    _attr_icon = "mdi:update"
    _attr_supported_features = (
        UpdateEntityFeature.INSTALL
        | UpdateEntityFeature.PROGRESS
        | UpdateEntityFeature.RELEASE_NOTES
    )

    def __init__(self, entry: ConfigEntry) -> None:
        self._entry = entry
        self._release: dict | None = None
        self._attr_unique_id = f"{DOMAIN}_software_update"
        self._attr_installed_version = INTEGRATION_VERSION
        self._attr_latest_version = INTEGRATION_VERSION
        self._attr_release_url = f"https://github.com/bilibiligta/changan-qiyuan/releases"
        self._attr_release_summary = "已是最新版本"
        self._attr_in_progress = False
        self._attr_update_percentage: int | None = None

    # ------------------------------------------------------------- 设备信息
    @property
    def device_info(self) -> dict[str, Any]:
        return {
            "identifiers": {(DOMAIN, "changan_qiyuan_software")},
            "name": "长安启源 集成",
            "manufacturer": "bilibiligta",
            "model": "Home Assistant 自定义集成（含车辆卡片）",
            "sw_version": INTEGRATION_VERSION,
            "entry_type": DeviceEntryType.SERVICE,
            "configuration_url": "https://github.com/bilibiligta/changan-qiyuan",
        }

    async def async_will_remove_from_hass(self) -> None:
        await super().async_will_remove_from_hass()
        self.hass.data.get(DATA_KEY, {}).pop(_FLAG_ENTITY, None)

    # ------------------------------------------------------------- 版本检测
    async def async_update(self) -> None:
        try:
            release = await _async_fetch_latest_release(self.hass)
        except (HomeAssistantError, ClientError, TimeoutError) as err:
            # 查不到就维持「已是最新」，不要因为网络问题把实体变 unavailable
            _LOGGER.debug("检查集成更新失败：%s", err)
            return

        self._release = release
        latest = version_from_tag(release.get("tag_name"))
        if latest:
            self._attr_latest_version = latest
        self._attr_release_url = release.get("html_url") or self._attr_release_url
        body = (release.get("body") or "").strip()
        if body:
            # GitHub 返回的正文是 CRLF；跳过开头的 Markdown 标题段，取第一段正文
            normalized = body.replace("\r\n", "\n").replace("\r", "\n")
            paragraphs = [p.strip() for p in normalized.split("\n\n") if p.strip()]
            summary = ""
            for para in paragraphs:
                if para.split("\n", 1)[0].lstrip().startswith("#"):
                    continue
                summary = " ".join(line.strip() for line in para.split("\n") if line.strip())
                break
            if not summary:
                summary = " ".join(line.strip() for line in paragraphs[0].split("\n") if line.strip())
            self._attr_release_summary = summary[:MAX_RELEASE_SUMMARY]
        else:
            self._attr_release_summary = f"最新版本 {self._attr_latest_version}"

    async def async_release_notes(self) -> str | None:
        if self._release and self._release.get("body"):
            return str(self._release["body"])
        return None

    # ------------------------------------------------------------- 升级安装
    async def async_install(
        self, version: str | None, backup: bool, **kwargs: Any
    ) -> None:
        if self._attr_in_progress:
            raise HomeAssistantError("已有一个升级任务在进行中")

        target = version_from_tag(version) or self._attr_latest_version
        if not target:
            raise HomeAssistantError("不知道要装哪个版本")
        current = self._attr_installed_version or INTEGRATION_VERSION
        if target == current:
            raise HomeAssistantError(f"已经是 v{current}，无需升级")

        self._attr_in_progress = True
        self._attr_update_percentage = 0
        self.async_write_ha_state()
        installed = False
        try:
            payload = await self._async_download(target)
            await self.hass.async_add_executor_job(self._install_payload, payload, target)
            installed = True
            self._attr_installed_version = target
            self._attr_latest_version = target
            self._attr_update_percentage = 100
            self.async_write_ha_state()
        except (HomeAssistantError, ClientError, TimeoutError, OSError, ValueError) as err:
            _LOGGER.error("升级到 v%s 失败：%s", target, err)
            raise HomeAssistantError(f"升级到 v{target} 失败：{err}") from err
        finally:
            self._attr_in_progress = False
            if not installed:
                self._attr_update_percentage = None
            self.async_write_ha_state()

        _LOGGER.warning("长安启源 v%s 已安装到 %s，正在重启 HA",
                        target, pathlib.Path(__file__).parent)
        await self.hass.services.async_call(
            "homeassistant", "restart", {}, blocking=False
        )

    async def _async_download(self, target: str) -> bytes:
        url = GITHUB_TAG_ZIP.format(tag=f"v{target}")
        session = async_get_clientsession(self.hass)
        chunks: list[bytes] = []
        got = 0
        async with session.get(url, timeout=ClientTimeout(total=300)) as resp:
            if resp.status == 404:
                raise HomeAssistantError(f"GitHub 上不存在 tag v{target}")
            if resp.status != 200:
                raise HomeAssistantError(f"下载发布包失败：HTTP {resp.status}")
            total = int(resp.headers.get("Content-Length") or 0)
            async for chunk in resp.content.iter_chunked(64 * 1024):
                chunks.append(chunk)
                got += len(chunk)
                if total:
                    pct = min(95, int(got * 95 / total))
                    if pct != self._attr_update_percentage:
                        self._attr_update_percentage = pct
                        self.async_write_ha_state()
        payload = b"".join(chunks)
        if len(payload) < 1024:
            raise HomeAssistantError("下载到的发布包异常（太小）")
        return payload

    def _install_payload(self, payload: bytes, target: str) -> None:
        """解 zip、校验版本、备份、覆盖写入。全部在 executor 里跑。"""
        target_dir = pathlib.Path(__file__).parent
        with zipfile.ZipFile(io.BytesIO(payload)) as zf:
            names = zf.namelist()
            manifest_name = next(
                (n for n in names if n.endswith(INTEGRATION_SUBDIR + "manifest.json")),
                None,
            )
            if manifest_name is None:
                raise HomeAssistantError("发布包里没有 custom_components/changan_qiyuan/")
            prefix = manifest_name[: -len(INTEGRATION_SUBDIR + "manifest.json")]
            manifest = json.loads(zf.read(manifest_name).decode("utf-8"))
            if str(manifest.get("version")) != target:
                raise HomeAssistantError(
                    f"发布包版本是 {manifest.get('version')}，与目标 v{target} 不一致"
                )

            current = self._attr_installed_version or INTEGRATION_VERSION
            backup = pathlib.Path(
                self.hass.config.path(f"{BACKUP_DIRNAME}/{current}")
            )
            if backup.exists():
                shutil.rmtree(backup, ignore_errors=True)
            backup.parent.mkdir(parents=True, exist_ok=True)
            shutil.copytree(
                target_dir, backup, ignore=shutil.ignore_patterns("__pycache__", "*.pyc")
            )
            _LOGGER.info("旧版本 v%s 已备份到 %s", current, backup)

            written = 0
            try:
                for name in names:
                    if not name.startswith(prefix + INTEGRATION_SUBDIR):
                        continue
                    rel = name[len(prefix + INTEGRATION_SUBDIR):]
                    if not rel or "__pycache__" in rel or rel.endswith(".pyc"):
                        continue
                    dest = (target_dir / rel).resolve()
                    if not dest.is_relative_to(target_dir.resolve()):
                        raise HomeAssistantError(f"发布包含有非法路径：{name}")
                    if name.endswith("/"):
                        dest.mkdir(parents=True, exist_ok=True)
                        continue
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    dest.write_bytes(zf.read(name))
                    written += 1
            except Exception as err:  # noqa: BLE001 - 写坏了必须回滚
                _LOGGER.error("写入新版本失败，正在回滚：%s", err)
                self._rollback(target_dir, backup)
                raise HomeAssistantError(f"写入文件失败（已回滚）：{err}") from err

        # 清掉旧字节码，避免 Python 拿 pyc 里的旧时间戳
        shutil.rmtree(target_dir / "__pycache__", ignore_errors=True)
        _LOGGER.info("已写入 %s 个文件到 %s", written, target_dir)

    @staticmethod
    def _rollback(target_dir: pathlib.Path, backup: pathlib.Path) -> None:
        try:
            for item in backup.iterdir():
                dest = target_dir / item.name
                if item.is_dir():
                    if dest.exists():
                        shutil.rmtree(dest, ignore_errors=True)
                    shutil.copytree(item, dest)
                else:
                    shutil.copy2(item, dest)
        except Exception:  # noqa: BLE001
            _LOGGER.exception("回滚失败，请手动从 %s 恢复", backup)
