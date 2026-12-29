export function measureLimits(root, names) {
  const linesOf = (el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return [...range.getClientRects()];
  };
  const middleOf = (box) => box.top + box.height / 2;
  const isCut = (el) => el.scrollWidth > el.clientWidth;
  const hideButtons = [...root.querySelectorAll('button[aria-label^="Hide this limit"]')];

  const limits = names.map((text) => {
    const name = [...root.querySelectorAll("span")].find(
      (el) => !el.children.length && el.textContent === text,
    );
    const figures = name.nextElementSibling;
    const limit = name.parentElement.parentElement;
    const hideButton = hideButtons.find((button) => button.parentElement.contains(limit));
    const box = limit.getBoundingClientRect();
    const figuresBox = figures.getBoundingClientRect();
    const nameLines = linesOf(name);
    return {
      text,
      box,
      isCut: isCut(name) || isCut(figures),
      lineCount: new Set(nameLines.map((line) => Math.round(line.top))).size,
      gap: figuresBox.left - Math.max(...nameLines.map((line) => line.right)),
      figuresFromEnd: Math.abs(box.right - figuresBox.right),
      figuresFromFirstLine: Math.abs(linesOf(figures)[0].bottom - nameLines[0].bottom),
      hideButtonOffCentre: hideButton
        ? Math.abs(middleOf(hideButton.getBoundingClientRect()) - middleOf(box))
        : 0,
    };
  });

  return limits.map(({ box, ...limit }) => ({
    ...limit,
    offLevel: Math.max(
      ...limits
        .filter((other) => other.box.top < box.bottom && box.top < other.box.bottom)
        .map((other) => Math.abs(other.box.top - box.top)),
    ),
  }));
}
