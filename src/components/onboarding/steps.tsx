/** Where a new User is in sign-up: privacy, then Profile, then the Inbox. */
const STEPS = ["Privacy", "Profile", "Inbox"] as const;

export type Step = (typeof STEPS)[number];

export function Steps({ current }: { current: Step }) {
	const at = STEPS.indexOf(current);
	return (
		<ol aria-label="Sign-up steps" className="mb-6 flex gap-2 text-sm">
			{STEPS.map((step, i) => (
				<li
					key={step}
					aria-current={i === at ? "step" : undefined}
					className={`flex items-center gap-2 rounded-full px-3 py-1 font-semibold ${
						i === at
							? "bg-primary text-primary-foreground"
							: i < at
								? "bg-secondary text-primary"
								: "bg-card text-muted-foreground"
					}`}
				>
					<span aria-hidden="true">{i < at ? "✓" : i + 1}</span>
					{step}
				</li>
			))}
		</ol>
	);
}
