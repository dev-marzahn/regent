const withDescendants = (root: Element) => [root, ...root.querySelectorAll("*")];

export function stripIdentity(root: Element) {
  for (const el of [root, ...root.querySelectorAll("[id]:not(svg *), [name], [data-id]")]) {
    el.removeAttribute("id");
    el.removeAttribute("data-id");
    el.removeAttribute("name");
  }
}

export function captureScroll(source: Element, target = source) {
  const targets = withDescendants(target);
  const scrolled = withDescendants(source).flatMap(({ scrollLeft: left, scrollTop: top }, index) =>
    left || top ? [{ element: targets[index], left, top }] : [],
  );
  return () => {
    for (const { element, left, top } of scrolled)
      element.scrollTo({ left, top, behavior: "instant" });
  };
}
