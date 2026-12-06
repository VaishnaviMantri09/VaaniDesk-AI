/* Modal surfaces shared by every dialog: stock adjustment, dispatch status and the reset confirmation. */
export const DIALOG_BACKDROP =
  "fixed inset-0 z-40 bg-sidebar/60 transition-opacity duration-200 ease-standard data-ending-style:opacity-0 data-starting-style:opacity-0";
export const DIALOG_POPUP =
  "fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto overscroll-contain rounded-xl border bg-card p-4 text-card-foreground shadow-lg outline-none transition-[opacity,scale] duration-150 ease-standard data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0 sm:p-6";
