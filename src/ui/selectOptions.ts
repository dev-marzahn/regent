import { Children, Fragment, isValidElement, type ReactNode } from "react";

export interface SelectOption {
  value: string;
  content: ReactNode;
  disabled: boolean;
  group?: string;
}

interface OptionGroup {
  label?: string;
  disabled?: boolean;
}

type OptionProps = OptionGroup & {
  value?: string | number;
  hidden?: boolean;
  children?: ReactNode;
};

export function readOptions(children: ReactNode, group: OptionGroup = {}): SelectOption[] {
  return Children.toArray(children).flatMap((child) => {
    if (!isValidElement<OptionProps>(child)) return [];
    const { value, disabled, hidden, children: content } = child.props;
    if (child.type === Fragment) return readOptions(content, group);
    if (child.type === "optgroup") return readOptions(content, child.props);
    if (hidden) return [];
    return {
      value: String(value ?? Children.toArray(content).join("")),
      content,
      disabled: Boolean(disabled || group.disabled),
      group: group.label,
    };
  });
}

export function inGroups(options: SelectOption[]) {
  const groups: { label?: string; options: SelectOption[] }[] = [];
  for (const option of options) {
    const last = groups.at(-1);
    if (last && last.label === option.group) last.options.push(option);
    else groups.push({ label: option.group, options: [option] });
  }
  return groups;
}

export function openingValue(pickable: SelectOption[], chosen?: SelectOption, key?: string) {
  if (chosen && pickable.includes(chosen)) return chosen.value;
  return pickable.at(key === "ArrowUp" ? -1 : 0)?.value;
}

export function movedValue(pickable: SelectOption[], key: string, from?: string) {
  const current = pickable.findIndex(({ value }) => value === from);
  const targets = new Map([
    ["ArrowDown", Math.min(current + 1, pickable.length - 1)],
    ["ArrowUp", Math.max(current - 1, 0)],
    ["Home", 0],
    ["End", pickable.length - 1],
  ]);
  const target = targets.get(key);
  return target === undefined ? undefined : pickable[target]?.value;
}

export function typedValue(
  pickable: SelectOption[],
  select: HTMLSelectElement,
  typed: string,
  from?: string,
) {
  const shownText = new Map([...select.options].map(({ value, text }) => [value, text]));
  const current = pickable.findIndex(({ value }) => value === from);
  const stepping = new Set(typed).size === 1;
  const start = stepping ? current + 1 : Math.max(current, 0);
  const letters = stepping ? typed.charAt(0) : typed;
  return [...pickable.slice(start), ...pickable.slice(0, start)].find(({ value }) =>
    shownText.get(value)?.toLowerCase().startsWith(letters),
  )?.value;
}
