// HTML entity 解回字元（列表頁、內文頁的網址、連到的網頁的標籤共用）。不存在的字碼（連到的網頁可能亂寫）照原樣留著。
const char = (raw, code) => (code <= 0x10ffff ? String.fromCodePoint(code) : raw);

export function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (raw, h) => char(raw, parseInt(h, 16)))
    .replace(/&#(\d+);/g, (raw, d) => char(raw, Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
}
