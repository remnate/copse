import { BlocksIcon } from "lucide-react";

/** Stands for upstream's own GitHub app, without its logo. */
export function T3AppIcon(props: { readonly className?: string }) {
  return <BlocksIcon aria-hidden className={props.className} />;
}
