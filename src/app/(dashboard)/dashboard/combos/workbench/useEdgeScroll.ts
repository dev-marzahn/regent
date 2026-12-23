import { useState } from "react";
import type { DragOverEvent } from "@dnd-kit/core";

const EDGE_ZONE = { interval: 16, threshold: { x: 0.1, y: 0.1 } };
const SLOW_ENOUGH_TO_DROP_NEXT_DOOR = 2;
const FAST_ENOUGH_FOR_A_LONG_LIST = 5;

export function useEdgeScroll(ids: string[]) {
  const [placesMoved, setPlacesMoved] = useState(0);
  const onDragOver = ({ active, over }: DragOverEvent) => {
    const target = over ?? active;
    setPlacesMoved(Math.abs(ids.indexOf(String(target.id)) - ids.indexOf(String(active.id))));
  };
  const acceleration =
    placesMoved > 1 ? FAST_ENOUGH_FOR_A_LONG_LIST : SLOW_ENOUGH_TO_DROP_NEXT_DOOR;

  return { autoScroll: { ...EDGE_ZONE, acceleration }, onDragOver };
}
