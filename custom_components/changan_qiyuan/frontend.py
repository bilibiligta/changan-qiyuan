"""前端资源：车辆卡片（JS + 背景图）随集成一起发布，并由集成自动注入 HA 前端。

合并前卡片是**独立仓库**，用户要自己下载 `changan-qiyuan-card.js` 放进
`config/www/changan-qiyuan/`，再在「设置 → 仪表盘 → 资源」里手动加一条。
升级时那一串步骤要重来一遍，很容易出现「文件换了、资源地址没换」的缓存问题。

现在卡片就在集成目录的 `frontend/` 下，本模块在装载时做三件事：

1. 把 `custom_components/changan_qiyuan/frontend` 挂成静态目录
   （`/changan_qiyuan/frontend`），JS 和背景图都由 HA 自己提供；
2. 用 `add_extra_js_url` 把卡片模块注入前端，URL 带上版本号，
   升级后浏览器会自动重新拉取，不需要用户 `Ctrl+F5`；
3. 清掉历史遗留的 `/local/changan-qiyuan/*.js` 资源条目 —— 旧资源会先被加载，
   把新版本的元素定义盖掉，表现就是「升级了但卡片没变」。

任何一步失败都只记日志，绝不让它拖垮整个集成（车况/控车照常可用）。
"""
from __future__ import annotations

import logging
from pathlib import Path

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.components.lovelace.const import LOVELACE_DATA
from homeassistant.core import HomeAssistant

from .const import (
    CARD_BG_NAME,
    CARD_JS_NAME,
    DOMAIN,
    FRONTEND_URL_PATH,
    INTEGRATION_VERSION,
    LEGACY_CARD_URL_PREFIXES,
)

_LOGGER = logging.getLogger(__name__)

DATA_KEY = f"{DOMAIN}_frontend"
_FLAG_STATIC = "static_registered"
_FLAG_JS = "extra_js_url"
_FLAG_LEGACY = "legacy_resources_cleaned"


def card_js_url() -> str:
    """卡片模块的访问地址（版本号做 query，升级即失效旧缓存）。"""
    return f"{FRONTEND_URL_PATH}/{CARD_JS_NAME}?v={INTEGRATION_VERSION}"


def card_background_url() -> str:
    """卡片默认背景图地址。"""
    return f"{FRONTEND_URL_PATH}/{CARD_BG_NAME}"


async def async_setup_frontend(hass: HomeAssistant) -> None:
    """装载前端资源（每个 HA 进程只做一次，多条目/重载都不会重复注册）。"""
    data = hass.data.setdefault(DATA_KEY, {})
    if not data.get(_FLAG_STATIC):
        await _async_register_static(hass, data)
    if not data.get(_FLAG_JS):
        _inject_card(hass, data)
    if not data.get(_FLAG_LEGACY):
        await _async_drop_legacy_resources(hass)
        data[_FLAG_LEGACY] = True


async def _async_register_static(hass: HomeAssistant, data: dict) -> None:
    directory = Path(__file__).parent / "frontend"
    if not directory.is_dir():
        _LOGGER.warning("缺少前端目录 %s，车辆卡片不会自动加载", directory)
        return
    try:
        await hass.http.async_register_static_paths(
            [StaticPathConfig(FRONTEND_URL_PATH, str(directory), False)]
        )
    except Exception:  # noqa: BLE001 - 前端挂了不该影响集成主体
        _LOGGER.exception("注册卡片静态目录失败（%s）", FRONTEND_URL_PATH)
        return
    data[_FLAG_STATIC] = True
    _LOGGER.debug("卡片静态目录已挂载：%s → %s", FRONTEND_URL_PATH, directory)


def _inject_card(hass: HomeAssistant, data: dict) -> None:
    url = card_js_url()
    try:
        add_extra_js_url(hass, url)
    except Exception:  # noqa: BLE001
        _LOGGER.warning("卡片未能自动注入前端（可手动添加资源 %s）", url, exc_info=True)
        return
    data[_FLAG_JS] = url
    _LOGGER.debug("车辆卡片已注入前端：%s", url)


async def _async_drop_legacy_resources(hass: HomeAssistant) -> None:
    """删除旧版卡片（/local/changan-qiyuan/*.js）的 Lovelace 资源。"""
    lovelace = hass.data.get(LOVELACE_DATA)
    resources = getattr(lovelace, "resources", None)
    if resources is None:
        return
    try:
        await resources.async_get_info()
        items = list(resources.async_items() or [])
    except Exception:  # noqa: BLE001 - YAML 模式或还没加载
        _LOGGER.debug("读取 Lovelace 资源失败，跳过旧卡片清理", exc_info=True)
        return

    removed: list[str] = []
    for item in items:
        url = str(item.get("url") or item.get("url_path") or "")
        if not any(url.startswith(p) for p in LEGACY_CARD_URL_PREFIXES):
            continue
        item_id = item.get("id")
        if not item_id:
            # YAML 模式（ui-lovelace.yaml 的 resources:）改不了，只能提示用户
            _LOGGER.warning(
                "检测到旧卡片资源 %s，但它写在 ui-lovelace.yaml 里，请手动删除这一行", url
            )
            continue
        try:
            await resources.async_delete_item(item_id)
        except Exception:  # noqa: BLE001
            _LOGGER.warning("删除旧卡片资源失败：%s", url, exc_info=True)
            continue
        removed.append(url)

    if not removed:
        return
    _LOGGER.info("已移除旧版卡片资源：%s（卡片改由集成自带）", ", ".join(removed))
    try:
        await hass.services.async_call(
            "persistent_notification",
            "create",
            {
                "title": "长安启源",
                "message": (
                    "车辆卡片已并入集成，不再需要单独安装。\n\n"
                    "已自动移除旧资源：\n"
                    + "\n".join(f"- {u}" for u in removed)
                    + "\n\n浏览器强刷一次（Ctrl+F5）即可看到新版卡片；"
                    "`config/www/changan-qiyuan/` 里的旧文件可以删掉。"
                ),
                "notification_id": "changan_qiyuan_card_merged",
            },
            blocking=False,
        )
    except Exception:  # noqa: BLE001
        _LOGGER.debug("推送卡片合并通知失败", exc_info=True)
