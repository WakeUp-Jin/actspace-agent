# 凭据的作用域与路由：秘密、引用、计费与用途分离

合并自两篇：多凭据模型路由要拆开秘密/引用/计费、供应商账户状态需要按用途分离凭据。实现入口见 `packages/settings/settings/src/secrets.ts`、`packages/llm/llm-service/src/credential-port.ts`。

## 1. 同一供应商多把 Key：三层结构

早期实现按供应商默认 Key 和 `credentialId` 选择额外凭据。现在用连接区分同一供应商的不同端点和密钥。排查串用时，沿三层逐一确认。

1. **秘密**。服务单独保存 `secrets.json`，内容为明文。界面可录入新值，既有值只显示配置状态。文件权限和备份边界见[安全约束](../../SECURITY.md)。
2. **选择**。服务用 `connectionId` 定位连接。只看供应商、显示名或模型名，无法判断请求使用哪把密钥。变更连接前检查所有用途和默认项，见[模型连接](../../design-docs/model-context/agent-multi-provider-llm.md)。
3. **计费**。计费策略可以改变，每次请求应保留当时实际可用的价格和币种依据。缺价、估价和历史快照不能混用，见[目录与费用](../../design-docs/model-context/agent-model-catalog-and-usage-cost.md)。

## 2. 同一供应商的不同用途：runtime 凭据 vs 账户凭据

“执行模型请求”和“读取账户级账单/credits”看似同属一家，权限与安全边界却不同：

```text
Provider ├─ runtime credential → 模型请求 / 连接测试 / 目录
         └─ account credential → 账户余额 / 账单 / 管理 API
```

早期接入曾把单把 Key 的限额与账户余额混淆。排查时先看权限范围、数据来源和采集时间，再决定界面标签。账户查询失败不能推断余额为零，本机历史用量也无法推出远端可用余额。

## 自检

1. 模型配置里有没有任何明文 Key 或复制的倍率？找不到绑定凭据时会失败还是回退？
2. 供应商的“余额”若实际是 Key 限额，UI 还能叫账户余额吗？新增一种账户状态要改多少个业务页面？
3. 账户请求失败后，UI 区分“未配置”、“暂时失败”、“真实余额为零”了吗？
4. 连接已存在、已有密钥、模型可用这三个状态能否分辨？

来源：`docs/histories/2026-07/20260727-2321-duckcoding-multi-key-model-catalog.md`、`docs/histories/2026-07/20260725-2130-provider-balance-cards.md`。
