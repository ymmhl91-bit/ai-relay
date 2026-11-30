#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
补齐非 GPT 模型的「缓存读取价」。

背景（BILLING_UNIT_FINDINGS.md）：
  1. 单位：rate = 元/百万token × 1000。页面显示 rate/1000 元/M。
  2. cached_tokens 的语义是「命中缓存、已读取的 prompt token」，
     所以只有 cache_read 才是对应的价，cache_write 不参与。
  3. resolveCacheRate 已修：只填 cache_read 时按原值生效，不再 ×0.7、
     也不再被"同值代入"稀释。

定价口径：官方缓存读价 × 0.2（用户要求）× 1000 = rate
  例：GLM-5.3 官方读 2 元/M → 2 × 0.2 × 1000 = 400

不写 cache_write 的理由：
  写入价通常是读价的 10~100 倍。若两侧都填，公式会折中
  (write+read)/2*0.7，缓存单价会被抬到接近写入价，
  与「命中缓存应该更便宜」的常识相反，也和官方读价对不上。
"""

import json
import os
import subprocess
import sys

BASE = "https://one-api-workers.ymmhl91.workers.dev"

TOKEN = os.environ.get("ADMIN_TOKEN", "")
if not TOKEN:
    print("错误：需要环境变量 ADMIN_TOKEN")
    sys.exit(2)

RATE_MULTIPLIER = 0.2
YUAN_PER_M = 1000

# (模型名, 官方 cache_read 元/M)
# 官方未公开缓存价的一律不列（qwen4-max / qwen3.8-flash）
CACHE_READ_CATALOG = [
    # 智谱 https://open.bigmodel.cn/pricing
    ("trae-cn/glm-5.3",             2.00),
    ("trae-cn/glm-5.3-flash",       0.23),
    ("trae-cn/glm-5.3-flashx",      0.57),
    ("codebuddy-cn/glm-5.3-flash",  0.23),
    ("loomy/GLM-5.3-Flash",         0.23),

    # Kimi https://platform.moonshot.cn/docs/pricing/chat
    # highspeed 的缓存命中价与标准版同为 1.30
    ("trae-cn/kimi-k3.1-pro",            1.30),
    ("trae-cn/kimi-k3.1-pro-highspeed",  1.30),
    ("codebuddy-cn/kimi-k3.1-pro",       1.30),

    # DeepSeek https://api-docs.deepseek.com/quick_start/pricing
    # 取峰价 $0.006 × 6.663913 = ¥0.03998
    ("trae-cn/deepseek-v4.1-flash",      0.03998),
    ("codebuddy-cn/deepseek-v4.1-flash", 0.03998),
    ("loomy/DeepSeek-V4.1-Flash",        0.03998),
    ("loomy/deepseek-v4-flash-1017",     0.03998),

    # MiniMax https://platform.minimax.cn/docs/pricing/overview
    ("trae-cn/minimax-m3.1-flash",       0.10),
    ("codebuddy-cn/minimax-m3.1-flash",  0.10),

    # MiMo https://platform.xiaomimimo.com/docs/price
    ("codebuddy-cn/mimo-v2.6-pro",       0.025),
]


def to_rate(yuan_per_million: float) -> int:
    """官方元/M → 本站 rate（= 元/M × 1000）；rate 本身不做 0.2 缩放以外的事。"""
    return round(yuan_per_million * RATE_MULTIPLIER * YUAN_PER_M)


def fetch():
    r = subprocess.run(
        ["curl", "-s", "-H", f"x-admin-token: {TOKEN}", f"{BASE}/api/admin/pricing"],
        capture_output=True, text=True, timeout=30,
    )
    return json.loads(r.stdout)["data"]


def post(config):
    payload = json.dumps(config)
    r = subprocess.run(
        ["curl", "-s", "-X", "POST",
         "-H", f"x-admin-token: {TOKEN}",
         "-H", "Content-Type: application/json",
         "-d", payload,
         f"{BASE}/api/admin/pricing"],
        capture_output=True, text=True, timeout=30,
    )
    return r.stdout


def main():
    current = fetch()
    print(f"[1] 线上现有 {len(current)} 条")

    PATHS = os.path.join(os.path.dirname(__file__), "..", "relay3_pricing_backup.json")
    with open(PATHS, "w", encoding="utf-8") as f:
        json.dump(current, f, ensure_ascii=False, indent=2)
    print(f"    已备份到 {PATHS}")

    merged = {}
    for model, entry in current.items():
        merged[model] = dict(entry)

    written = 0
    skipped = []
    for model, official_read in CACHE_READ_CATALOG:
        if model not in merged:
            skipped.append((model, "线上无此配置"))
            continue
        merged[model]["cache_read"] = to_rate(official_read)
        merged[model].pop("cache_write", None)  # 保证只按读价
        written += 1

    print(f"[2] 将写入 {written} 条 cache_read；跳过 {len(skipped)} 条")
    for m, why in skipped:
        print(f"    skip {m}: {why}")

    resp = post(merged)
    print(f"[3] 写入响应: {resp[:160]}")

    after = fetch()
    print(f"[4] 读回 {len(after)} 条")

    print("\n[5] 逐条核对（rate → 元/M，应等于官方读价 × 0.2）")
    ok = 0
    bad = []
    for model, official_read in CACHE_READ_CATALOG:
        entry = after.get(model) or {}
        got = entry.get("cache_read")
        expect = to_rate(official_read)
        target_yuan = official_read * RATE_MULTIPLIER
        if got == expect:
            ok += 1
            print(f"    OK   {model:34s} rate={got:<6} -> {got/1000:.4f} 元/M (目标 {target_yuan:.4f})")
        else:
            bad.append(model)
            print(f"    BAD  {model:34s} rate={got} 期望 {expect}")

    print(f"\n[6] {ok}/{len(CACHE_READ_CATALOG)} 正确")
    if bad:
        print(f"    异常：{bad}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())