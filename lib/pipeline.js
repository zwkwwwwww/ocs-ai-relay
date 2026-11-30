"use strict";
const { mapJudgementAnswer, lastLetter, parseOptions, normalizeCompletion, countBlanks, COMPLETION_SEPARATORS } = require("./judge");
const { callModel } = require("./model");
const { searchBing, nativeSearch } = require("./search");
const { providerOrder, effectiveModel } = require("./config");

const UNCERTAIN = /不确定|无法确定|无法回答|无法判断|无法确认|无法获取|不知道|没有找到|抱歉|无法提供|无法得知|不清楚/;
const NEED_SEARCH = /最新|最近|今年|今日|目前|现在|截至|20\d\d|新闻|政策|发布|版本|价格|股价|天气|获奖|名单|排名/;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function questionOf(payload) {
  const messages = (payload && payload.messages) || [];
  const user = [...messages].reverse().find((message) => message && message.role === "user");
  return user ? String(user.content || "") : "";
}

function contentOf(obj) {
  return String((obj && obj.choices && obj.choices[0] && obj.choices[0].message && obj.choices[0].message.content) || "");
}

function reasoningOf(obj) {
  return String((obj && obj.choices && obj.choices[0] && obj.choices[0].message && obj.choices[0].message.reasoning_content) || "");
}

function finishOf(obj) {
  return String((obj && obj.choices && obj.choices[0] && obj.choices[0].finish_reason) || "");
}

function stripQuestion(question) {
  return String(question || "")
    .replace(/题目[:：]\s*/, "")
    .replace(/选项[:：][\s\S]*$/, "")
    .slice(0, 120)
    .trim();
}

function withReferences(payload, references) {
  const messages = Array.isArray(payload.messages) ? payload.messages.slice() : [];
  const index = messages.map((message) => message && message.role).lastIndexOf("user");
  if (index >= 0) {
    messages[index] = Object.assign({}, messages[index], {
      content: String(messages[index].content) + "\n\n【网络参考资料】（可能不准确，仅作核对，仍需按题目要求作答）\n" + references
    });
  }
  return Object.assign({}, payload, { messages, temperature: 0 });
}

function completionParts(answer, extraSeparator) {
  const text = String(answer || "").trim();
  if (!text) return [];
  const candidates = COMPLETION_SEPARATORS.slice();
  if (extraSeparator && String(extraSeparator).trim()) candidates.push(String(extraSeparator));
  for (const separator of candidates) {
    const parts = text.split(separator).map((part) => part.trim()).filter(Boolean);
    if (parts.length > 1) return parts;
  }
  return [text];
}

// 填空题：没有选项时，把答案整理成 OCS 能拆开的格式（多空用 # 连接）
function applyCompletion(question, result, config) {
  const options = parseOptions(question);
  if (options.length > 0) return { content: contentOf(result.obj), applied: false };
  const content = contentOf(result.obj);
  const normalized = normalizeCompletion(question, content, String((config && config.completionSeparator) || " "));
  if (normalized && normalized !== content && result.obj && result.obj.choices && result.obj.choices[0] && result.obj.choices[0].message) {
    result.obj.choices[0].message.content = normalized;
    result.text = JSON.stringify(result.obj);
    return { content: normalized, applied: true };
  }
  return { content: content, applied: false };
}

function applyJudgement(question, result) {
  const content = contentOf(result.obj);
  const mapped = mapJudgementAnswer(question, content);
  if (result.obj && mapped !== content && result.obj.choices && result.obj.choices[0] && result.obj.choices[0].message) {
    result.obj.choices[0].message.content = mapped;
    result.text = JSON.stringify(result.obj);
    return { content: mapped, mapped: true };
  }
  return { content, mapped: false };
}

function shouldSearch(config, question, answer) {
  const mode = config.search.mode;
  if (mode === "off") return false;
  if (mode === "always") return true;
  return UNCERTAIN.test(answer) || NEED_SEARCH.test(question) || answer.trim().length > 40;
}

async function answerQuestion(options) {
  const payload = options.payload;
  const authHeader = options.authHeader;
  const config = options.config;
  const searchCache = options.searchCache;
  const fetchImpl = options.fetchImpl;
  const log = options.log || (() => {});
  const startedAt = Date.now();
  const question = questionOf(payload);
  const requestedModel = String((payload && payload.model) || "").trim();
  // 别名 / 强制模式 / 屏蔽规则（例如 1017 组）都在这里收敛成实际模型名
  const model = effectiveModel(config, requestedModel);
  const baseMax = Number(payload && payload.max_tokens) || Number(config.maxTokens) || 1024;
  const blankCount = countBlanks(question);
  const hasOptionsForHint = parseOptions(question).length > 0;
  // 多空填空题：从一开始就给出格式与顺序要求（模型偶尔会漏空或颠倒顺序）
  const basePayload = blankCount >= 2 && !hasOptionsForHint
    ? Object.assign({}, payload, {
        messages: [{ role: "system", content: "本题有 " + blankCount + " 个空，请严格按照从左到右的顺序给出每个空的答案，用 # 分隔，只输出答案本身。" }].concat(payload.messages || [])
      })
    : payload;
  const attempts = Math.max(1, Number(config.retry.attempts) || 3);
  const order = providerOrder(config, model);

  let last = null;
  let ok = false;
  let attemptsUsed = 0;
  let providerUsed = "";

  for (const providerName of order) {
    const provider = config.providers[providerName];
    if (!provider || provider.enabled === false) continue;
    providerUsed = providerName;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      attemptsUsed += 1;
      const requestPayload = attempt === 1
        ? Object.assign({}, basePayload, { model })
        : Object.assign({}, basePayload, {
            model,
            max_tokens: Math.min(8192, Math.max(1024, baseMax) * 2),
            temperature: 0
          });
      const result = await callModel(provider, requestPayload, authHeader, { fetchImpl });
      last = result;
      const content = contentOf(result.obj);
      const reasoning = reasoningOf(result.obj);
      ok = result.status === 200 && content.trim().length > 0;
      log({
        provider: providerName,
        model,
        attempt,
        status: result.status,
        finish: finishOf(result.obj),
        ok,
        ms: Date.now() - startedAt,
        q: question.slice(0, 160),
        content: content.slice(0, 120),
        reasoningLen: reasoning.length
      });
      if (ok) break;
      if (result.status === 200 && !content.trim() && reasoning) {
        const guess = lastLetter(reasoning);
        if (guess) {
          result.obj.choices[0].message.content = guess;
          result.text = JSON.stringify(result.obj);
          ok = true;
          log({ provider: providerName, attempt, salvaged: guess, ok: true, ms: Date.now() - startedAt });
          break;
        }
      }
      const statusCode = Number(result.status) || 0;
      const retryable = !(statusCode >= 400 && statusCode < 500 && statusCode !== 408 && statusCode !== 429);
      if (!retryable) {
        log({ provider: providerName, attempt, status: statusCode, giveUpRetry: true, ok: false, ms: Date.now() - startedAt });
        break;
      }
      if (attempt < attempts) await sleep(Math.max(0, Number(config.retry.backoffMs) || 0) * attempt);
    }
    if (ok) break;
    if (order.indexOf(providerName) < order.length - 1) {
      log({ provider: providerName, fallback: true, note: "provider exhausted, trying next", ms: Date.now() - startedAt });
    }
  }

  let mappedJudgement = false;
  if (ok && config.judgementMap) {
    const outcome = applyJudgement(question, last);
    mappedJudgement = outcome.mapped;
    if (outcome.mapped) log({ provider: providerUsed, mappedJudgement: outcome.content, ok: true, ms: Date.now() - startedAt });
  }

  let normalizedCompletion = false;
  const blanks = countBlanks(question);
  const hasOptions = parseOptions(question).length > 0;
  if (ok && last) {
    const outcome = applyCompletion(question, last, config);
    normalizedCompletion = outcome.applied;
    if (outcome.applied) log({ provider: providerUsed, normalizedCompletion: outcome.content.slice(0, 120), ok: true, ms: Date.now() - startedAt });
  }

  // 多空填空但答案拆不出对应份数（例如“制度法治”），补问一次，明确要求用 # 分隔
  if (ok && last && blanks >= 2 && !hasOptions) {
    const current = contentOf(last.obj);
    const parts = completionParts(current, String((config && config.completionSeparator) || " "));
    if (parts.length !== blanks) {
      try {
        const retryPayload = Object.assign({}, basePayload, {
          model: model,
          temperature: 0,
          max_tokens: Math.min(16384, Math.max(4096, baseMax * 2)),
          messages: (payload.messages || []).concat([
            { role: "user", content: "这道填空题共有 " + blanks + " 个空，请按空顺序只输出答案，每个空之间用 " + (String((config && config.completionSeparator) || " ") === " " ? "空格" : String((config && config.completionSeparator) || " ")) + " 分隔，不要解释、不要重复题目。" }
          ])
        });
        const retry = await callModel(config.providers[providerUsed], retryPayload, authHeader, { fetchImpl });
        const retryContent = contentOf(retry.obj);
        const retryParts = completionParts(normalizeCompletion(question, retryContent, String((config && config.completionSeparator) || " ")), String((config && config.completionSeparator) || " "));
        log({ provider: providerUsed, completionRetry: true, status: retry.status, parts: retryParts.length, blanks: blanks, ok: retryParts.length === blanks, ms: Date.now() - startedAt });
        if (retry.status === 200 && retryContent.trim() && retryParts.length === blanks) {
          last = retry;
          applyCompletion(question, last, config);
          normalizedCompletion = true;
        }
      } catch (error) {
        log({ provider: providerUsed, completionRetry: true, error: String((error && error.message) || error) });
      }
    }
  }

  let searched = false;
  let searchBackend = "";
  const answer = contentOf(last && last.obj);
  if (ok && shouldSearch(config, question, answer)) {
    searched = true;
    const query = stripQuestion(question);
    const backend = config.search.backend || "auto";
    const provider = config.providers[providerUsed] || config.providers[config.defaultProvider];
    try {
      let items = [];
      let nativeError = "";
      if (backend !== "bing") {
        try {
          items = await nativeSearch(provider, query, {
            model: model,
            topN: config.search.topN,
            timeoutMs: config.search.timeoutMs,
            fetchImpl: fetchImpl
          });
          if (items.length) searchBackend = "native";
        } catch (error) {
          // 原生搜索失败不能拖垮整条链路，继续尝试 Bing
          nativeError = String((error && error.message) || error);
          log({ provider: providerUsed, searched: true, searchBackend: "native-failed", query, error: nativeError.slice(0, 160), ms: Date.now() - startedAt });
        }
      }
      if (!items.length && backend !== "native") {
        items = await searchCache.get(query, (q) =>
          searchBing(q, { topN: config.search.topN, timeoutMs: config.search.timeoutMs, fetchImpl })
        );
        if (items.length) searchBackend = "bing";
      }

      if (items.length) {
        const references = items.map((item, index) => (index + 1) + ". " + item.title + "：" + item.snippet).join("\n");
        // 带资料重问时 reasoning 会额外吃掉 token，必须给足额度，否则会拿到空 content
        const enriched = Object.assign(withReferences(basePayload, references), {
          max_tokens: Math.min(16384, Math.max(4096, baseMax * 2))
        });
        const second = await callModel(provider, enriched, authHeader, { fetchImpl });
        log({ provider: providerUsed, searched: true, searchBackend: searchBackend, query, hits: items.length, status: second.status, ms: Date.now() - startedAt });
        const secondContent = contentOf(second.obj);
        if (second.status === 200 && secondContent.trim() && !UNCERTAIN.test(secondContent)) {
          last = second;
          if (config.judgementMap) applyJudgement(question, second);
        }
      } else {
        log({ provider: providerUsed, searched: true, searchBackend: "none", query, hits: 0, note: "search returned nothing" });
      }
    } catch (error) {
      log({ provider: providerUsed, searched: true, searchBackend: searchBackend || "none", query, error: String((error && error.message) || error) });
    }
  }

  return {
    status: last && last.status ? last.status : 502,
    text: last ? last.text : JSON.stringify({ error: { message: "relay failed" } }),
    obj: last ? last.obj : null,
    meta: {
      question,
      options: parseOptions(question),
      answer: contentOf(last && last.obj),
      searched,
      searchBackend,
      attempts: attemptsUsed,
      provider: providerUsed,
      model,
      modelRequested: requestedModel,
      normalizedCompletion,
      mappedJudgement,
      ms: Date.now() - startedAt
    }
  };
}

module.exports = { answerQuestion, questionOf, contentOf, shouldSearch, stripQuestion, withReferences };
