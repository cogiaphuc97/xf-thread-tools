// rt-tk-boot: TikTok boot entry point (SPEC-T4): styles, scanner init, login
// wall, panel/grid/viewer build, hub subscription, optional download engine
// init and SPA route watch. Declarations only at top level; no DOM at load.
// Localhost host check is exact (no prefix match); formerly /^(localhost|127\.)/.test(location.hostname)
async function initTikTok() {
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) window.__XFT_TK_SHELL = true;
  injectStyles();
  tkInitScan();
  tkUiInit();
  tkHubSubscribe(function () { tkUiRender(); });
  applyLoginWallSetting();
  tkUiRender();
  tkUiStartRouteWatch();
  if (typeof tkDlInit === 'function') tkDlInit(tkUiDlHostEl);
}
