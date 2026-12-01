import { app, type BrowserWindow } from 'electron';

/**
 * Test hook, unpackaged builds only: with DOCEDIT_TEST_BACKGROUND set, the app's windows open without taking focus, so
 * automated runs do not pull the keyboard and mouse away from whoever is using the computer. Ignored in packaged builds.
 */
export const testInBackground = (): boolean => !app.isPackaged && !!process.env.DOCEDIT_TEST_BACKGROUND;

/** Shows a window: normally, or (test hook) without activating it and without letting it take focus. */
export function showWindow(win: BrowserWindow): void {
  if (testInBackground()) { win.setFocusable(false); win.showInactive(); }
  else win.show();
}

/** Brings a window to the front, except during background test runs. */
export function focusWindow(win: BrowserWindow): void {
  if (testInBackground()) return;
  if (win.isMinimized()) win.restore();
  win.focus();
}
