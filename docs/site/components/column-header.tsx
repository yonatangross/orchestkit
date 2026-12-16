import type { ComponentProps } from "react";

/**
 * MDX `th`. A markdown table has only a header row, so every header cell
 * heads a column. `scope="col"` says so to assistive tech instead of leaving
 * it to be inferred (WCAG 1.3.1). A `scope` written in the MDX wins.
 */
export function ColumnHeader(props: ComponentProps<"th">) {
	return <th scope="col" {...props} />;
}
