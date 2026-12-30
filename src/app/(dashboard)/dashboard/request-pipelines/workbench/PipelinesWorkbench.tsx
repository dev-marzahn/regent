"use client";

import { useSearchParams } from "next/navigation";
import { startTransition, useOptimistic, useRef, useState } from "react";
import {
  Button,
  Icon,
  ListAddRow,
  ListGroup,
  ListRow,
  ListSkeleton,
  NoMatches,
  SearchInput,
  TopBarActions,
  WorkbenchDetail,
  WorkbenchList,
  WorkbenchOverviewRow,
  useListKeyboard,
  useWorkbenchHistory,
} from "@/ui";
import { Overview } from "./Overview";
import { PipelineDetail } from "./PipelineDetail";
import { compact, timeAgo, type Pipeline } from "./steps";
import { usePipelines } from "./usePipelines";

const PATH = "/dashboard/request-pipelines";
const DETAIL_PARAMS = ["pipeline", "view"];

export function uniqueName(base: string, list: Pipeline[]) {
  let name = base;
  for (let i = 2; list.some((p) => p.name === name); i++) name = `${base}-${i}`;
  return name;
}

export function PipelinesWorkbench() {
  const api = usePipelines();
  const params = useSearchParams();
  const { goTo } = useWorkbenchHistory(DETAIL_PARAMS);
  const [sel, setSel] = useOptimistic(params.get("pipeline"));
  const listLoading = !api.pipelines;
  const list = api.pipelines ?? [];
  const current = list.find((p) => p.name === sel);
  // Mobile only: the overview as its own screen (desktop shows it with nothing selected)
  const overview = !current && params.get("view") === "overview";
  const [q, setQ] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const needle = q.trim().toLowerCase();
  const shown = needle ? list.filter((p) => p.name.toLowerCase().includes(needle)) : list;

  const select = (name: string | null) =>
    startTransition(() => {
      setSel(name);
      goTo(name ? `${PATH}?pipeline=${encodeURIComponent(name)}` : PATH);
    });
  const openOverview = () => goTo(`${PATH}?view=overview`);

  const create = (template: Pipeline) => {
    const name = uniqueName(template.name, list);
    api.change([...list, { ...structuredClone(template), name }]);
    select(name);
  };
  const discard = () => {
    api.discard();
    if (current && !api.saved?.some((p) => p.name === current.name)) select(null);
  };
  const atLimit = list.length >= 50;
  const createBlank = () =>
    create({ name: "pipeline", rules: [{ regex: "", replacement: "", depth: 0 }] });

  useListKeyboard({
    order: shown.map((p) => p.name),
    selected: current?.name ?? null,
    onSelect: select,
    searchRef,
  });

  return (
    <div className="flex min-h-0 flex-1">
      {api.dirty && (
        <TopBarActions>
          <span className="hidden text-[12px] text-text-muted sm:inline">Unsaved changes</span>
          <Button variant="ghost" phoneIcon="undo" onClick={discard} disabled={api.saving}>
            Discard
          </Button>
          <Button
            variant="primary"
            icon="check"
            phoneIcon
            loading={api.saving}
            disabled={api.incomplete}
            title={api.incomplete ? "Fill in every “Keep the latest” field to save" : undefined}
            onClick={() => void api.save()}
          >
            Save
          </Button>
        </TopBarActions>
      )}
      <WorkbenchList
        label="Request Pipelines"
        selected={current?.name ?? null}
        detailOpen={!!current || overview}
        loading={listLoading}
        hints={[
          ["↑↓", "move"],
          ["/", "search"],
          ["esc", "overview"],
        ]}
        header={
          <div className="flex items-center gap-2">
            <SearchInput
              ref={searchRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search pipelines"
              shortcut="/"
              className="min-w-0 flex-1"
            />
            <Button icon="add" disabled={atLimit} onClick={createBlank}>
              New
            </Button>
          </div>
        }
      >
        <WorkbenchOverviewRow
          icon="alt_route"
          subtitle="What they do, where they run, templates"
          onClick={openOverview}
        />
        {listLoading ? (
          <ListSkeleton rows={3} />
        ) : (
          <>
            <ListGroup title="Pipelines" count={shown.length}>
              {shown.map((p) => {
                const u = api.usage[p.name];
                const active = p.name === sel;
                return (
                  <ListRow
                    key={p.name}
                    id={p.name}
                    active={active}
                    onClick={() => select(p.name)}
                    leading={
                      <Icon
                        name="filter_alt"
                        size={16}
                        className={active ? "text-accent" : "text-text-muted"}
                      />
                    }
                    title={<span className="font-mono">{p.name}</span>}
                    subtitle={`${p.rules.length} step${p.rules.length === 1 ? "" : "s"}${
                      u ? ` · ${compact(u.requests)} req · ${timeAgo(u.lastUsed)}` : ""
                    }`}
                    version={u?.requests}
                  />
                );
              })}
            </ListGroup>
            {needle && shown.length === 0 && <NoMatches query={q.trim()} />}
            {!needle && (
              <ListAddRow disabled={atLimit} onClick={createBlank}>
                Add pipeline
              </ListAddRow>
            )}
          </>
        )}
      </WorkbenchList>
      <WorkbenchDetail
        detailOpen={!!current || overview}
        backLabel="All pipelines"
        onBack={() => select(null)}
      >
        {current ? (
          <PipelineDetail
            key={current.name}
            pipeline={current}
            api={api}
            onRename={(name) => {
              api.update(current.name, { ...current, name });
              select(name);
            }}
            onDuplicate={() =>
              create({ ...current, name: `${current.name}-copy`, attach: undefined })
            }
            onDelete={() => {
              api.change(list.filter((p) => p !== current));
              select(null);
            }}
          />
        ) : (
          <Overview api={api} onOpen={select} onCreate={create} />
        )}
      </WorkbenchDetail>
    </div>
  );
}
