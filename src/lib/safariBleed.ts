// iOS Safari 26+ paints its chrome from in-flow pixels past the viewport, not
// from position:fixed layers. The status bar only shows those pixels after a
// non-zero scroll, so the globe is taller than 100dvh and we pin to the top bleed.
export const SAFARI_TOP_BLEED_PX = 100;
export const SAFARI_BOTTOM_BLEED_PX = 160;

export function shouldBleedIntoSafariChrome(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  // Installed iOS PWAs size with --app-height: 100vh instead of this overlay bleed.
  if (nav.standalone) return false;
  if (
    window.matchMedia("(display-mode: standalone), (display-mode: fullscreen)")
      .matches
  ) {
    return false;
  }
  return (
    CSS.supports("-webkit-touch-callout", "none") && nav.maxTouchPoints > 0
  );
}

export function pinSafariChromeBleed() {
  if (!shouldBleedIntoSafariChrome()) return;
  const root = document.documentElement;
  root.setAttribute("data-safari-bleed", "");
  const top =
    Number.parseFloat(
      getComputedStyle(root).getPropertyValue("--safari-top-bleed"),
    ) || SAFARI_TOP_BLEED_PX;
  window.scrollTo(0, top);
}

export const safariBleedBootScript = `(function(){
  var nav=window.navigator;
  if(nav.standalone) return;
  if(window.matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches) return;
  if(!(CSS.supports('-webkit-touch-callout','none')&&nav.maxTouchPoints>0)) return;
  var root=document.documentElement;
  root.setAttribute('data-safari-bleed','');
  function pin(){
    var top=parseFloat(getComputedStyle(root).getPropertyValue('--safari-top-bleed'))||${SAFARI_TOP_BLEED_PX};
    scrollTo(0,top);
  }
  pin();
  document.addEventListener('DOMContentLoaded',pin);
  addEventListener('load',pin);
  addEventListener('pageshow',pin);
  addEventListener('resize',pin);
  if(window.visualViewport) visualViewport.addEventListener('resize',pin);
})();`;
