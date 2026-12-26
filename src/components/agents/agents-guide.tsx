/**
 * The guide for agents (spec 003 `agents.guide`): how to make an API Key,
 * connect over MCP and REST, and where the OpenAPI document is. Public and
 * under 300 words. Commands show the origin the page was opened on; the
 * server render uses the production one.
 */
import { useEffect, useState } from "react";

import { Card, PageTitle } from "#/components/shell/app-shell";

const PRODUCTION_ORIGIN = "https://jobs.viktorbarzin.me";
const KEY = "jobs_...";

function useOrigin(): string {
	const [origin, setOrigin] = useState(PRODUCTION_ORIGIN);
	useEffect(() => setOrigin(window.location.origin), []);
	return origin;
}

function Command({ children }: { children: string }) {
	return (
		<pre className="overflow-x-auto rounded-lg bg-rail px-4 py-3 font-mono text-[13px] leading-relaxed text-rail-ink">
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
		<Card className="flex flex-col gap-3 p-5 desk:p-6">
			<h2 className="flex items-center gap-3 text-[19px] desk:text-[21px]">
				<span
					aria-hidden
					className="grid size-7 shrink-0 place-items-center rounded-full bg-chip font-head text-sm text-a"
				>
					{n}
				</span>
				{title}
			</h2>
			{children}
		</Card>
	);
}

const link = "font-semibold text-a underline-offset-4 hover:underline";

export function AgentsGuide() {
	const origin = useOrigin();
	return (
		<article className="flex flex-col gap-4" data-testid="agents-guide">
			<PageTitle title="Agents" />
			<p className="-mt-2 max-w-prose text-mut">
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
				<p className="text-sm text-mut">
					Any MCP client: Streamable HTTP at <code>{origin}/api/mcp</code>.
				</p>
			</Step>

			<Step n={3} title="Or call REST">
				<Command>
					{`curl -H "Authorization: Bearer ${KEY}" \\\n  "${origin}/api/v1/threads?view=waiting"`}
				</Command>
				<p className="text-sm text-mut">
					Every operation is in the{" "}
					<a className={link} href="/api/v1/openapi.json">
						OpenAPI document
					</a>
					.
				</p>
			</Step>

			<p className="text-sm text-mut">
				120 requests a minute per key. Sending a Draft needs a Full key; Gmail
				connect ends in your browser.
			</p>
		</article>
	);
}
