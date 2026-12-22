import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as copy from '../home-features';

const views = [...copy.teamViews, ...copy.featureViews];
const docExists = (slug: string) => existsSync(fileURLToPath(new URL(`../../content/docs/${slug}.md`, import.meta.url)));
const docSlug = (href: string) => /^\/docs\/([^/#]+)\//.exec(href)?.[1];

describe('首页文案', () => {
  it('不再使用已停用的术语', () => {
    const text = JSON.stringify(copy);
    for (const term of ['Actor', '工作 Agent', '初生', '默认 Agent']) expect(text).not.toContain(term);
  });

  it('「子 Agent」只出现在讲这项功能的页签里', () => {
    const { featureViews, ...rest } = copy;
    expect(JSON.stringify(rest)).not.toContain('子 Agent');
    expect(JSON.stringify(featureViews.filter((view) => view.id !== 'subagents'))).not.toContain('子 Agent');
  });

  it('标题不带句号', () => {
    const titles = [...copy.evolveNight, ...copy.evolveFacts, ...views].map((item) => item.title);
    for (const title of titles) expect(title).not.toMatch(/[。.]$/);
  });

  it('页签和卡片的 id 不重复', () => {
    for (const list of [views, copy.evolveNight]) {
      const ids = list.map((item) => item.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('链到的文档都存在', () => {
    const slugs = views.map((item) => docSlug(item.href)).concat(copy.moreBasics.map(([, slug]) => slug));
    for (const slug of slugs) {
      expect(slug, '链接要指向 /docs/<slug>/').toBeTruthy();
      expect(docExists(slug!), `content/docs/${slug}.md`).toBe(true);
    }
  });

  it('基础功能不和页签重复', () => {
    const tabs = new Set(views.map((view) => view.tab));
    for (const [name] of copy.moreBasics) expect(tabs.has(name), name).toBe(false);
  });

  it('评估示例：改了以后比现在多做对，和详情里写的一致', () => {
    const before = copy.evolveEvalTasks.reduce((sum, [, score]) => sum + score, 0);
    const after = copy.evolveEvalTasks.reduce((sum, [, , score]) => sum + score, 0);
    expect([before, after]).toEqual([12, 14]);
    for (const [, was, now] of copy.evolveEvalTasks) {
      expect(was).toBeLessThanOrEqual(copy.EVAL_RUNS);
      expect(now).toBeLessThanOrEqual(copy.EVAL_RUNS);
    }
  });

  it('时间线跟的那条修改，在「发现」的列表里排第一', () => {
    expect(copy.evolveFindings[0]).toMatchObject({ fix: copy.evolveExample.title, follow: true });
    expect(copy.evolveFindings.filter((item) => item.follow)).toHaveLength(1);
  });

  it('时间线按时间先后排', () => {
    const times = copy.evolveNight.map((item) => item.time);
    for (const time of times) expect(time).toMatch(/^\d{2}:\d{2}$/);
    expect([...times].sort()).toEqual(times);
  });
});
