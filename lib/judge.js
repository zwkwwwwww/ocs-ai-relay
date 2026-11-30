"use strict";

const CORRECT_WORDS = ["是", "对", "正确", "确定", "√", "对的", "是的", "正确的", "true", "t", "yes", "1"];
const INCORRECT_WORDS = ["非", "否", "错", "错误", "×", "x", "错的", "不对", "不正确", "不是", "false", "f", "no", "0"];

function parseOptions(question) {
  const match = String(question || "").match(/选项[:：]\s*([\s\S]*)$/);
  if (!match) return [];
  return match[1]
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^[A-H][.、:：)）]\s*/, "").trim());
}

function isJudgement(options) {
  if (!Array.isArray(options) || options.length !== 2) return false;
  const has = (words, text) => words.some((word) => word.toLowerCase() === String(text).toLowerCase());
  return (
    (has(CORRECT_WORDS, options[0]) && has(INCORRECT_WORDS, options[1])) ||
    (has(INCORRECT_WORDS, options[0]) && has(CORRECT_WORDS, options[1]))
  );
}

function mapJudgementAnswer(question, content) {
  const options = parseOptions(question);
  if (!isJudgement(options)) return content;
  const match = String(content).trim().match(/^[（(]?\s*([A-B])\s*[)）]?.?$/);
  if (!match) return content;
  return options[match[1].charCodeAt(0) - 65];
}

// OCS 的填空解析只认这些分隔符（见 ocsjs worker/utils.ts splitAnswer）
const COMPLETION_SEPARATORS = ["===", "###", "---", "#", "|", ";", "；", " "];

function countBlanks(question) {
  const text = String(question || "");
  const ascii = (text.match(/_{2,}/g) || []).length;
  const full = (text.match(/＿{2,}/g) || []).length;
  return Math.max(ascii, full);
}

function stripAnswerNoise(content) {
  return String(content || "")
    .replace(/^\s*答案[:：]\s*/, "")
    .replace(/^\s*(?:正确答案|参考答案)[:：]\s*/, "")
    .replace(/[*`]/g, "")
    .replace(/^["'“”‘’「」『』]+|["'“”‘’「」『』]+$/g, "")
    .trim();
}

// 把模型答案整理成 OCS 能拆开的形式：多空用 separator 连接（默认空格）
function normalizeCompletion(question, content, separator = " ") {
  const blanks = countBlanks(question);
  const answer = stripAnswerNoise(content);
  if (!answer) return answer;
  if (blanks <= 1) return answer.replace(/\s*\n+\s*/g, " ").trim();

  const splitBy = (pattern) => answer.split(pattern).map((part) => part.trim()).filter(Boolean);

  // 1) 已经用了 OCS 认的分隔符
  for (const known of COMPLETION_SEPARATORS) {
    const parts = splitBy(known);
    if (parts.length === blanks) return parts.join(separator);
  }

  // 2) 模型常用中文标点分隔（，、；），OCS 不认，改写成 separator
  const cjkParts = splitBy(/[，,、；;]|\s+/);
  if (cjkParts.length === blanks) return cjkParts.join(separator);

  // 3) 拆多了取前几段，拆少了原样返回（至少不破坏答案）
  if (cjkParts.length > blanks) return cjkParts.slice(0, blanks).join(separator);
  return answer;
}

function lastLetter(text) {
  const lines = String(text || "").split(/\n+/).map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const match = lines[i].match(/(?:^|[^A-Za-z])([A-H]{1,8})(?:[^A-Za-z]|$)/);
    if (match) return match[1];
  }
  return "";
}

module.exports = {
  CORRECT_WORDS,
  INCORRECT_WORDS,
  COMPLETION_SEPARATORS,
  parseOptions,
  isJudgement,
  mapJudgementAnswer,
  countBlanks,
  stripAnswerNoise,
  normalizeCompletion,
  lastLetter
};
