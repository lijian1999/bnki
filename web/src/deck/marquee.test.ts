import { describe, expect, it } from 'vitest';
import { clipRect, edgeScrollSpeed, hitIds, rectFrom, type Rect } from './marquee';

const box: Rect = { left: 0, top: 0, right: 10, bottom: 10 };
const r = (id: string, rect: Rect): { id: string; rect: Rect } => ({ id, rect });

describe('rectFrom', () => {
  it('方向无关', () => {
    expect(rectFrom(10, 8, 3, 2)).toEqual({ left: 3, top: 2, right: 10, bottom: 8 });
    expect(rectFrom(3, 2, 10, 8)).toEqual(rectFrom(10, 8, 3, 2));
  });

  it('两点相同得到零面积矩形', () => {
    expect(rectFrom(5, 5, 5, 5)).toEqual({ left: 5, top: 5, right: 5, bottom: 5 });
  });
});

describe('hitIds', () => {
  it('部分相交', () => {
    expect(hitIds(box, [r('a', { left: 5, top: 5, right: 20, bottom: 20 })])).toEqual(['a']);
  });

  it('完全包含', () => {
    expect(hitIds(box, [r('a', { left: 2, top: 3, right: 4, bottom: 4 })])).toEqual(['a']);
  });

  it('只碰边不算', () => {
    expect(hitIds(box, [r('a', { left: 10, top: 0, right: 20, bottom: 10 })])).toEqual([]);
    expect(hitIds(box, [r('a', { left: -5, top: -5, right: 0, bottom: 0 })])).toEqual([]);
  });

  it('完全不相交', () => {
    expect(hitIds(box, [r('a', { left: 30, top: 30, right: 40, bottom: 40 })])).toEqual([]);
  });

  it('按传入顺序返回', () => {
    const rects = [
      r('c1', { left: 20, top: 20, right: 30, bottom: 30 }),
      r('c2', { left: 9, top: 9, right: 30, bottom: 30 }),
      r('c3', { left: 1, top: 1, right: 2, bottom: 2 }),
    ];
    expect(hitIds(box, rects)).toEqual(['c2', 'c3']);
  });
});

describe('clipRect', () => {
  it('将跨屏延伸的选框裁切到可视区域内', () => {
    const bounds: Rect = { left: 200, top: 0, right: 1000, bottom: 800 };
    expect(clipRect({ left: 250, top: -300, right: 900, bottom: 1200 }, bounds)).toEqual({
      left: 250,
      top: 0,
      right: 900,
      bottom: 800,
    });
  });

  it('完全在可视区外时宽高归零不出现负值', () => {
    const bounds: Rect = { left: 200, top: 0, right: 1000, bottom: 800 };
    const clipped = clipRect({ left: 250, top: 900, right: 400, bottom: 1100 }, bounds);
    expect(clipped.bottom - clipped.top).toBe(0);
  });
});

describe('edgeScrollSpeed', () => {
  it('鼠标在容器中间时不自动滚动', () => {
    expect(edgeScrollSpeed(400, 0, 800)).toBe(0);
  });

  it('鼠标靠近或超出上边缘时向上滚（负值），越靠边越快', () => {
    const near = edgeScrollSpeed(36, 0, 800, 48, 24);
    const far = edgeScrollSpeed(-10, 0, 800, 48, 24);
    expect(near).toBeLessThan(0);
    expect(far).toBe(-24);
    expect(far).toBeLessThan(near);
  });

  it('鼠标靠近或超出下边缘时向下滚（正值）', () => {
    expect(edgeScrollSpeed(790, 0, 800, 48, 24)).toBeGreaterThan(0);
    expect(edgeScrollSpeed(850, 0, 800, 48, 24)).toBe(24);
  });
});
