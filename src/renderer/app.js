/* Boots the renderer and routes messages from the main process. */
(function () {
  'use strict';

  const bridge = window.notesBridge;

  function finish(value) {
    return value === 'bezel' ? 'bezel' : 'black';
  }

  async function boot() {
    if (!bridge) {
      document.body.textContent = 'Sidebar Notes has to run inside its app.';
      return;
    }
    const init = await bridge.init();
    document.body.dataset.finish = finish(init.settings.finish);
    window.SNPanel.init(init.notes);
    window.SNNotch.init({
      W: init.workArea.w,
      H: init.workArea.h,
      edge: init.settings.edge,
      frac: init.settings.pos
    });

    bridge.onEvent((msg) => {
      if (!msg || typeof msg.type !== 'string') return;
      switch (msg.type) {
        case 'open': window.SNNotch.open({ focus: !!msg.focus }); break;
        case 'toggle': window.SNNotch.toggle(); break;
        case 'close': window.SNNotch.close(); break;
        case 'blur': window.SNNotch.onBlur(); break;
        case 'workarea': window.SNNotch.setWorkArea(msg); break;
        case 'dock-to': window.SNNotch.dockTo(msg.edge); break;
        case 'finish': document.body.dataset.finish = finish(msg.finish); break;
        case 'flush':
          window.SNPanel.flush().finally(() => bridge.flushed());
          break;
        default: break;
      }
    });
    /* Tell the main process we're listening, so a Start-menu launch can open the panel. */
    bridge.ready();
  }

  boot().catch((err) => console.error('Sidebar Notes failed to start', err));
})();
