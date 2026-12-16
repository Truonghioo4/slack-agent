import logging

from .tidy import PLATFORMS, tidy

logger = logging.getLogger(__name__)


def _transform(response_text: str = "", platform: str = "", **_):
    if (platform or "").lower() not in PLATFORMS:
        return None
    try:
        out = tidy(response_text)
        return out if out and out != response_text else None
    except Exception as e:  # không bao giờ làm mất câu trả lời vì lỗi dọn dẹp
        logger.warning("tidy-replies lỗi, gửi nguyên bản: %s", e)
        return None


def register(ctx) -> None:
    ctx.register_hook("transform_llm_output", _transform)
