/**
 * A screen the foundation created so the route tree is final; the named
 * unit replaces it. It renders a placeholder (never throws), so navigation
 * and the shell's e2e tests stay clean.
 */
import { Card } from "@viktorbarzin/ui";
import { PageTitle } from "./page-title";

export function NotBuilt({
	title,
	unit,
	nested = false,
}: {
	title: string;
	unit: string;
	/** Inside a layout that has the page heading already (Settings, Admin). */
	nested?: boolean;
}) {
	return (
		<>
			{nested ? null : <PageTitle title={title} />}
			<Card className="gap-0 p-6" data-testid="not-built">
				{nested ? (
					<h2 className="font-heading text-lg font-semibold mb-2">{title}</h2>
				) : null}
				<p className="text-muted-foreground">not built: {unit}</p>
			</Card>
		</>
	);
}
