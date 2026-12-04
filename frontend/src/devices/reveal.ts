import type { DeviceKey } from "../state/app";

// upperOf 回傳畫面上主區域內容區的上部捲動區 (最大值卡片與裝置區所在, 程序卡片固定於其下方),
// 沒有時為 null.
function upperOf(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".content > .upper");
}

// revealCard 以平滑捲動使上部捲動區捲動最小的量, 讓 keys 中依排列順序第一張出現在畫面上的裝置
// 小卡 (精簡狀態下為其精簡小卡) 完整出現在上部的可視範圍內, 即程序卡片的上方: 已完整可見時不捲動;
// 小卡高於可視範圍時對齊小卡頂端. 小卡的位置以 DOM 量測, 不假設其排列; 小卡一律依 DOM 順序
// (即排列順序) 尋找, 拖曳中留下的虛線空格不算. 歷史畫面的最大值卡片與裝置清單皆以此捲動.
export function revealCard(keys: DeviceKey[]): void {
  const upper = upperOf();
  if (!upper || keys.length === 0) {
    return;
  }
  const card = Array.from(upper.querySelectorAll<HTMLElement>(".card[data-key]")).find(
    (el) => keys.includes(el.dataset.key as DeviceKey) && !el.classList.contains("dev-placeholder"),
  );
  if (!card) {
    return;
  }
  const area = upper.getBoundingClientRect();
  const box = card.getBoundingClientRect();
  const viewTop = area.top + upper.clientTop;
  const viewBottom = viewTop + upper.clientHeight;
  let delta = 0;
  if (box.height > upper.clientHeight || box.top < viewTop) {
    delta = box.top - viewTop;
  } else if (box.bottom > viewBottom) {
    delta = box.bottom - viewBottom;
  }
  if (Math.abs(delta) >= 1) {
    upper.scrollBy({ top: delta, behavior: "smooth" });
  }
}

// revealCardAfterLayout 於版面更新之後 (小卡剛出現時其寬度與高度尚在調整) 才量測並捲動, 見 revealCard.
export function revealCardAfterLayout(keys: DeviceKey[]): void {
  requestAnimationFrame(() => requestAnimationFrame(() => revealCard(keys)));
}
