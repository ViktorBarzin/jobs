/**
 * The guide for agents (spec 003 `agents.guide`): how to make an API Key,
 * connect over MCP and REST, and where the OpenAPI document is. Public and
 * under 300 words. Commands show the origin the page was opened on; the
 * server render uses the production one.
 */

import { Card } from "@viktorbarzin/ui";
import { useEffect, useState } from "react";
import { PageTitle } from "#/components/shell/page-title";

const PRODUCTION_ORIGIN = "https://jobs.viktorbarzin.me";
const KEY = "jobs_...";

function useOrigin(): string {
	const [origin, setOrigin] = useState(PRODUCTION_ORIGIN);
	useEffect(() => setOrigin(window.location.origin), []);
	return origin;
}

function Command({ children }: { children: string }) {
	return (
		<pre className="overflow-x-auto rounded-lg bg-muted px-4 py-3 font-mono text-[13px] leading-relaxed text-foreground">
			<code>{children}</code>
		</pre>
	);
}

function Step({
	n,
	title,
	children,
}: {
	n: number;
	title: string;
	children: React.ReactNode;
}) {
	return (
		<Card className="flex flex-col gap-3 p-5 md:p-6">
			<h2 className="font-heading font-semibold flex items-center gap-3 text-[19px] md:text-[21px]">
				<span
					aria-hidden
					className="grid size-7 shrink-0 place-items-center rounded-full bg-secondary font-heading text-sm text-primary"
				>
					{n}
				</span>
				{title}
			</h2>
			{children}
		</Card>
	);
}

const link = "font-semibold text-primary underline-offset-4 hover:underline";

export function AgentsGuide() {
	const origin = useOrigin();
	return (
		<article className="flex flex-col gap-4" data-testid="agents-guide">
			<PageTitle title="Agents" />
			<p className="-mt-2 max-w-prose text-muted-foreground">
				Your agents can do what you do in Jobs, over MCP or REST.
			</p>

			<Step n={1} title="Make an API Key">
				<p className="max-w-prose">
					In{" "}
					<a className={link} href="/settings/api-keys">
						Settings, API Keys
					</a>
					. <strong>Full</strong> can do everything you can;{" "}
					<strong>Read only</strong> only reads. Jobs shows the key once.
				</p>
			</Step>

			<Step n={2} title="Connect over MCP">
				<Command>
					{`claude mcp add --transport http jobs ${origin}/api/mcp \\\n  --header "Authorization: Bearer ${KEY}"`}
				</Command>
				<p className="text-sm text-muted-foreground">
					Any MCP client: Streamable HTTP at <code>{origin}/api/mcp</code>.
				</p>
			</Step>

			<Step n={3} title="Or call REST">
				<Command>
					{`curl -H "Authorization: Bearer ${KEY}" \\\n  "${origin}/api/v1/threads?view=waiting"`}
				</Command>
				<p className="text-sm text-muted-foreground">
					Every operation is in the{" "}
					<a className={link} href="/api/v1/openapi.json">
						OpenAPI document
					</a>
					.
				</p>
			</Step>

			<p className="text-sm text-muted-foreground">
				120 requests a minute per key. Sending a Draft needs a Full key; Gmail
				connect ends in your browser.
			</p>
		</article>
	);
}
