import { useCallback, useRef, useState } from "react";

// useChartWidth 回傳同一畫面各曲線圖寬度的最大值, 以及取得某張曲線圖回報函數的函數. 同一列
// 的小卡張數不同時各列的曲線圖寬度不同, 查詢以最寬者的像素寬度進行, 使每張圖皆不缺點.
export function useChartWidth(): [number, (key: string) => (w: number) => void] {
  const [width, setWidth] = useState(0);
  const widths = useRef(new Map<string, number>());
  const reporters = useRef(new Map<string, (w: number) => void>());
  const reporter = useCallback((key: string) => {
    let fn = reporters.current.get(key);
    if (!fn) {
      fn = (w: number) => {
        if (w > 0) {
          widths.current.set(key, w);
        } else {
          widths.current.delete(key);
        }
        setWidth(Math.max(0, ...widths.current.values()));
      };
      reporters.current.set(key, fn);
    }
    return fn;
  }, []);
  return [width, reporter];
}
