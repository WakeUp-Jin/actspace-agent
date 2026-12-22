/**
 * 可访问性基线（仓库根的 scripts/a11y-baseline.json）的比对和改写。和浏览器无关，单独放着好测。
 *
 * 基线是 `{ 规则: { 场景-主题: 违反这条规则的元素数 } }`，记的是存量问题，数只许减。
 * 按元素数记，不按选择器记：axe 给的选择器里有 Radix 每次运行生成的 id，换一次运行就对不上。
 * counts 和基线同一个形状；ran 是这次跑了的「场景-主题」，known 是现在有的全部。
 */

/** 多出来的进 errors（`{ rule, name, count, limit }`），可以收紧的进 notices（一句话）。 */
export function compareWithBaseline(counts, baseline, ran, known) {
  const errors = [];
  const notices = [];
  for (const rule of Object.keys(counts).sort()) {
    for (const name of Object.keys(counts[rule]).sort()) {
      const [count, limit] = [counts[rule][name], baseline[rule]?.[name] ?? 0];
      if (count > limit) errors.push({ rule, name, count, limit });
      else if (count < limit) notices.push(`${name} 的 ${rule} 从 ${limit} 处降到 ${count} 处`);
    }
  }
  for (const rule of Object.keys(baseline).sort()) {
    for (const name of Object.keys(baseline[rule]).sort()) {
      if (!known.has(name)) notices.push(`${name} 的 ${rule}：已经没有这个场景`);
      else if (ran.has(name) && counts[rule]?.[name] === undefined) notices.push(`${name} 的 ${rule} 从 ${baseline[rule][name]} 处降到 0 处`);
    }
  }
  return { errors, notices };
}

/** 跑过的场景换成这次的数，没跑的原样留着，已经没有的场景删掉。键排好序，基线的 diff 里只出现真正变了的行。 */
export function rewriteBaseline(counts, baseline, ran, known) {
  const next = {};
  for (const rule of [...new Set([...Object.keys(baseline), ...Object.keys(counts)])].sort()) {
    const scenes = {};
    for (const name of [...known].sort()) {
      const count = ran.has(name) ? counts[rule]?.[name] : baseline[rule]?.[name];
      if (count > 0) scenes[name] = count;
    }
    if (Object.keys(scenes).length > 0) next[rule] = scenes;
  }
  return next;
}

/** 基线里一共记着多少处。 */
export function totalOf(baseline) {
  return Object.values(baseline).flatMap((scenes) => Object.values(scenes)).reduce((sum, count) => sum + count, 0);
}
