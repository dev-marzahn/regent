import { Component, type RefObject } from "react";

type Props = { listRef: RefObject<HTMLElement | null>; selected: string | null };
type LastFocus = { wasOnPage: boolean; rowId: string | undefined };

const focusIsOnPage = () => document.activeElement !== document.body;

export class ReturnFocusToList extends Component<Props> {
  getSnapshotBeforeUpdate(): LastFocus {
    const row = this.props.listRef.current?.querySelector<HTMLElement>("[data-id]:focus");
    return { wasOnPage: focusIsOnPage(), rowId: row?.dataset.id };
  }

  componentDidUpdate({ selected: previous }: Props, _state: unknown, focus: LastFocus) {
    const { listRef, selected } = this.props;
    const list = listRef.current;
    if (!list || !focus.wasOnPage || focusIsOnPage()) return;
    const rows = [...list.querySelectorAll<HTMLButtonElement>("button[data-id]:not([disabled])")];
    const redrawnRow = rows.find((row) => row.dataset.id === focus.rowId);
    const selectionEnded = previous !== null && selected === null;
    if (redrawnRow) redrawnRow.focus({ preventScroll: true });
    else if (selectionEnded)
      (rows.find((row) => row.dataset.id === previous) ?? rows[0] ?? list).focus();
  }

  render() {
    return null;
  }
}
