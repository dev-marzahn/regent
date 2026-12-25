import { AddButton } from "@/ui";

const AS_WIDE_AS_ITS_TEXT = "w-auto max-w-full font-mono";

export interface SuggestedModel {
  id: string;
  name?: string;
  contextLength?: number;
}

function describe({ id, name, contextLength }: SuggestedModel) {
  const parts = [`Add ${id}`];
  if (name && name !== id) parts.push(name);
  if (contextLength) parts.push(`${(contextLength / 1000).toFixed(0)}k ctx`);
  return parts.join(" · ");
}

export function SuggestedModelButton({
  model,
  onAdd,
}: {
  model: SuggestedModel;
  onAdd: () => void;
}) {
  return (
    <AddButton title={describe(model)} onClick={onAdd} className={AS_WIDE_AS_ITS_TEXT}>
      <span className="sr-only">Add {model.id}</span>
      <span aria-hidden>{model.id.split("/").pop()}</span>
    </AddButton>
  );
}

export function DisabledModelButton({ id, onRestore }: { id: string; onRestore: () => void }) {
  return (
    <AddButton title={`Restore ${id}`} onClick={onRestore} className={AS_WIDE_AS_ITS_TEXT}>
      <span className="sr-only">Restore </span>
      {id}
    </AddButton>
  );
}
