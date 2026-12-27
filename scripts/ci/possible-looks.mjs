function distinct(looks) {
  return [...new Map(looks.map((look) => [look.toSorted().join(), look])).values()];
}

function combinations(choices) {
  const merge = (one, other) => [...new Set([...one, ...other])];
  return choices.reduce(
    (all, looks) => distinct(all.flatMap((a) => looks.map((b) => merge(a, b)))),
    [[]],
  );
}

function groupsSharingKeys(parts) {
  return parts.reduce((groups, part) => {
    const keys = [...part.picks.keys()];
    const sharesKey = (group) => group.some(({ picks }) => keys.some((key) => picks.has(key)));
    const linked = groups.filter(sharesKey);
    return [...groups.filter((group) => !linked.includes(group)), [part, ...linked.flat()]];
  }, []);
}

function mostSharedKey(parts) {
  const keys = parts.flatMap(({ picks }) => [...picks.keys()]);
  const uses = [...Map.groupBy(keys, (key) => key).values()];
  return uses.toSorted((one, other) => other.length - one.length)[0][0];
}

function partsWithEntry(parts, key, entry) {
  return parts
    .filter(({ picks }) => !picks.has(key) || picks.get(key) === entry)
    .map(({ signs, picks }) => {
      const otherPicks = new Map(picks);
      otherPicks.delete(key);
      return { signs, picks: otherPicks };
    });
}

function looksOfGroup(parts) {
  const key = mostSharedKey(parts);
  const readers = parts.filter(({ picks }) => picks.has(key));
  const entries = [...new Set(readers.map(({ picks }) => picks.get(key)))];
  return distinct(entries.flatMap((entry) => possibleLooks(partsWithEntry(parts, key, entry))));
}

export function possibleLooks(parts) {
  const fixedSigns = parts.filter(({ picks }) => picks.size === 0).flatMap(({ signs }) => signs);
  const groups = groupsSharingKeys(parts.filter(({ picks }) => picks.size > 0));
  return combinations([[fixedSigns], ...groups.map(looksOfGroup)]);
}
