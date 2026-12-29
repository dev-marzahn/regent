export function runPageChecks({ selector = null, minTap = 0 } = {}) {
  const CONTROL =
    "a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=tab], [role=checkbox], [role=switch], [role=menuitem], [role=radio]";
  const INTERACTIVE = `${CONTROL}, [tabindex]:not([tabindex="-1"])`;
  const CLIPS = /(auto|scroll|hidden|clip)/;
  const SCROLLS = /(auto|scroll)/;
  const REACT_ID = /^_[rR]_/;
  const out = [];

  const labelledBy = (el) =>
    (el.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");

  const describe = (el) => {
    const tag = el.tagName.toLowerCase();
    if (el.id && !REACT_ID.test(el.id)) return `${tag}#${el.id}`;
    const names = [
      el.getAttribute("aria-label"),
      labelledBy(el),
      el.getAttribute("title"),
      el.labels?.[0]?.textContent,
      el.getAttribute("placeholder"),
      el.getAttribute("name"),
      el.textContent,
    ].map((name) => (name ?? "").trim().replace(/\s+/g, " ").slice(0, 40));
    const label = names.find(Boolean);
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

  const extendedArea = (el) => {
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

    return best === b ? null : best;
  };

  const hitArea = (el) => extendedArea(el) ?? el.getBoundingClientRect();

  const pressTarget = (el) =>
    el.tagName === "INPUT" && el.getBoundingClientRect().width <= 1
      ? el.closest("label") || el
      : el;

  const clipToAncestors = (area, el, stop) => {
    let box = area;
    for (let p = el.parentElement; p && p !== stop; p = p.parentElement) {
      box = clampBox(box, p);
    }
    return box;
  };

  const pressableInFlow = (el) => {
    const { position, pointerEvents } = getComputedStyle(el);
    return visible(el) && !/(absolute|fixed)/.test(position) && pointerEvents !== "none";
  };

  const inlineAreas = (el) => [
    ...el.getClientRects(),
    ...[...el.querySelectorAll("*")]
      .filter(pressableInFlow)
      .flatMap((part) => [...part.getClientRects()].map((box) => clipToAncestors(box, part, el))),
    ...[extendedArea(el)].filter(Boolean),
  ];

  const pressAreas = (el) =>
    getComputedStyle(el).display === "inline" ? inlineAreas(el) : [hitArea(el)];

  const sharedScroller = (a, b) => {
    for (let p = a.parentElement; p && p !== document.body; p = p.parentElement) {
      if (p.contains(b) && SCROLLS.test(getComputedStyle(p).overflowY)) return p;
    }
    return document.body;
  };

  const layerOf = (el) => {
    for (let p = el; p; p = p.parentElement) {
      if (/(fixed|sticky)/.test(getComputedStyle(p).position)) return p;
    }
    return null;
  };

  const sizeOf = ({ left, top, right, bottom }) => ({ width: right - left, height: bottom - top });

  const overlaps = ({ width, height }) => width > 1 && height > 1;

  const intersect = (a, b) => ({
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  });

  const sharedArea = (a, b) => {
    const touching = a.areas
      .flatMap((area) => b.areas.map((other) => intersect(area, other)))
      .filter((area) => overlaps(sizeOf(area)));
    if (touching.length === 0 || layerOf(a.target) !== layerOf(b.target)) return undefined;
    const scroller = sharedScroller(a.target, b.target);
    return touching
      .map((area) => clipToAncestors(area, a.target, scroller))
      .map((area) => sizeOf(clipToAncestors(area, b.target, scroller)))
      .find(overlaps);
  };

  const partOfTheOther = (a, b) => a.target.contains(b.target) || b.target.contains(a.target);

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

  const pressable = (selectors) =>
    [...((selector ? scope : document)?.querySelectorAll(selectors) ?? [])].filter(
      (el) =>
        visible(el) && !el.closest("nextjs-portal") && el.getAttribute("aria-hidden") !== "true",
    );

  if (minTap > 0) {
    for (const el of pressable(INTERACTIVE)) {
      if (el.disabled) continue;
      if (el.tagName === "A" && getComputedStyle(el).display === "inline") continue;
      const r = hitArea(pressTarget(el));
      if (r.width < minTap || r.height < minTap) {
        out.push({
          check: "tap",
          detail: describe(el),
          extra: `${Math.round(r.width)}x${Math.round(r.height)}`,
        });
      }
    }
  }

  const controls = pressable(CONTROL).map((el) => {
    const target = pressTarget(el);
    return { el, target, areas: pressAreas(target) };
  });
  for (const [i, a] of controls.entries()) {
    for (const b of controls.slice(i + 1)) {
      if (partOfTheOther(a, b)) continue;
      const shared = sharedArea(a, b);
      if (!shared) continue;
      out.push({
        check: "tap-overlap",
        detail: `${describe(a.el)} and ${describe(b.el)}`,
        extra: `share ${Math.round(shared.width)}x${Math.round(shared.height)}`,
      });
    }
  }

  return out;
}
