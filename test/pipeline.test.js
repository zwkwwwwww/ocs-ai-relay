"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { answerQuestion } = require("../lib/pipeline");
const { createSearchCache } = require("../lib/search");
const { normalize } = require("../lib/config");

test("native backend searches via provider web_search and re-asks with references", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push(url);
    if (url.indexOf("/v1/responses") >= 0) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          output: [{ type: "message", content: [{ type: "output_text", text: "答案", annotations: [{ url: "https://example.com", title: "来源 A", text: "摘要 A" }] }] }]
        })
      };
    }
    const body = JSON.parse(options.body);
    const hasReferences = JSON.stringify(body.messages).indexOf("网络参考资料") >= 0;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { role: "assistant", content: hasReferences ? "C" : "B" }, finish_reason: "stop" }] })
    };
  };

  const config = normalize({
    providers: { stub: { upstream: "http://stub.local" } },
    defaultProvider: "stub",
    search: { mode: "always", backend: "native", topN: 2 },
    judgementMap: false
  });

  const result = await answerQuestion({
    payload: { model: "auto/x", messages: [{ role: "user", content: "题目：哪个选项正确？\n选项：A. 甲\nB. 乙\nC. 丙" }] },
    config,
    searchCache: createSearchCache({}),
    fetchImpl,
    log: () => {}
  });

  assert.equal(result.meta.searchBackend, "native");
  assert.equal(result.obj.choices[0].message.content, "C");
  assert.ok(calls.some((url) => url.indexOf("/v1/responses") >= 0));
  assert.equal(calls.filter((url) => url.indexOf("/v1/chat/completions") >= 0).length, 2);
});

test("bing backend is skipped when mode is off", async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { role: "assistant", content: "B" }, finish_reason: "stop" }] }) };
  };
  const config = normalize({
    providers: { stub: { upstream: "http://stub.local" } },
    defaultProvider: "stub",
    search: { mode: "off", backend: "auto" },
    judgementMap: false
  });
  const result = await answerQuestion({
    payload: { model: "m", messages: [{ role: "user", content: "题目：x" }] },
    config,
    searchCache: createSearchCache({}),
    fetchImpl,
    log: () => {}
  });
  assert.equal(result.meta.searched, false);
  assert.equal(urls.length, 1);
});

test("rewrites the requested model before calling upstream", async () => {
  const seen = [];
  const fetchImpl = async (url, options) => {
    if (url.indexOf("/v1/responses") >= 0) return { ok: false, status: 404, text: async () => "{}" };
    seen.push(JSON.parse(options.body).model);
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { role: "assistant", content: "B" }, finish_reason: "stop" }] }) };
  };
  const config = normalize({
    providers: { stub: { upstream: "http://stub.local" } },
    defaultProvider: "stub",
    modelAliases: { "deepseek-flash": "auto/deepseek-v4.1-flash" },
    modelBlocklist: ["*1017*"],
    search: { mode: "off" }
  });
  const result = await answerQuestion({
    payload: { model: "deepseek-flash", messages: [{ role: "user", content: "题目：x" }] },
    config,
    searchCache: createSearchCache({}),
    fetchImpl,
    log: () => {}
  });
  assert.equal(result.meta.modelRequested, "deepseek-flash");
  assert.equal(result.meta.model, "auto/deepseek-v4.1-flash");
  assert.ok(seen.every((model) => model === "auto/deepseek-v4.1-flash"));
});

test("retries multi-blank questions until the answer splits into the right number of parts", async () => {
  let calls = 0;
  const bodies = [];
  const fetchImpl = async (url, options) => {
    if (url.indexOf("/v1/responses") >= 0) return { ok: false, status: 404, text: async () => "{}" };
    const body = JSON.parse(options.body);
    bodies.push(body);
    calls += 1;
    const content = calls === 1 ? "制度法治" : "制度#法治";
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }) };
  };
  const config = normalize({ providers: { stub: { upstream: "http://stub.local" } }, defaultProvider: "stub", search: { mode: "off" }, judgementMap: false });
  const result = await answerQuestion({
    payload: { model: "m", messages: [{ role: "user", content: "题目：用最严格____最严密____保护环境。" }] },
    config, searchCache: createSearchCache({}), fetchImpl, log: () => {}
  });
  assert.equal(bodies.length, 2);
  assert.ok(JSON.stringify(bodies[1].messages).indexOf("空格") >= 0);
  assert.equal(result.obj.choices[0].message.content, "制度 法治");
});

test("does not retry non-retryable 4xx and fails over immediately", async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    if (url.indexOf("/v1/responses") >= 0) return { ok: false, status: 404, text: async () => "{}" };
    seen.push(url);
    if (url.indexOf("bad.local") >= 0) return { ok: false, status: 403, text: async () => JSON.stringify({ error: { message: "forbidden" } }) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { role: "assistant", content: "B" }, finish_reason: "stop" }] }) };
  };
  const config = normalize({
    providers: { bad: { upstream: "http://bad.local" }, good: { upstream: "http://good.local" } },
    defaultProvider: "bad",
    retry: { attempts: 3, backoffMs: 10 },
    search: { mode: "off" }
  });
  const result = await answerQuestion({
    payload: { model: "m", messages: [{ role: "user", content: "题目：x" }] },
    config, searchCache: createSearchCache({}), fetchImpl, log: () => {}
  });
  assert.equal(seen.filter((u) => u.indexOf("bad.local") >= 0).length, 1);
  assert.equal(result.obj.choices[0].message.content, "B");
  assert.equal(result.meta.provider, "good");
});
