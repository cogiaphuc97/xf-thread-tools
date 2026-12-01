// rt-icons: Lucide icon paths and builders (inline SVG element, CSS mask data URI).
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    // Icon geometry: Lucide v0.525.0 (https://lucide.dev), ISC License.
    // Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as
    // part of Feather (MIT). All other copyright (c) for Lucide are held by
    // Lucide Contributors 2022. Permission to use, copy, modify, and distribute
    // this software with or without fee is hereby granted, provided that the
    // above copyright notice and this permission notice appear in all copies.
    // THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL
    // WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED
    // WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE
    // AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL
    // DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR
    // PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
    // TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
    // PERFORMANCE OF THIS SOFTWARE.
    const LUCIDE = {
      zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
      'arrow-up-down': '<path d="m21 16-4 4-4-4"/><path d="M17 20V4"/><path d="m3 8 4-4 4 4"/><path d="M7 4v16"/>',
      'arrow-up-to-line': '<path d="M5 3h14"/><path d="m18 13-6-6-6 6"/><path d="M12 7v14"/>',
      'arrow-down-to-line': '<path d="M12 17V3"/><path d="m6 11 6 6 6-6"/><path d="M19 21H5"/>',
      'chevron-down': '<path d="m6 9 6 6 6-6"/>',
      'chevron-left': '<path d="m15 18-6-6 6-6"/>',
      'chevron-right': '<path d="m9 18 6-6-6-6"/>',
      'refresh-cw': '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
      'triangle-alert': '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
      images: '<path d="M18 22H4a2 2 0 0 1-2-2V6"/><path d="m22 13-1.296-1.296a2.41 2.41 0 0 0-3.408 0L11 18"/><circle cx="12" cy="8" r="2"/><rect width="16" height="16" x="6" y="2" rx="2"/>',
      play: '<polygon points="6 3 20 12 6 21 6 3"/>',
      plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
      check: '<path d="M20 6 9 17l-5-5"/>',
      send: '<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 1 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>',
      settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
      square: '<rect width="18" height="18" x="3" y="3" rx="2"/>',
      x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'
    };
    // inline SVG outline icon sized by the button's font-size (1em box,
    // .xft-i). The attributes are a fallback only: host stylesheets override
    // presentation attributes (an `svg{fill:...}` rule fills every icon), so
    // the `svg.xft-i` rule in rt-boot.js pins stroke/fill with !important.
    function iconEl(name) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '2');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('focusable', 'false');
      svg.classList.add('xft-i');
      svg.innerHTML = LUCIDE[name];
      return svg;
    }
    // standalone SVG document for CSS `mask-image`: painted black, recoloured
    // by the masking element's background
    function lucideSvg(name) {
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + LUCIDE[name] + '</svg>';
    }
    function iconMask(name) {
      return 'url("data:image/svg+xml,' + encodeURIComponent(lucideSvg(name)).replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29') + '")';
    }
