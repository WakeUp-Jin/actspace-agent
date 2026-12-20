import assert from "node:assert/strict";
import { test } from "node:test";
import { cue, cues, totalBeats } from "../../src/cues.js";
import { films } from "../../src/films.js";
import { beats, sections, soundtrack } from "../../src/soundtrack.js";

test("分镜一个接一个排满全片，时长都是整拍", () => {
  assert.equal(cues[0].beat, 0);
  for (let index = 1; index < cues.length; index += 1) {
    const previous = cues[index - 1];
    assert.equal(previous.beat + previous.length, cues[index].beat, cues[index].id);
  }
  for (const { id, length, duration } of cues) {
    assert.ok(Number.isInteger(length) && length > 0, id);
    assert.equal(duration, beats(length), id);
  }
  assert.equal(new Set(cues.map(({ id }) => id)).size, cues.length);
  assert.equal(films.promo.soundtrack, soundtrack);
});

test("换章节落在曲子换段落的地方", () => {
  // 鼓进来的那一拍，品牌亮相。
  assert.equal(cue("brand").beat, sections.drumsIn);
  // 全曲最轻的间奏，整段给「你休息时，它在复盘」。
  assert.equal(cue("engineer").beat, sections.quiet);
  assert.equal(cue("engineer").beat + cue("engineer").length, sections.drumsBack);
  // 鼓回来，一队 Agent 开工。
  assert.equal(cue("space").beat, sections.drumsBack);
  // 鼓停的那一拍换到收尾卡，鼓再进来之前全片结束。
  assert.equal(cue("closing").beat, sections.drumsOut);
  assert.equal(totalBeats, sections.drumsAgain);
});

test("全片 93.3 秒，每一镜都从小节中的整拍开始", () => {
  assert.equal(Number(beats(totalBeats).toFixed(2)), 93.33);
  // 配乐从某一小节的第一拍起用，所以成片的第 4n 拍就是小节线；换镜至少落在半小节上。
  for (const { id, beat } of cues) assert.equal(beat % 2, 0, id);
});
