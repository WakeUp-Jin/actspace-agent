import assert from "node:assert/strict";
import { test } from "node:test";
import { films } from "../../src/films.js";
import { cue, cues, FIRST_BAR, PICTURE_LEAD, soundtrack, totalBeats } from "../../src/short/cues.js";
import { beats, sections, soundtrack as track } from "../../src/soundtrack.js";

/** 短版的第几拍，落在曲子的第几秒（声音比画面晚一帧）。 */
const inTrack = (beat) => soundtrack.start + PICTURE_LEAD + beats(beat);
/** 产品宣传片的第几拍，落在曲子的第几秒。曲子的段落（sections）是按宣传片的拍数写的。 */
const promoInTrack = (beat) => track.start + beats(beat);

const close = (a, b) => Math.abs(a - b) < 1e-3;

test("短版 32 秒：开场一小节，三个功能一样长，每一镜都从小节线开始", () => {
  assert.equal(beats(totalBeats), 32);
  assert.deepEqual(cues.map(({ id }) => id), ["hook", "evolve", "space", "server", "closing"]);
  assert.equal(cue("hook").length, 4);
  for (const id of ["space", "server"]) assert.equal(cue(id).length, cue("evolve").length, id);
  for (const { id, beat, length } of cues) {
    assert.equal(beat % 4, 0, id);
    assert.equal(length % 4, 0, id);
  }
  assert.equal(films.short.soundtrack, soundtrack);
});

test("短版用同一首曲子的另一段：第一拍就有鼓，鼓停的那一拍换到收尾卡", () => {
  assert.equal(soundtrack.file, track.file);
  assert.equal(soundtrack.bpm, track.bpm);
  // 从曲子第 FIRST_BAR 小节的第一拍起用。
  assert.ok(close(inTrack(0), (FIRST_BAR - 1) * beats(4)));
  // 这一小节在带鼓的段落里：鼓回来之后，鼓停之前。
  assert.ok(inTrack(0) >= promoInTrack(sections.drumsBack));
  assert.ok(inTrack(cue("closing").beat) > inTrack(0));
  // 收尾卡和产品宣传片的收尾卡落在曲子的同一拍：鼓停。
  assert.ok(close(inTrack(cue("closing").beat), promoInTrack(sections.drumsOut)));
  // 鼓再进来之前结束。
  assert.ok(inTrack(totalBeats) <= promoInTrack(sections.drumsAgain));
});

test("片头落在鼓点上：画面比声音早一帧，淡入比这一帧还短", () => {
  assert.ok(close(PICTURE_LEAD, 1 / 30));
  // 淡入只为去掉从曲子中间切入的爆音，要在第一下鼓响之前走完。
  assert.ok(soundtrack.fadeIn > 0 && soundtrack.fadeIn < PICTURE_LEAD);
});

test("竖屏是同一份分镜、同一段配乐，只把画幅换成 9:16，成片和静帧另存", () => {
  const { short, "short-vertical": vertical } = films;
  assert.equal(vertical.scenes, short.scenes);
  assert.equal(vertical.soundtrack, short.soundtrack);
  assert.deepEqual([short.width, short.height], [1920, 1080]);
  assert.deepEqual([vertical.width, vertical.height], [1080, 1920]);
  assert.notEqual(vertical.output, short.output);
  assert.notEqual(vertical.stills, short.stills);
});
