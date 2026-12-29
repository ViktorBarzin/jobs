/** The Digest switch (`digest.opt-out`): saved as soon as it is flipped. */
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { profileKeys } from "#/lib/query-keys";
import { setDigest } from "#/server/profile/profile.functions";

export function DigestToggle({ enabled }: { enabled: boolean }) {
	const queryClient = useQueryClient();
	const save = useMutation({
		mutationFn: (next: boolean) => setDigest({ data: { enabled: next } }),
		onSettled: () =>
			queryClient.invalidateQueries({ queryKey: profileKeys.all }),
	});
	const on = save.isPending ? save.variables : enabled;
	return (
		<div className="flex items-start justify-between gap-4">
			<div>
				<h3 id="digest-label" className="font-heading text-base font-semibold">
					Daily Digest
				</h3>
				<p className="mt-1 text-sm text-muted-foreground">
					Drafts waiting and new Roles, once a day.
				</p>
				{save.isError ? (
					<p role="alert" className="mt-1 text-sm text-destructive">
						Could not save. Try again.
					</p>
				) : null}
			</div>
			<button
				type="button"
				role="switch"
				aria-checked={on}
				aria-labelledby="digest-label"
				disabled={save.isPending}
				onClick={() => save.mutate(!on)}
				className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
					on ? "bg-primary" : "bg-border"
				}`}
			>
				<span
					className={`absolute top-1 left-1 size-5 rounded-full bg-card shadow transition-transform ${
						on ? "translate-x-5" : ""
					}`}
				/>
			</button>
		</div>
	);
}
