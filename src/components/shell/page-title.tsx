import { PageHeader } from "@viktorbarzin/ui/shell";
import type { ReactNode } from "react";

/**
 * A screen's title row: the library's PageHeader, with the heading's chip or
 * note on its right. The shell's <main> pads the page, so the header adds none.
 */
export function PageTitle({
	title,
	children,
}: {
	title: string;
	children?: ReactNode;
}) {
	return (
		<PageHeader
			title={title}
			actions={children}
			className="px-0 pt-0 pb-4 md:px-0 md:pt-0 md:pb-6"
		/>
	);
}
