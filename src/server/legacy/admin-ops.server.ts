/**
 * The Admin check in front of the Admin Operations (`access.single-admin`):
 * the caller must be a signed-in member and the Admin before anything runs.
 * Anyone else gets the 401 or 403 ApiError the auth layer throws.
 */
export interface AdminCheck<User> {
	/** The signed-in member, or a 401/403 ApiError. */
	requireMember(request: Request): Promise<User>;
	/** Resolves for the Admin; a 403 ApiError for anyone else. */
	requireAdmin(user: User): Promise<void>;
}

export async function asAdmin<User, T>(
	check: AdminCheck<User>,
	request: Request,
	run: () => Promise<T>,
): Promise<T> {
	const user = await check.requireMember(request);
	await check.requireAdmin(user);
	return run();
}
