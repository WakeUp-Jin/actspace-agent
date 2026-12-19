import { describe, expect, it } from 'vitest';
import * as copy from '../home-features';

const focusSets: Record<string, copy.FocusPoint[]> = {
  trajectory: copy.trajectoryPoints,
  approval: copy.approvalPoints,
  context: copy.contextPoints,
  evolutionDetail: copy.evolutionDetailPoints,
  roster: copy.rosterPoints,
  spaceTeam: copy.spaceTeamPoints,
};

describe('首页文案', () => {
  it('聚焦区域都落在截图范围内', () => {
    for (const [name, points] of Object.entries(focusSets)) {
      for (const point of points) {
        const [left, top, width, height] = point.rect;
        expect(left, `${name} · ${point.title}`).toBeGreaterThanOrEqual(0);
        expect(top, `${name} · ${point.title}`).toBeGreaterThanOrEqual(0);
        expect(left + width, `${name} · ${point.title}`).toBeLessThanOrEqual(1);
        expect(top + height, `${name} · ${point.title}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('不再使用已停用的术语', () => {
    const { todayCapabilities: _subagentCard, ...rest } = copy;
    const text = JSON.stringify(rest);
    for (const term of ['Actor', '子 Agent', '工作 Agent', '初生', '默认 Agent']) expect(text).not.toContain(term);
  });

  it('功能块要点标题不带句号', () => {
    for (const points of Object.values(focusSets)) for (const point of points) expect(point.title).not.toMatch(/[。.]$/);
  });
});
