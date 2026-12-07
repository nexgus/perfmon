// 線條圖示, 以 currentColor 著色.
import type { ReactNode } from "react";

function Icon({ size = 13, stroke = 2, children }: { size?: number; stroke?: number; children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flex: "none" }}
    >
      {children}
    </svg>
  );
}

export const EditIcon = ({ size = 13 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </Icon>
);

export const DeleteIcon = () => (
  <Icon>
    <path d="M3 6h18" />
    <path d="M8 6V4h8v2" />
    <path d="M19 6l-1 14H6L5 6" />
  </Icon>
);

export const PlusIcon = () => (
  <Icon>
    <path d="M12 5v14M5 12h14" />
  </Icon>
);

// ZoomOutIcon 與 ZoomInIcon 為縮小與放大按鍵的圖示, 外形為放大鏡, 鏡面內為減號或加號. 鏡面佔圖示
// 的大部分, 握把較其餘線條粗, 使小尺寸下仍看得出鏡面內的符號.
export const ZoomOutIcon = ({ size = 13 }: { size?: number }) => (
  <Icon size={size}>
    <circle cx="10" cy="10" r="8.2" />
    <path d="M16 16L22 22" strokeWidth={2.6} />
    <path d="M6.2 10h7.6" />
  </Icon>
);

export const ZoomInIcon = ({ size = 13 }: { size?: number }) => (
  <Icon size={size}>
    <circle cx="10" cy="10" r="8.2" />
    <path d="M16 16L22 22" strokeWidth={2.6} />
    <path d="M6.2 10h7.6M10 6.2v7.6" />
  </Icon>
);

export const RecordingsIcon = () => (
  <Icon size={14}>
    <rect x="3" y="4" width="18" height="5" rx="1" />
    <path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4" />
  </Icon>
);

export const SettingsIcon = () => (
  <Icon size={14}>
    <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" />
    <circle cx="16" cy="6" r="2" />
    <circle cx="10" cy="12" r="2" />
    <circle cx="18" cy="18" r="2" />
  </Icon>
);

// CollapseIcon 為側欄收合鍵的圖示 (向左的雙箭頭), 箭頭方向即側欄移動的方向.
export const CollapseIcon = () => (
  <Icon size={14}>
    <path d="m11 17-5-5 5-5" />
    <path d="m18 17-5-5 5-5" />
  </Icon>
);

// ExpandIcon 為側欄展開鍵的圖示 (向右的雙箭頭).
export const ExpandIcon = () => (
  <Icon size={14}>
    <path d="m6 17 5-5-5-5" />
    <path d="m13 17 5-5-5-5" />
  </Icon>
);

export const ChevronDown = ({ size = 13 }: { size?: number }) => (
  <Icon size={size}>
    <path d="m6 9 6 6 6-6" />
  </Icon>
);

export const ChevronRight = ({ size = 13 }: { size?: number }) => (
  <Icon size={size}>
    <path d="m9 6 6 6-6 6" />
  </Icon>
);

export const FolderIcon = () => (
  <Icon>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
  </Icon>
);

export const WarningIcon = ({ size = 13 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M12 4 2.5 20h19Z" />
    <path d="M12 10v4M12 17.5v.01" />
  </Icon>
);

export const ArrowLeftIcon = () => (
  <Icon>
    <path d="M19 12H5M11 6l-6 6 6 6" />
  </Icon>
);

export const FilterIcon = () => (
  <Icon>
    <path d="M3 5h18l-7 8v6l-4-2v-4Z" />
  </Icon>
);

export const CloseIcon = ({ size = 10 }: { size?: number }) => (
  <Icon size={size} stroke={2.5}>
    <path d="M18 6 6 18M6 6l12 12" />
  </Icon>
);

// SortIcon 為欄位名稱旁的實心三角形, up 為真時朝上.
export const SortIcon = ({ up }: { up: boolean }) => (
  <svg aria-hidden="true" width={8} height={5} viewBox="0 0 8 5" fill="currentColor" className="sort-icon">
    <polygon points={up ? "0,5 8,5 4,0" : "0,0 8,0 4,5"} />
  </svg>
);

// EyeIcon 為裝置清單按鍵的眼睛圖示; EyeOffIcon 為裝置小卡隱藏鍵的斜線眼睛圖示.
export const EyeIcon = () => (
  <Icon size={15}>
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z" />
    <circle cx="12" cy="12" r="3" />
  </Icon>
);

export const EyeOffIcon = () => (
  <Icon size={14}>
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z" />
    <circle cx="12" cy="12" r="3" />
    <path d="M3 3l18 18" />
  </Icon>
);

// ChartIcon 為曲線圖開關的折線圖示.
export const ChartIcon = () => (
  <Icon size={15}>
    <path d="M3 17l5-6 4 4 4-7 5 5" />
    <path d="M3 21h18" />
  </Icon>
);

// CurvesIcon 為曲線按鍵的勾選清單圖示, 三列, 每列左側為一個小勾號, 右側為一條橫線.
export const CurvesIcon = () => (
  <Icon size={15}>
    <path d="m3 6 1.5 1.5L7 4.5M3 12l1.5 1.5L7 10.5M3 18l1.5 1.5L7 16.5" />
    <path d="M11 6h10M11 12h10M11 18h10" />
  </Icon>
);

// GripIcon 為裝置小卡標題列左端與精簡小卡左端的拖曳把手, 六點排成兩欄三列.
export const GripIcon = () => (
  <svg aria-hidden="true" width={8} height={13} viewBox="0 0 8 13" fill="currentColor" style={{ flex: "none" }}>
    <circle cx="1.5" cy="1.5" r="1.5" />
    <circle cx="6.5" cy="1.5" r="1.5" />
    <circle cx="1.5" cy="6.5" r="1.5" />
    <circle cx="6.5" cy="6.5" r="1.5" />
    <circle cx="1.5" cy="11.5" r="1.5" />
    <circle cx="6.5" cy="11.5" r="1.5" />
  </svg>
);

// ResetLayoutIcon 為重設排列按鍵的圖示: 左上為三個大小不一的方格, 代表裝置小卡的排列, 右下為
// 逆時針箭頭, 代表恢復預設. 箭頭取自 Lucide 的 list-restart; 不單用環形箭頭, 因為單獨的環形
// 箭頭會被看成重新整理.
export const ResetLayoutIcon = () => (
  <Icon size={15}>
    <rect x="3" y="3" width="7" height="7" rx="1" />
    <rect x="14" y="3" width="7" height="4" rx="1" />
    <rect x="3" y="14" width="4" height="7" rx="1" />
    <path d="M12 18a5 5 0 0 0 9-3 4.5 4.5 0 0 0-4.5-4.5c-1.33 0-2.54.54-3.41 1.41L11 14" />
    <path d="M11 10v4h4" />
  </Icon>
);

// MaximizeIcon 為卡片放大按鍵的圖示, 四角各一個朝外的箭頭; RestoreIcon 為還原按鍵的圖示, 四角
// 各一個朝內的箭頭.
export const MaximizeIcon = () => (
  <Icon size={14}>
    <path d="M3 9V3h6M3 3l6 6" />
    <path d="M15 3h6v6M21 3l-6 6" />
    <path d="M3 15v6h6M3 21l6-6" />
    <path d="M21 15v6h-6M21 21l-6-6" />
  </Icon>
);

export const RestoreIcon = () => (
  <Icon size={14}>
    <path d="M3 3l6 6M4 9h5V4" />
    <path d="M21 3l-6 6M20 9h-5V4" />
    <path d="M3 21l6-6M4 15h5v5" />
    <path d="M21 21l-6-6M20 15h-5v5" />
  </Icon>
);

// ScaleIcon 為曲線圖例的刻度圖示, 外形為直立的尺. filled 為真時為實心, 表示右側刻度屬於該曲線;
// 否則為只有外框的空心. 實心的刻度線以卡片底色畫出, 兩者因此一眼可分辨.
export const ScaleIcon = ({ filled }: { filled: boolean }) => (
  <Icon size={12} stroke={2}>
    <rect x="6" y="2.5" width="12" height="19" rx="2" fill={filled ? "currentColor" : "none"} />
    <path d="M6 7.5h5M6 12h7M6 16.5h5" style={filled ? { stroke: "var(--surface)" } : undefined} />
  </Icon>
);

// PinIcon 為固定時刻的圖示, 外形為圖釘; 出現於固定時刻的標籤與歷史畫面曲線圖游標所指的時刻,
// 表示點選曲線圖即固定該時刻.
export const PinIcon = ({ size = 12 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M9 3h6l-1 6 4 4H6l4-4Z" />
    <path d="M12 13v8" />
  </Icon>
);

// ScissorsIcon 為裁剪按鍵的圖示, 兩個圓形握把與交叉的刀刃.
export const ScissorsIcon = () => (
  <Icon size={15}>
    <circle cx="6" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M8.1 8.1 20 20M8.1 15.9 20 4" />
  </Icon>
);

// CameraIcon 為匯出圖片按鍵的相機圖示.
export const CameraIcon = () => (
  <Icon size={15}>
    <path d="M3 8a2 2 0 0 1 2-2h2.5l1.5-2h6l1.5 2H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
    <circle cx="12" cy="13" r="3.5" />
  </Icon>
);

// CheckIcon 為儲存按鍵的勾; ArrowRightIcon 為檔案列開啟按鍵的向右箭頭.
export const CheckIcon = ({ size = 14 }: { size?: number }) => (
  <Icon size={size} stroke={2.5}>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </Icon>
);

export const ArrowRightIcon = ({ size = 14 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M5 12h14M13 6l6 6-6 6" />
  </Icon>
);
