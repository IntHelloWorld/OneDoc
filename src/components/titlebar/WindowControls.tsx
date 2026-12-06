import { useEffect, useState } from "react";
import {
  closeAppWindow,
  minimizeAppWindow,
  subscribeAppWindowMaximized,
  toggleMaximizeAppWindow,
} from "../../lib/tauri/runtime";

const CONTROL_BTN_BASE =
  "w-11 h-full flex items-center justify-center transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2563EB]/40";

/**
 * Integrated Windows-style window caption controls (Minimize, Maximize/Restore, Close)
 * embedded flush at the top-right edge of TitleBar when running in Tauri desktop mode.
 */
export function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    void Promise.resolve(
      subscribeAppWindowMaximized((next) => {
        if (active) {
          setMaximized(next);
        }
      })
    )
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          fn?.();
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  return (
    <div
      data-tauri-drag-region="false"
      className="self-stretch flex items-stretch shrink-0 ml-1 border-l border-[rgba(15,23,42,0.06)]"
    >
      <button
        type="button"
        onClick={() => void minimizeAppWindow()}
        aria-label="最小化"
        title="最小化"
        className={`${CONTROL_BTN_BASE} text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] active:bg-[#E2E8F0]`}
      >
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="none"
          aria-hidden="true"
        >
          <line
            x1="1"
            y1="5"
            x2="9"
            y2="5"
            stroke="currentColor"
            strokeWidth="1"
          />
        </svg>
      </button>

      <button
        type="button"
        onClick={() => void toggleMaximizeAppWindow()}
        aria-label={maximized ? "还原窗口" : "最大化"}
        title={maximized ? "还原窗口" : "最大化"}
        className={`${CONTROL_BTN_BASE} text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] active:bg-[#E2E8F0]`}
      >
        {maximized ? (
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M3 2.5V1.5H8.5V7H7.5"
              stroke="currentColor"
              strokeWidth="1"
            />
            <rect
              x="1.5"
              y="3"
              width="5.5"
              height="5.5"
              stroke="currentColor"
              strokeWidth="1"
            />
          </svg>
        ) : (
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="none"
            aria-hidden="true"
          >
            <rect
              x="1.5"
              y="1.5"
              width="7"
              height="7"
              stroke="currentColor"
              strokeWidth="1"
            />
          </svg>
        )}
      </button>

      <button
        type="button"
        onClick={() => void closeAppWindow()}
        aria-label="关闭窗口"
        title="关闭窗口"
        className={`${CONTROL_BTN_BASE} text-[#475569] hover:bg-[#E81123] hover:text-white active:bg-[#C50F1F] active:text-white`}
      >
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5"
            stroke="currentColor"
            strokeWidth="1"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  );
}
