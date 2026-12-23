import { Fragment } from "react";

const AFTER_SLASH = /(?<=\/)/;

export function FilePath({ path }: { path: string }) {
  return path.split(AFTER_SLASH).map((part, depth) => (
    <Fragment key={`${depth}-${part}`}>
      {depth > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}
