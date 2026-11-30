"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { parseOptions, isJudgement, mapJudgementAnswer, lastLetter, countBlanks, normalizeCompletion } = require("../lib/judge");

test("parses options from a question block", () => {
  const options = parseOptions("题目：首都是？\n选项：A. 上海\nB. 北京");
  assert.deepEqual(options, ["上海", "北京"]);
});

test("detects 对/错 judgement questions", () => {
  assert.equal(isJudgement(["对", "错"]), true);
  assert.equal(isJudgement(["正确", "错误"]), true);
  assert.equal(isJudgement(["√", "×"]), true);
  assert.equal(isJudgement(["上海", "北京"]), false);
  assert.equal(isJudgement(["对", "错", "以上"]), false);
});

test("maps letters to judgement words", () => {
  const question = "题目：1+1=2。\n选项：对\n错";
  assert.equal(mapJudgementAnswer(question, "A"), "对");
  assert.equal(mapJudgementAnswer(question, "B"), "错");
  assert.equal(mapJudgementAnswer(question, "对"), "对");
});

test("leaves non-judgement answers untouched", () => {
  const question = "题目：首都是？\n选项：A. 上海\nB. 北京";
  assert.equal(mapJudgementAnswer(question, "B"), "B");
});

test("extracts the last standalone letter from reasoning text", () => {
  assert.equal(lastLetter("先分析一下…\n最终答案是 A"), "A");
  assert.equal(lastLetter("no letter here"), "");
});

test("counts blanks in completion questions", () => {
  assert.equal(countBlanks("题目：____是核心。"), 1);
  assert.equal(countBlanks("题目：____和____都很重要。"), 2);
  assert.equal(countBlanks("题目：没有空的题"), 0);
});

test("joins multi-blank answers with the separator OCS understands", () => {
  const q = "题目：力争于____年前达峰，争取____年前中和。";
  assert.equal(normalizeCompletion(q, "2030，2060"), "2030 2060");
  assert.equal(normalizeCompletion(q, "2030 2060"), "2030 2060");
  assert.equal(normalizeCompletion(q, "2030#2060"), "2030 2060");
  assert.equal(normalizeCompletion(q, "正确答案：2030、2060"), "2030 2060");
});

test("leaves single blank answers alone apart from noise", () => {
  assert.equal(normalizeCompletion("题目：____是普惠民生。", "**民生福祉**"), "民生福祉");
  assert.equal(normalizeCompletion("题目：____是普惠民生。", "答案：民生福祉"), "民生福祉");
});
