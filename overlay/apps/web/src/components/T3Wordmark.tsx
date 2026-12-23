import type { SVGProps } from "react";

/** The Copse mark. It keeps upstream's export name so the patch to its callers stays small. */
export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="8 6 48 50" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M32 53V22M32 44C22 43 16 38 16 30M32 38c10-1 16-5 16-12"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="5"
      />
      <circle cx="32" cy="15" r="7" fill="currentColor" />
      <circle cx="16" cy="25" r="6" fill="currentColor" />
      <circle cx="48" cy="21" r="6" fill="currentColor" />
    </svg>
  );
}
