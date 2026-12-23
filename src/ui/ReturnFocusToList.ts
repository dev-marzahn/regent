import { Component, type RefObject } from "react";

type Props = { listRef: RefObject<HTMLElement | null>; selected: string | null };

const focusIsOnPage = () => document.activeElement !== document.body;

export class ReturnFocusToList extends Component<Props> {
  getSnapshotBeforeUpdate(): boolean {
    return focusIsOnPage();
  }

  componentDidUpdate({ selected: previous }: Props, _state: unknown, hadFocus: boolean) {
    const { listRef, selected } = this.props;
    const selectionEnded = previous !== null && selected === null;
    const list = listRef.current;
    if (!list || !selectionEnded || !hadFocus || focusIsOnPage()) return;
    const rows = [...list.querySelectorAll<HTMLButtonElement>("button[data-id]:not([disabled])")];
    const previousRow = rows.find((row) => row.dataset.id === previous);
    (previousRow ?? rows[0] ?? list).focus();
  }

  render() {
    return null;
  }
}
