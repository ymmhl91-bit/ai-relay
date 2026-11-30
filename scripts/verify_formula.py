STEP = []


def check(label, ok, detail=""):
    STEP.append((label, ok, detail))
    print(("PASS  " if ok else "FAIL  ") + label + ("   " + detail if detail else ""))


RAW_PER_YUAN = 1_000_000_000  # 1 元 = 1e9 raw（STAGE4 契约明文）

# ---------------------------------------------------------------
# 事实 1：展示层 raw / 1000 = 元/M   (src/user/models_api.ts:48)
# 事实 2：管理员定价页直接显示 raw，文案写 "/ 1M tokens"
#   => 产品口径：库里的数字 = 元/M × 1000
# ---------------------------------------------------------------

rate = 180          # gpt-6.1-sol 库中值
print("库中 rate =", rate)
print("展示层还原 = %.6f 元/M （官方 sol 输入价 0.18）" % (rate / 1000))
print()

def raw_to_yuan(raw):
    return raw / RAW_PER_YUAN

def cost_old(tokens, rate):   # 现状：tokens * rate * 1000
    return tokens * rate * 1000

def cost_new(tokens, rate):   # 候选：tokens * rate
    return tokens * rate

def yuan_per_million(cost_fn):
    return raw_to_yuan(cost_fn(1_000_000, rate))

print("--- 1M tokens 花多少钱 ---")
print("现状公式   : %.4f 元/M" % yuan_per_million(cost_old))
print("候选公式   : %.6f 元/M" % yuan_per_million(cost_new))
print("产品口径   : %.6f 元/M" % (rate / 1000))
print()

check("候选公式与产品口径一致", abs(yuan_per_million(cost_new) - rate / 1000) < 1e-9)
check("现状公式整整高 1000 倍", abs(yuan_per_million(cost_old) / (rate / 1000) - 1000) < 1e-6)
print()

print("--- 真实日志 id=4 用新公式重算 ---")
p, c = 4387, 14
new_raw = cost_new(p, 180) + cost_new(c, 4000)
old_raw = cost_old(p, 180) + cost_old(c, 4000)
print("现状 costRaw = %d  -> %.6f 元" % (old_raw, raw_to_yuan(old_raw)))
print("新   costRaw = %d  -> %.6f 元" % (new_raw, raw_to_yuan(new_raw)))
print("新公式下这次请求花费 %.6f 元，符合 0.18 元/M 的量级" % raw_to_yuan(new_raw))
check("新公式金额落在合理量级(<0.01元)", raw_to_yuan(new_raw) < 0.01)
print()

print("--- 余额感受度 ---")
print("5 元额度 = %d raw" % (5 * RAW_PER_YUAN))
print("现状公式下一次 4k token 请求 = %.4f 元 -> 约 %.0f 次就烧光 5 元"
      % (raw_to_yuan(old_raw), 5 / raw_to_yuan(old_raw)))
print("新公式下一次 4k token 请求   = %.6f 元 -> 约 %.0f 次用掉 5 元"
      % (raw_to_yuan(new_raw), 5 / raw_to_yuan(new_raw)))

print()
print("=== %d/%d PASS ===" % (sum(1 for _, ok, _ in STEP if ok), len(STEP)))