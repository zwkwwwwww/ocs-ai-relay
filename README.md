# ocs-ai-relay

给 [OCS 网课助手](https://docs.ocsjs.com/) 之类只认「题库配置」的用户脚本，接上任意 **OpenAI 兼容**大模型接口的本地中转。

> 一句话：脚本 -> http://127.0.0.1:8787/v1/chat/completions -> 你的一个或多个模型服务。

## 为什么需要它

| 痛点 | 这个中转怎么解决 |
| --- | --- |
| 用户脚本有 @connect 白名单，外部 API 域名被拦 | 中转跑在 127.0.0.1，天然在白名单里 |
| 推理模型偶尔吃掉全部 token，返回空内容 | 自动翻倍 max_tokens 重试，必要时从 reasoning 里兜底提取 |
| 判断题选项是「对/错」，模型却回字母 A/B | 自动识别判断题，把字母映射回选项文字 |
| 模型答不出需要查资料的新题 | Bing 搜索取摘要，作为参考资料二次提问 |
| 手上有多个服务商 / 本地网关，想按模型分流 | 多上游 + 模型路由（精确名与 auto/* 通配）+ 失败自动切换 |
| 想改 key / 模型 / 搜索策略要翻配置文件 | 自带网页控制台，填地址和 Key 就能用 |

## 快速开始

```bash
git clone <repo-url> ocs-ai-relay
cd ocs-ai-relay
node relay.js
```

打开 http://127.0.0.1:8787/ ，在控制台里：

1. 「上游服务」里填地址与 Key（可加多个上游，例如一个直连服务商 + 一个本地网关）
2. 「模型路由」里按模型名分流，例如 auto/* -> 本地网关
3. 「搜索与策略」里选搜索模式：always / fallback / off

点「保存并生效」，再点某个上游的「测试」确认能通。

## 接到 OCS（或任意用户脚本）

在脚本的「题库配置」里新增一项：

```json
[
  {
    "name": "local-relay",
    "type": "GM_xmlhttpRequest",
    "method": "post",
    "url": "http://127.0.0.1:8787/v1/chat/completions",
    "contentType": "json",
    "headers": { "Content-Type": "application/json" },
    "data": {
      "model": "deepseek-flash",
      "temperature": 0,
      "max_tokens": 2048,
      "messages": [
        { "role": "system", "content": "你是网课题库。单选/判断只输出选项字母，多选连写；填空只输出内容，多个空按顺序用 # 分隔。" },
        { "role": "user", "content": "题目：${title}\n选项：${options}" }
      ]
    },
    "handler": "return (res) => ['', String((res && res.choices && res.choices[0] && res.choices[0].message && res.choices[0].message.content) || '').trim(), { tags: [{ text: 'AI', title: '本地中转', color: 'blue' }] }];"
  }
]
```

> handler 必须返回 [问题, 答案, 附加数据] —— 答案在第 2 位，这是 OCS 题库解析器的约定。
> `tags` 里每项必须是 `{ text, title, color }` 对象；直接写字符串 `['AI']` 会让 OCS 显示成 `答案：undefined`。
> 题库面板里应当显示 `local-relay 共 N 个结果`。如果显示的是别的名字（例如 `apigoto-AI`），说明那条旧题库还没删，OCS 不会用到中转。
>
> Key 只需要填在中转的控制台里，脚本的 headers 里不必带 Authorization。

## 多上游与路由

上游是一张表，routes 决定某个 model 走哪个上游：

```json
{
  "providers": {
    "direct": { "upstream": "https://api.example.com", "apiKey": "sk-xxx", "enabled": true },
    "local":  { "upstream": "http://127.0.0.1:3425",  "apiKey": "local", "enabled": true }
  },
  "defaultProvider": "local",
  "routes": [
    { "model": "auto/*",  "provider": "local" },
    { "model": "group/*", "provider": "local" },
    { "model": "deepseek-flash", "provider": "direct" }
  ]
}
```

匹配顺序：精确名 -> 通配符 -> 默认上游。选中的上游失败（网络错误 / 5xx）后，会按顺序自动切到其它启用的上游再试，日志里能看到 provider 字段。

## 控制台

打开 http://127.0.0.1:8787/ ，左侧导航分为五页：

| 页面 | 内容 |
| --- | --- |
| 概览 | 今日答题 / 平均耗时 / 失败尝试 / 运行时长；近 24 小时答题量柱状图；上游健康一览（可一键全部测试）；答题批次；最近答题与最近失败 |
| 上游服务 | 每个上游一张卡片：地址、Key（打码，留空不改）、启用开关、单独测试、删除；底部设默认上游，支持新增 |
| 模型 | 选择答题使用的模型：跟随脚本或强制指定；模型别名、禁用规则（如 `*1017*`）、模型解析测试、上游可用模型列表（一键「使用」） |
| 模型路由 | 规则表可增删改，支持精确名与 auto/* 通配；自带「路由测试」，输入模型名立刻告诉你命中哪个上游 |
| 答题记录 | 关键词 / 类型 / 上游 / 时间范围筛选，分页浏览；点任意一行打开详情抽屉（选项、模型、是否联网、耗时）；一键导出 CSV、清空记录 |
| 设置 | 搜索模式与**搜索后端**（auto / native / bing）、搜索自测、重试次数与退避、最大输出、判断题映射；展示配置文件与数据文件路径 |

右上角「保存配置」一次提交上游、路由与设置；侧边栏可切换深色 / 浅色主题（记在浏览器本地）。

配置保存在项目根目录 config.json（已在 .gitignore 中，不会提交）。保存即生效，无需重启。

## 填空题

OCS 的填空解析只认这几个分隔符：`===` `#` `---` `###` `|` `;` `；`（见 ocsjs `splitAnswer`）。模型常用中文逗号或顿号分隔多空答案，OCS 拆不开就会判定「填空框数量不匹配」。

中转会做两件事：

1. **统一分隔符**：多空答案自动改写成 `#` 连接，例如 `2030，2060` → `2030#2060`；顺便去掉 `答案：`、`**...**`、成对引号。
2. **空数不符时补问**：题目里有 N 个 `____`、答案却拆不出 N 段时（例如 `制度法治`），会追加一条指令要求按空顺序用 `#` 分隔，再重试一次。

单空题不做拆分，只清理多余前缀和引号。相关逻辑在 `lib/judge.js` 的 `countBlanks` / `normalizeCompletion`，测试见 `test/judge.test.js`。

## 换模型

脚本里写死了一个模型名？不用改脚本，在控制台「模型」页就能换：

| 设置 | 作用 |
| --- | --- |
| 模式 = 跟随脚本 | 脚本传什么就用什么（默认） |
| 模式 = 强制 | 不管脚本传什么，一律换成「指定模型」 |
| 模型别名 | 把脚本里的名字映射到别的模型，例如 `deepseek-flash` -> `auto/deepseek-v4.1-flash` |
| 禁用模型 | 命中规则的模型不会被使用，自动换成指定模型；支持 `*1017*` 这类通配 |

> **关于 1017**：`auto/deepseek-v4.1-flash` 这类「路由组」内部可能仍把请求分给 1017 版上游（日志里表现为 403 LobsterAI）。只禁用模型名拦不住组内路由，最稳的做法是用「强制」模式直接选一个具体模型，例如 `workbuddy/deepseek-v4.1-flash` 或 `trae-cn/deepseek-v4.1-flash`。

解析顺序：别名 -> 强制模式 -> 禁用规则兜底。控制台的「模型解析测试」会直接显示「脚本传 X → 实际用 Y」，`GET /api/routes/resolve?model=X` 返回同样的信息；`GET /api/models` 列出各上游可用模型并标记是否被禁用。

## 搜索后端

| 后端 | 行为 |
| --- | --- |
| auto（默认） | 先让上游用原生 web_search 检索，拿不到引用再退回 Bing 抓取 |
| native | 只用上游原生 web_search，失败就不搜 |
| bing | 只用 Bing 抓取摘要（不依赖上游能力） |

原生搜索走 `/v1/responses`（失败再试 `/v1/chat/completions`）并带 `tools:[{type:"web_search"}]`，解析 `annotations` / `citations` 作为参考资料。日志里会记录本次用的是哪种后端（`searchBackend`）。

## 答题记录

每答完一道题，中转会往 history.jsonl 追加一条结构化记录：

```json
{"ts":"2026-11-23T09:40:00.000Z","type":"judgement","question":"题目：光速比声速快。（）\n选项：对\n错","options":["对","错"],"answer":"对","provider":"magpie","model":"auto/*","searched":true,"judgementMapped":true,"ms":3900}
```

- type 由选项自动推断：judgement / choice / completion
- 记录只在本机，history.jsonl 与 history.csv 都已加入 .gitignore
- 控制台「答题记录」页可筛选、分页、查看详情（点行打开抽屉），点「导出 CSV」下载全量（带 BOM，Excel 打开中文不乱码）
- 「概览」页的**答题批次**按空闲间隔切分（默认 10 分钟）：每批显示时间段、题数、平均耗时、主要上游、触发联网次数。接口：`GET /api/batches?gap=600000&limit=10`
- 每批右侧有「导出」按钮，只下载这一批的 CSV（后端按 `from` / `to` 时间范围筛选，文件名形如 `ocs-ai-relay-batch-20261125-0040-0110.csv`）

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | /v1/chat/completions | OpenAI 兼容入口 |
| GET | /health | 健康检查（含上游列表） |
| GET | /api/config | 读取配置（Key 打码） |
| POST | /api/config | 更新配置（Key 传空则保留原值） |
| POST | /api/test | 测试指定上游，可传 {"provider":"local"} |
| GET | /api/stats | 汇总统计 |
| GET | /api/logs?n=50 | 最近请求明细（排障日志） |
| GET | /api/history?n=50&offset=0&q=&type=&provider=&since=&until= | 答题记录（支持筛选与分页，返回 total） |
| POST | /api/history/clear | 清空答题记录 |
| GET | /api/history.csv?n=5000 | 答题记录 CSV 下载 |
| GET | /api/history.csv?from=&to=&q=&type=&provider= | 按批次 / 条件导出 CSV（from/to 接受 ISO 或毫秒） |
| GET | /api/overview | 概览聚合（今日、24 小时桶、上游统计、最近失败） |
| GET | /api/routes/resolve?model=auto/x | 查询模型会改写成什么、命中哪个上游 |
| GET | /api/models?provider=magpie | 列出上游可用模型（含是否被禁用） |
| GET | /api/batches?gap=600000&limit=10 | 答题批次统计（按空闲间隔切分） |
| POST | /api/providers/test-all | 依次测试所有启用上游 |
| GET | /search?q=... | 手动试搜索 |

## 安全

- 默认只监听 127.0.0.1，不要把它暴露到公网。
- Key 以明文存于本机 config.json，请勿提交、勿分享。
- 搜索摘要来自第三方搜索引擎，属于不可信内容，仅作参考资料。

## 测试

```bash
npm test
```

测试会启动假的模型上游，覆盖：配置读写与旧格式迁移、模型路由、上游故障转移、判断题映射、reasoning 兜底、HTML 解析与搜索缓存。

## License

[MIT](./LICENSE)
