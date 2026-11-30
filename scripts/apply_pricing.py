#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
按「官方价 × 0.2」写入非 GPT 模型定价。

换算：官方价（元/百万 tokens）× 0.2 × 1000 = 本站原始单位（即 × 200）。
数据来源与逐条依据见 PRICING_2026-11-30.md。

不配价的模型（见文档第 2 节）：图像/视频生成、free、以及官方无 API 价的 GLM-5.4。
"""

import json
import os
import subprocess
import sys

BASE = "https://one-api-workers.ymmhl91.workers.dev"

# 红线：token 只从环境读，绝不写进文件（2026-11-28 曾因明文 token 被 GitHub 拦截）
TOKEN = os.environ.get("ADMIN_TOKEN", "")
if not TOKEN:
    print("错误：需要环境变量 ADMIN_TOKEN")
    sys.exit(2)

RATE = 0.2          # 用户要求：官方价的 0.2 倍
YUAN_PER_M = 1000   # 1 元/M token = 1000 原始单位

def raw(yuan_per_million):
    """元/百万 tokens → 本站原始单位，按 0.2 倍定价。"""
    return round(yuan_per_million * RATE * YUAN_PER_M)

# (模型名, 官方 input, 官方 output, 官方 cache_read, 官方 cache_write)
# 单位：元/百万 tokens。None 表示官方未公开 / 不适用。
CATALOG = [
    # ---- 智谱 ----
    ("trae-cn/glm-5.3",              8.0,   28.0,  2.0,    None),
    ("trae-cn/glm-5.3-flash",        0.8,    2.8,  0.23,   None),
    ("trae-cn/glm-5.3-flashx",       2.0,    7.0,  0.57,   None),
    ("codebuddy-cn/glm-5.3-flash",   0.8,    2.8,  0.23,   None),
    ("loomy/GLM-5.3-Flash",          0.8,    2.8,  0.23,   None),
    # GLM-5.4 官方 API 未开放，不配

    # ---- Kimi（无峰谷，cache_write 为 5min 档）----
    ("trae-cn/kimi-k3.1-pro",            13.0,  68.0,  1.30,  13.0),
    ("trae-cn/kimi-k3.1-pro-highspeed",  26.0, 136.0,  1.30,  26.0),
    ("codebuddy-cn/kimi-k3.1-pro",       13.0,  68.0,  1.30,  13.0),

    # ---- DeepSeek V4.1 Flash（取峰价，已按 6.663913 换成人民币）----
    ("trae-cn/deepseek-v4.1-flash",       1.9992, 7.9967, 0.03998, 1.9992),
    ("codebuddy-cn/deepseek-v4.1-flash",  1.9992, 7.9967, 0.03998, 1.9992),
    ("loomy/DeepSeek-V4.1-Flash",         1.9992, 7.9967, 0.03998, 1.9992),
    ("loomy/deepseek-v4-flash-1017",      1.9992, 7.9967, 0.03998, 1.9992),

    # ---- MiniMax（标准档）----
    ("trae-cn/minimax-m3.1-flash",        1.00, 4.00, 0.10, None),
    ("codebuddy-cn/minimax-m3.1-flash",   1.00, 4.00, 0.10, None),

    # ---- 小米 MiMo ----
    ("codebuddy-cn/mimo-v2.6-pro",        3.00, 6.00, 0.025, None),

    # ---- 阿里 Qwen（cache_read 官方未公开，留空）----
    ("trae-cn/qwen4-max",                10.0, 30.0, None, None),
    ("loomy/qwen3.8-flash",              0.8,   2.7, None, None),
]

def build_pricing(catalog):
    out = {}
    for name, inp, outp, cread, cwrite in catalog:
        entry = {"billingMode": "volume"}
        entry["input"] = raw(inp)
        entry["output"] = raw(outp)
        if cread is not None:
            entry["cache_read"] = raw(cread)
        if cwrite is not None:
            entry["cache_write"] = raw(cwrite)
        out[name] = entry
    return out

def main():
    new = build_pricing(CATALOG)

    # 1. 读出已有配置（保留 gpt 系，不覆盖）
    got = subprocess.run(
        ["curl", "-s", "-H", f"x-admin-token: {TOKEN}", f"{BASE}/api/admin/pricing"],
        capture_output=True, text=True,
    )
    existing = json.loads(got.stdout)["data"]
    print(f"[1] 线上现有 {len(existing)} 条配置（应含 4 个 gpt 系）")

    gpt_keys = [k for k in existing if k.startswith("gpt-")]
    print(f"    gpt 系: {gpt_keys}")

    # 2. 合并：已有 gpt 系原样保留，其余用新算的
    merged = dict(existing)
    for k, v in new.items():
        merged[k] = v

    print(f"[2] 合并后共 {len(merged)} 条（新增/更新 {len(new)} 条非 gpt）")

    # 3. 写回
    payload = json.dumps(merged)
    post = subprocess.run(
        ["curl", "-s", "-X", "POST",
         "-H", f"x-admin-token: {TOKEN}",
         "-H", "Content-Type: application/json",
         "-d", payload,
         f"{BASE}/api/admin/pricing"],
        capture_output=True, text=True,
    )
    print(f"[3] 写入响应: {post.stdout[:200]}")

    # 4. 读回核对
    verify = subprocess.run(
        ["curl", "-s", "-H", f"x-admin-token: {TOKEN}", f"{BASE}/api/admin/pricing"],
        capture_output=True, text=True,
    )
    saved = json.loads(verify.stdout)["data"]
    print(f"[4] 读回 {len(saved)} 条")

    missing = [k for k in new if k not in saved]
    if missing:
        print(f"    !! 未写入: {missing}")
        return 1

    # 抽样核对换算值
    print("\n[5] 抽样核对（官方价 → 本站原始单位）")
    for name, inp, outp, cread, _ in CATALOG[:5]:
        got_in = saved[name]["input"]
        expect = raw(inp)
        flag = "OK" if got_in == expect else "MISMATCH"
        print(f"    {name:36s} 输入 {got_in:>6} (期望 {expect:>6}) [{flag}]")

    return 0

if __name__ == "__main__":
    sys.exit(main())