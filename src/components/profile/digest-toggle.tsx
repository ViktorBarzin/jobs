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
				<h3 id="digest-label">Daily Digest</h3>
				<p className="mt-1 text-sm text-mut">
					One mail a day with the Drafts waiting for Approval and new Roles that
					fit your Profile. None on days with nothing in it.
				</p>
				{save.isError ? (
					<p role="alert" className="mt-1 text-sm text-bad">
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
					on ? "bg-a" : "bg-line"
				}`}
			>
				<span
					className={`absolute top-1 left-1 size-5 rounded-full bg-paper shadow transition-transform ${
						on ? "translate-x-5" : ""
					}`}
				/>
			</button>
		</div>
	);
}
