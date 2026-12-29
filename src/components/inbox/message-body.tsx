/**
 * A Recruiter Thread message shown as Markdown (inbox.message-markdown).
 * Recruiter mail is untrusted: raw HTML stays text (react-markdown renders
 * no HTML without rehype-raw), defaultUrlTransform drops `javascript:` URLs,
 * and images become links so no remote image (a tracking pixel) loads.
 */
import type { ComponentProps } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

function Link({ href, children }: ComponentProps<"a">) {
	return (
		<a
			href={href}
			target="_blank"
			rel="noopener noreferrer nofollow"
			className="font-semibold text-primary underline underline-offset-2"
		>
			{children}
		</a>
	);
}

function Heading({ children }: ComponentProps<"h1">) {
	return <p className="font-semibold">{children}</p>;
}

const components: Components = {
	a: Link,
	img: ({ src, alt }) =>
		typeof src === "string" && src ? (
			<Link href={src}>{`Image: ${alt || src}`}</Link>
		) : null,
	h1: Heading,
	h2: Heading,
	h3: Heading,
	h4: Heading,
	h5: Heading,
	h6: Heading,
	ul: ({ children }) => <ul className="list-disc pl-5">{children}</ul>,
	ol: ({ children }) => <ol className="list-decimal pl-5">{children}</ol>,
	blockquote: ({ children }) => (
		<blockquote className="border-border border-l-2 pl-3 text-muted-foreground">
			{children}
		</blockquote>
	),
	pre: ({ children }) => (
		<pre className="overflow-x-auto whitespace-pre-wrap">{children}</pre>
	),
};

const remarkPlugins = [remarkGfm, remarkBreaks];

export function MessageBody({ text }: { text: string }) {
	return (
		<div className="max-w-[68ch] space-y-3 [overflow-wrap:anywhere]">
			<Markdown remarkPlugins={remarkPlugins} components={components}>
				{text}
			</Markdown>
		</div>
	);
}
