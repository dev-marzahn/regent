export function findTextFaults(panelSelector) {
  const TOLERANCE = 3;

  const boxesOf = (node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return [...range.getClientRects()].map(({ left, top, right, bottom }) => ({
      left,
      top,
      right,
      bottom,
    }));
  };
  const overlap = (a, b) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > TOLERANCE &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > TOLERANCE;
  const sticksOutOf = (box, { left, right }) => box.left < left - 1 || box.right > right + 1;
  const ancestorsOf = (el) => {
    const ancestors = [];
    for (let p = el; p; p = p.parentElement) ancestors.push(p);
    return ancestors;
  };
  const isShown = (el) =>
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    !el.closest("title, style, script, .sr-only, .material-symbols-outlined");

  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const el = walker.currentNode.parentElement;
    const text = walker.currentNode.textContent.trim();
    if (!text || !isShown(el)) continue;
    const shortenedBy = ancestorsOf(el).find(
      (p) => getComputedStyle(p).textOverflow === "ellipsis",
    );
    const limits = shortenedBy?.getBoundingClientRect();
    const boxes = boxesOf(walker.currentNode)
      .map((box) =>
        limits
          ? {
              ...box,
              left: Math.max(box.left, limits.left),
              right: Math.min(box.right, limits.right),
            }
          : box,
      )
      .filter((box) => box.right - box.left > 1);
    texts.push({ el, text, boxes });
  }

  const buttons = [...document.querySelectorAll("button")].filter(isShown);
  const faults = [];
  for (const [i, { el, text, boxes }] of texts.entries()) {
    const container = el.closest(panelSelector)?.getBoundingClientRect() ?? {
      left: 0,
      right: document.documentElement.clientWidth,
    };
    if (boxes.some((box) => sticksOutOf(box, container))) faults.push(`"${text}" leaves its panel`);
    for (const button of buttons) {
      if (button.contains(el)) continue;
      const target = button.getBoundingClientRect();
      if (boxes.some((box) => overlap(box, target)))
        faults.push(`"${text}" lies on ${button.getAttribute("aria-label") ?? button.textContent}`);
    }
    for (const other of texts.slice(i + 1))
      if (boxes.some((box) => other.boxes.some((otherBox) => overlap(box, otherBox))))
        faults.push(`"${text}" lies on "${other.text}"`);
  }
  if (document.documentElement.scrollWidth > document.documentElement.clientWidth)
    faults.push("the page scrolls sideways");
  return faults;
}
