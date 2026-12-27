import { AddButton, Eyebrow } from "@/ui";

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

export function DisabledModels({
  ids,
  onRestore,
}: {
  ids: string[];
  onRestore: (id: string) => void;
}) {
  if (ids.length === 0) return null;
  return (
    <div className="mt-3 w-full">
      <Eyebrow className="mb-2">Disabled models · {ids.length}</Eyebrow>
      <div className="flex flex-wrap gap-2">
        {ids.map((id) => (
          <AddButton
            key={id}
            title={`Restore ${id}`}
            onClick={() => onRestore(id)}
            className={AS_WIDE_AS_ITS_TEXT}
          >
            <span className="sr-only">Restore </span>
            {id}
          </AddButton>
        ))}
      </div>
    </div>
  );
}
