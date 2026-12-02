// 框选的几何计算：纯函数，不碰 DOM。坐标都是视口坐标（getBoundingClientRect / clientX 同一坐标系）。
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 两点围成的矩形（起点终点任意方向）。 */
export function rectFrom(x1: number, y1: number, x2: number, y2: number): Rect {
  return { left: Math.min(x1, x2), top: Math.min(y1, y2), right: Math.max(x1, x2), bottom: Math.max(y1, y2) };
}

/** 和 box 相交（边接触不算）的条目 id，按 rects 的顺序。 */
export function hitIds(box: Rect, rects: { id: string; rect: Rect }[]): string[] {
  return rects
    .filter((r) => box.left < r.rect.right && box.right > r.rect.left && box.top < r.rect.bottom && box.bottom > r.rect.top)
    .map((r) => r.id);
}

/** 把选框裁切到容器可视范围内，避免跨屏滚动时选框视觉上溢出到侧边栏或窗口外。 */
export function clipRect(box: Rect, bounds: Rect): Rect {
  const left = Math.max(box.left, bounds.left);
  const top = Math.max(box.top, bounds.top);
  const right = Math.min(box.right, bounds.right);
  const bottom = Math.min(box.bottom, bounds.bottom);
  return {
    left,
    top,
    right: Math.max(left, right),
    bottom: Math.max(top, bottom),
  };
}

/** 鼠标靠近滚动容器上下边缘时的每帧自动滚动增量（px）：向上为负、向下为正、中间为 0。 */
export function edgeScrollSpeed(y: number, top: number, bottom: number, edge = 48, maxSpeed = 24): number {
  if (bottom <= top || edge <= 0) return 0;
  if (y < top + edge) {
    const ratio = Math.min(1, (top + edge - y) / edge);
    return -Math.ceil(ratio * maxSpeed);
  }
  if (y > bottom - edge) {
    const ratio = Math.min(1, (y - (bottom - edge)) / edge);
    return Math.ceil(ratio * maxSpeed);
  }
  return 0;
}
