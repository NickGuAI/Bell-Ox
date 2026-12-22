"""Secret formats the memory checkers reject.

Written for OxBell from public token formats. Both memory checkers load
``SECRET_PATTERNS`` from this bundled file beside their skill folders.
ASCII word boundaries match the native JavaScript loader, including tokens
adjacent to non-ASCII prose.
"""

from __future__ import annotations

import re

SECRET_PATTERNS: list[re.Pattern[str]] = [
    re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b", re.ASCII),
    re.compile(r"aws_secret_access_key\s*[=:]\s*['\"]?[A-Za-z0-9/+=]{40}", re.IGNORECASE),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{36,255}\b", re.ASCII),
    re.compile(r"\bgithub_pat_[A-Za-z0-9_]{22,255}\b", re.ASCII),
    re.compile(r"\bsk-(?:ant-|proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}", re.ASCII),
    re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b", re.ASCII),
    re.compile(r"\bGOCSPX-[A-Za-z0-9_-]{28}\b", re.ASCII),
    re.compile(r"\bya29\.[0-9A-Za-z_-]{20,}", re.ASCII),
    re.compile(r"\bxox[abeprs]-[A-Za-z0-9-]{10,}", re.ASCII),
    re.compile(r"https://hooks\.slack\.com/services/[A-Za-z0-9/_-]{20,}"),
    re.compile(r"\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b", re.ASCII),
    re.compile(r"\bnpm_[A-Za-z0-9]{36}\b", re.ASCII),
    re.compile(r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----"),
    re.compile(r"(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|authorization)[\"']?\s*[:=]\s*[\"']?[^\s\"',}]+", re.IGNORECASE),
    re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}", re.ASCII),
]
