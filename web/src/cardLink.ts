// 卡片直达链接工具：生成 /card/<id> 链接并复制到剪贴板。
import type { ID } from '@bnki/shared';
import { toast } from './ui/toast';

/** 返回当前站点下的卡片直达链接（如 http://localhost:18420/card/<id>）。 */
export function cardUrl(cardId: ID): string {
  return `${window.location.origin}/card/${encodeURIComponent(cardId)}`;
}

/** 将卡片直达链接复制到系统剪贴板并弹出提示。 */
export function copyCardLink(cardId: ID): void {
  const url = cardUrl(cardId);
  const write = navigator.clipboard?.writeText;
  if (!write) {
    toast('复制失败');
    return;
  }
  void write
    .call(navigator.clipboard, url)
    .then(() => toast('已复制卡片链接'))
    .catch(() => toast('复制失败'));
}
