/** The rail's icons: 24 px line drawings in currentColor, hidden from screen readers. */
import type { SVGProps } from "react";

function Icon(props: SVGProps<SVGSVGElement>) {
	return (
		<svg
			width="22"
			height="22"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
			{...props}
		/>
	);
}

export function InboxIcon() {
	return (
		<Icon>
			<rect x="3" y="5" width="18" height="14" rx="2" />
			<path d="m3.5 6.5 8.5 6.5 8.5-6.5" />
		</Icon>
	);
}

export function RolesIcon() {
	return (
		<Icon>
			<rect x="3" y="7" width="18" height="13" rx="2" />
			<path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18" />
		</Icon>
	);
}

export function MarketIcon() {
	return (
		<Icon>
			<path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
		</Icon>
	);
}

export function SettingsIcon() {
	return (
		<Icon>
			<circle cx="12" cy="12" r="3" />
			<path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
		</Icon>
	);
}

export function AdminIcon() {
	return (
		<Icon>
			<path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3Z" />
			<path d="m9 12 2 2 4-4" />
		</Icon>
	);
}

/** Tide's wave mark. */
export function WaveMark({ size = 30 }: { size?: number }) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 32 32"
			aria-hidden="true"
			focusable="false"
		>
			<path
				d="M2 9Q9 0 16 8T30 6M2 16Q9 7 16 15T30 13M2 23Q9 14 16 22T30 20"
				fill="none"
				stroke="var(--rail-wave)"
				strokeWidth="4"
			/>
		</svg>
	);
}

/** The rail's background lines, as in the mock. Decorative. */
export function RailArt() {
	const lines = Array.from({ length: 33 }, (_, i) => i * 8);
	return (
		<svg
			className="pointer-events-none absolute right-0 bottom-0 max-desk:hidden"
			width="192"
			height="300"
			aria-hidden="true"
			focusable="false"
		>
			{lines.map((y) => (
				<path
					key={y}
					d={`M-5 ${24 + y} C60 ${200 + y * 0.625} 138 ${-55 + y * 1.375} 202 ${48 + y * 0.875}`}
					stroke="#4998ec"
					opacity=".65"
					fill="none"
				/>
			))}
		</svg>
	);
}
