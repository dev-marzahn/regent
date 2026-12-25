export function runPageChecks({ selector = null, minTap = 0 } = {}) {
  const INTERACTIVE =
    'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=tab], [role=checkbox], [role=switch], [role=menuitem], [role=radio], [tabindex]:not([tabindex="-1"])';
  const WITH_HIT_AREA = ":is(a, button):has(> [data-hit-area])";
  const CLIPS = /(auto|scroll|hidden|clip)/;
  const SCROLLS = /(auto|scroll)/;
  const out = [];

  const describe = (el) => {
    const tag = el.tagName.toLowerCase();
    if (el.id) return `${tag}#${el.id}`;
    const label =
      el.getAttribute("aria-label") ||
      el.getAttribute("title") ||
      el.getAttribute("placeholder") ||
      el.getAttribute("name") ||
      (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
    return label ? `${tag} "${label}"` : `${tag}.${[...el.classList].slice(0, 2).join(".")}`;
  };

  const visible = (el) => {
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const clipped = (el, stop = document.body) => {
    for (let p = el.parentElement; p && p !== stop; p = p.parentElement) {
      if (CLIPS.test(getComputedStyle(p).overflowX)) return true;
    }
    return false;
  };

  const clampBox = (box, clipEl) => {
    const cs = getComputedStyle(clipEl);
    const cb = clipEl.getBoundingClientRect();
    const clipX = CLIPS.test(cs.overflowX);
    const clipY = CLIPS.test(cs.overflowY);
    return {
      left: clipX ? Math.max(box.left, cb.left) : box.left,
      top: clipY ? Math.max(box.top, cb.top) : box.top,
      right: clipX ? Math.min(box.right, cb.right) : box.right,
      bottom: clipY ? Math.min(box.bottom, cb.bottom) : box.bottom,
    };
  };

  const containingBlock = (child, root) => {
    if (child.offsetParent) return child.offsetParent;
    for (let p = child.parentElement; p; p = p.parentElement) {
      if (getComputedStyle(p).position !== "static") return p;
      if (p === root) return null;
    }
    return null;
  };

  const clippedToRoot = (child, root) => {
    let box = child.getBoundingClientRect();
    const cb = containingBlock(child, root);
    if (!cb || !root.contains(cb)) return box;
    for (let p = cb; p; p = p.parentElement) {
      box = clampBox(box, p);
      if (p === root) break;
    }
    return box;
  };

  const coversControl = (box, target, cs) => {
    const padLeft = target.left + (parseFloat(cs.borderLeftWidth) || 0);
    const padTop = target.top + (parseFloat(cs.borderTopWidth) || 0);
    const padRight = target.right - (parseFloat(cs.borderRightWidth) || 0);
    const padBottom = target.bottom - (parseFloat(cs.borderBottomWidth) || 0);
    return (
      box.left <= padLeft + 1 &&
      box.top <= padTop + 1 &&
      box.right >= padRight - 1 &&
      box.bottom >= padBottom - 1
    );
  };

  const hitArea = (el) => {
    const b = el.getBoundingClientRect();
    const elStyle = getComputedStyle(el);
    let best = b;
    const consider = (box) => {
      if (box.right <= box.left || box.bottom <= box.top) return;
      if (!coversControl(box, b, elStyle)) return;
      const left = Math.min(b.left, box.left);
      const top = Math.min(b.top, box.top);
      const right = Math.max(b.right, box.right);
      const bottom = Math.max(b.bottom, box.bottom);
      const candidate = { left, top, right, bottom, width: right - left, height: bottom - top };
      const bestMin = Math.min(best.width, best.height);
      const candMin = Math.min(candidate.width, candidate.height);
      if (
        candMin > bestMin ||
        (candMin === bestMin && candidate.width * candidate.height > best.width * best.height)
      ) {
        best = candidate;
      }
    };

    for (const pseudo of ["::before", "::after"]) {
      const ps = getComputedStyle(el, pseudo);
      if (
        ps.content === "none" ||
        ps.display === "none" ||
        ps.visibility === "hidden" ||
        ps.position !== "absolute" ||
        ps.pointerEvents === "none"
      ) {
        continue;
      }
      const px = (v) => (v === "auto" ? null : parseFloat(v));
      const [l, t, r, bt] = [px(ps.left), px(ps.top), px(ps.right), px(ps.bottom)];
      consider(
        clampBox(
          {
            left: l !== null ? b.left + l : b.left,
            top: t !== null ? b.top + t : b.top,
            right: r !== null ? b.right - r : b.right,
            bottom: bt !== null ? b.bottom - bt : b.bottom,
          },
          el,
        ),
      );
    }

    for (const child of el.querySelectorAll("*")) {
      const cs = getComputedStyle(child);
      if (
        cs.position !== "absolute" ||
        cs.display === "none" ||
        cs.visibility === "hidden" ||
        cs.pointerEvents === "none"
      ) {
        continue;
      }
      const cb = child.getBoundingClientRect();
      if (cb.width <= 1 && cb.height <= 1) continue;
      consider(clippedToRoot(child, el));
    }

    return best;
  };

  const clipToAncestors = (area, el) => {
    let box = area;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      box = clampBox(box, p);
    }
    return box;
  };

  const layerOf = (el) => {
    for (let p = el; p; p = p.parentElement) {
      if (/(fixed|sticky)/.test(getComputedStyle(p).position)) return p;
    }
    return null;
  };

  const doc = document.documentElement;
  const vw = doc.clientWidth;
  if (doc.scrollWidth > vw) {
    const culprits = [...document.body.querySelectorAll("*")]
      .filter((el) => visible(el) && el.getBoundingClientRect().right > vw + 1 && !clipped(el))
      .filter((el, _, all) => !all.includes(el.parentElement))
      .slice(0, 5)
      .map((el) => `${describe(el)} right=${Math.round(el.getBoundingClientRect().right)}`);
    out.push({
      check: "overflow",
      detail: `page scrolls horizontally`,
      extra: `scrollWidth ${doc.scrollWidth} > ${vw}; ${culprits.join(", ") || "no single culprit"}`,
    });
  }

  const vh = doc.clientHeight;
  const main = document.querySelector("main");
  const framed = main !== null && CLIPS.test(getComputedStyle(main).overflowY);
  if (framed && doc.scrollHeight > vh) {
    const culprits = [...main.querySelectorAll("*")]
      .filter(
        (el) => getComputedStyle(el).position === "absolute" && !main.contains(el.offsetParent),
      )
      .filter((el) => el.getBoundingClientRect().bottom > vh)
      .slice(0, 5)
      .map((el) => `${describe(el)} bottom=${Math.round(el.getBoundingClientRect().bottom)}`);
    out.push({
      check: "overflow",
      detail: "document scrolls past the app frame",
      extra: `scrollHeight ${doc.scrollHeight} > ${vh}; ${culprits.join(", ") || "no single culprit"}`,
    });
  }

  const scope = selector ? document.querySelector(selector) : null;
  if (scope) {
    const box = scope.getBoundingClientRect();
    const wide = box.left < -1 || box.right > vw + 1;
    if (wide) {
      out.push({
        check: "overflow",
        detail: `state wider than the viewport`,
        extra: `left=${Math.round(box.left)} right=${Math.round(box.right)} viewport ${vw}`,
      });
    }
    const right = Math.min(box.right, vw);
    const culprits = (wide ? [] : [...scope.querySelectorAll("*")])
      .filter((el) => {
        if (!visible(el) || clipped(el, scope)) return false;
        const r = el.getBoundingClientRect();
        return r.right > right + 1 || r.left < Math.max(box.left, 0) - 1;
      })
      .filter((el, _, all) => !all.includes(el.parentElement))
      .slice(0, 5);
    if (culprits.length) {
      out.push({
        check: "overflow",
        detail: `content sticks out of the state: ${describe(culprits[0])}`,
        extra: culprits
          .map((el) => `${describe(el)} right=${Math.round(el.getBoundingClientRect().right)}`)
          .join(", "),
      });
    }
    for (const el of [scope, ...scope.querySelectorAll("*")]) {
      if (!visible(el) || el.scrollWidth <= el.clientWidth + 1) continue;
      if (!SCROLLS.test(getComputedStyle(el).overflowX)) continue;
      if (el.clientWidth < box.width * 0.9) continue;
      out.push({
        check: "overflow",
        detail: `${describe(el).slice(0, 40)} in the state scrolls horizontally`,
        extra: `scrollWidth ${el.scrollWidth} > ${el.clientWidth}`,
      });
      break;
    }
  }

  for (const el of document.querySelectorAll("main, [data-scroll-root], body *")) {
    if (el === doc || !visible(el) || scope?.contains(el)) continue;
    if (el.clientWidth < doc.clientWidth * 0.9) continue;
    if (el.scrollWidth <= el.clientWidth + 1) continue;
    if (!SCROLLS.test(getComputedStyle(el).overflowX)) continue;
    out.push({
      check: "overflow",
      detail: `container ${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 3).join(".")} scrolls horizontally`,
      extra: `scrollWidth ${el.scrollWidth} > ${el.clientWidth}`,
    });
    break;
  }

  if (minTap > 0) {
    const tapRoot = selector ? scope : document;
    if (tapRoot) {
      for (const el of tapRoot.querySelectorAll(INTERACTIVE)) {
        if (!visible(el) || el.closest("nextjs-portal")) continue;
        if (el.disabled || el.getAttribute("aria-hidden") === "true") continue;
        if (el.tagName === "A" && getComputedStyle(el).display === "inline") continue;
        let target = el;
        if (el.tagName === "INPUT" && el.getBoundingClientRect().width <= 1) {
          target = el.closest("label") || el;
        }
        const r = hitArea(target);
        if (r.width < minTap || r.height < minTap) {
          out.push({
            check: "tap",
            detail: describe(el),
            extra: `${Math.round(r.width)}x${Math.round(r.height)}`,
          });
        }
      }

      const controls = [...tapRoot.querySelectorAll(WITH_HIT_AREA)]
        .filter((el) => visible(el) && !el.closest("nextjs-portal"))
        .map((el) => ({ el, layer: layerOf(el), area: clipToAncestors(hitArea(el), el) }));
      for (const [i, a] of controls.entries()) {
        for (const b of controls.slice(i + 1)) {
          if (a.layer !== b.layer) continue;
          const width = Math.min(a.area.right, b.area.right) - Math.max(a.area.left, b.area.left);
          const height = Math.min(a.area.bottom, b.area.bottom) - Math.max(a.area.top, b.area.top);
          if (width <= 1 || height <= 1) continue;
          out.push({
            check: "tap-overlap",
            detail: `${describe(a.el)} and ${describe(b.el)}`,
            extra: `share ${Math.round(width)}x${Math.round(height)}`,
          });
        }
      }
    }
  }

  return out;
}
