import Link from "next/link";
import type { AnchorHTMLAttributes, Ref } from "react";

export type LinkAttributes = AnchorHTMLAttributes<HTMLAnchorElement> & {
  ref?: Ref<HTMLAnchorElement>;
  href: string;
};

export function PageOrFileLink({ children, ...props }: LinkAttributes) {
  const staysInApp = props.target === undefined && props.download === undefined;
  return staysInApp ? <Link {...props}>{children}</Link> : <a {...props}>{children}</a>;
}
