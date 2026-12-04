/**
 * 封面截图可能是透明背景：导入时 `domToPng` 没给底色，组件自身的背景又来自页面。
 * 透明图放在深色主题下会变成「黑底 + 深色文字」，看起来像无法显示。
 *
 * 现有封面都是从 ChatGPT 浅色主题截的（内容为深色文字 / 浅色底块），
 * 所以透明封面一律补白底；完全不透明的封面自带底色，返回 null 沿用当前主题底色。
 *
 * 结果按图片地址缓存，同一张封面只采样一次。
 */

const coverBgCache = new Map<string, string | null>();

/** 浅色主题页面底色，与沙箱的 --dil-bg 保持一致。 */
const LIGHT_BG = '#ffffff';

/** 采样封面：有透明像素就补白底；完全不透明则不需要额外底色。 */
export function sampleCoverBackground(src: string): Promise<string | null> {
  if (coverBgCache.has(src)) return Promise.resolve(coverBgCache.get(src) ?? null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const bg = inferBackground(img);
      coverBgCache.set(src, bg);
      resolve(bg);
    };
    img.onerror = () => {
      coverBgCache.set(src, null);
      resolve(null);
    };
    img.src = src;
  });
}

/** 把图片缩到 32×32 采样，看是否带透明像素。 */
function inferBackground(img: HTMLImageElement): string | null {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, 32, 32);
    const data = ctx.getImageData(0, 0, 32, 32).data;

    let opaque = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 128) opaque++;
    }

    // 全透明：没有内容可判断；全不透明：图本身自带底色，不需要补。
    if (opaque === 0 || opaque === 32 * 32) return null;
    return LIGHT_BG;
  } catch {
    return null;
  }
}
